import { create } from 'zustand';
import { toAppError } from '@/ipc/commands';
import * as library from '@/ipc/library';
import {
  LIBRARY_PAGE_SIZE,
  type ImportSummary,
  type PlaylistInfo,
  type SongStatus,
  type SongSummary,
  type SortKey,
  type TagInfo,
} from '@/ipc/library';

/** 左侧视图：全部 / 收藏 / 最近播放 / 某个歌单 / 某个标签 / 有问题的条目 */
export type LibraryView =
  | { kind: 'all' }
  | { kind: 'favorites' }
  | { kind: 'recent' }
  | { kind: 'problems' }
  | { kind: 'playlist'; id: number }
  | { kind: 'tag'; id: number };

export interface LibraryState {
  available: boolean | null;
  unavailableMessage: string | null;
  view: LibraryView;
  search: string;
  sort: SortKey;
  descending: boolean;
  /** 已加载的页（按顺序拼接）。后端分页，前端永远不持有全部歌曲，除非用户一路滚到底 */
  items: SongSummary[];
  total: number;
  loading: boolean;
  /** 至少成功完成过一次查询；在此之前界面不应显示空曲库提示 */
  loaded: boolean;
  error: string | null;
  selected: ReadonlySet<number>;
  tags: TagInfo[];
  playlists: PlaylistInfo[];
  lastImport: ImportSummary | null;

  init: () => Promise<void>;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  setView: (view: LibraryView) => Promise<void>;
  setSearch: (search: string) => Promise<void>;
  setSort: (sort: SortKey, descending?: boolean) => Promise<void>;
  reloadSidebar: () => Promise<void>;
  toggleSelected: (id: number) => void;
  selectOnly: (id: number) => void;
  selectAllLoaded: () => void;
  clearSelection: () => void;
  importPaths: (paths: string[]) => Promise<ImportSummary>;
  toggleFavorite: (song: SongSummary) => Promise<void>;
  addTag: (songId: number, name: string) => Promise<void>;
  removeTag: (songId: number, tagId: number) => Promise<void>;
  deleteTag: (tagId: number) => Promise<void>;
  createPlaylist: (name: string) => Promise<PlaylistInfo>;
  renamePlaylist: (id: number, name: string) => Promise<void>;
  deletePlaylist: (id: number) => Promise<void>;
  addToPlaylist: (playlistId: number, songIds: number[]) => Promise<number>;
  removeFromPlaylist: (playlistId: number, songIds: number[]) => Promise<void>;
  deleteSongs: (songIds: number[]) => Promise<library.DeleteReport>;
}

/** 丢弃过期响应：快速输入搜索词时，只有最后一次请求的结果会写入 store */
let requestSeq = 0;

function viewQuery(view: LibraryView): {
  favorite?: boolean;
  recentlyPlayed?: boolean;
  playlistId?: number;
  tagId?: number;
  status?: SongStatus;
} {
  switch (view.kind) {
    case 'favorites':
      return { favorite: true };
    case 'recent':
      return { recentlyPlayed: true };
    case 'playlist':
      return { playlistId: view.id };
    case 'tag':
      return { tagId: view.id };
    default:
      return {};
  }
}

/** 视图决定默认排序：最近播放按时间倒序，歌单按歌单内顺序 */
function defaultSort(view: LibraryView): { sort: SortKey; descending: boolean } {
  if (view.kind === 'recent') return { sort: 'lastPlayedAt', descending: true };
  if (view.kind === 'playlist') return { sort: 'playlistOrder', descending: false };
  return { sort: 'importedAt', descending: true };
}

export const useLibraryStore = create<LibraryState>()((set, get) => {
  /** 拉取一页；reset 为 true 时替换列表，否则追加 */
  async function fetchPage(reset: boolean): Promise<void> {
    const { view, search, sort, descending, items } = get();
    const seq = ++requestSeq;
    set({ loading: true, error: null });
    try {
      const query: library.SongQuery = {
        ...viewQuery(view),
        search: search.trim() || null,
        sort,
        descending,
        limit: LIBRARY_PAGE_SIZE,
        offset: reset ? 0 : items.length,
      };
      let page: library.SongPage;
      if (view.kind === 'problems') {
        // “有问题”视图 = missing + invalid 的合并。后端状态筛选是单值，问题条目通常很少，
        // 所以一次取两个状态各一页并合并，不做分页追加（loadMore 对该视图直接返回）
        const first = { ...query, offset: 0 };
        const [missing, invalid] = await Promise.all([
          library.querySongs({ ...first, status: 'missing' }),
          library.querySongs({ ...first, status: 'invalid' }),
        ]);
        page = {
          items: [...missing.items, ...invalid.items],
          total: missing.total + invalid.total,
          offset: 0,
          limit: LIBRARY_PAGE_SIZE,
        };
        reset = true;
      } else {
        page = await library.querySongs(query);
      }
      if (seq !== requestSeq) return;
      set((state) => ({
        items: reset ? page.items : [...state.items, ...page.items],
        total: page.total,
        loading: false,
        loaded: true,
        // 列表重载后，丢弃已经不在列表中的选中项
        selected: reset ? new Set([...state.selected].filter((id) => page.items.some((song) => song.id === id))) : state.selected,
      }));
    } catch (error) {
      if (seq !== requestSeq) return;
      set({ loading: false, error: toAppError(error).message });
    }
  }

  async function mutate<T>(action: () => Promise<T>, reloadSidebar = false): Promise<T> {
    const result = await action();
    await Promise.all([fetchPage(true), reloadSidebar ? get().reloadSidebar() : Promise.resolve()]);
    return result;
  }

  return {
    available: null,
    unavailableMessage: null,
    view: { kind: 'all' },
    search: '',
    sort: 'importedAt',
    descending: true,
    items: [],
    total: 0,
    loading: false,
    loaded: false,
    error: null,
    selected: new Set<number>(),
    tags: [],
    playlists: [],
    lastImport: null,

    init: async () => {
      try {
        const status = await library.libraryStatus();
        set({ available: status.available, unavailableMessage: status.message });
        if (!status.available) return;
      } catch (error) {
        set({ available: false, unavailableMessage: toAppError(error).message });
        return;
      }
      await Promise.all([fetchPage(true), get().reloadSidebar()]);
    },

    refresh: async () => {
      await Promise.all([fetchPage(true), get().reloadSidebar()]);
    },

    loadMore: async () => {
      const { items, total, loading, view } = get();
      if (loading || items.length >= total || view.kind === 'problems') return;
      await fetchPage(false);
    },

    setView: async (view) => {
      set({ view, ...defaultSort(view), selected: new Set<number>() });
      await fetchPage(true);
    },

    setSearch: async (search) => {
      set({ search });
      await fetchPage(true);
    },

    setSort: async (sort, descending) => {
      const current = get();
      const nextDescending = descending ?? (current.sort === sort ? !current.descending : sort === 'title' ? false : true);
      set({ sort, descending: nextDescending });
      await fetchPage(true);
    },

    reloadSidebar: async () => {
      try {
        const [tags, playlists] = await Promise.all([library.listTags(), library.listPlaylists()]);
        set({ tags, playlists });
      } catch (error) {
        set({ error: toAppError(error).message });
      }
    },

    toggleSelected: (id) =>
      set((state) => {
        const next = new Set(state.selected);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return { selected: next };
      }),
    selectOnly: (id) => set({ selected: new Set([id]) }),
    selectAllLoaded: () => set((state) => ({ selected: new Set(state.items.map((song) => song.id)) })),
    clearSelection: () => set({ selected: new Set<number>() }),

    importPaths: async (paths) => {
      const summary = await library.importPaths(paths);
      set({ lastImport: summary });
      await get().refresh();
      return summary;
    },

    toggleFavorite: async (song) => {
      const next = !song.favorite;
      // 乐观更新单行，失败时回滚；收藏视图下取消收藏后整体重载
      set((state) => ({ items: state.items.map((item) => (item.id === song.id ? { ...item, favorite: next } : item)) }));
      try {
        await library.setFavorite(song.id, next);
      } catch (error) {
        set((state) => ({ items: state.items.map((item) => (item.id === song.id ? { ...item, favorite: song.favorite } : item)) }));
        throw error;
      }
      if (get().view.kind === 'favorites') await fetchPage(true);
    },

    addTag: async (songId, name) => {
      await mutate(() => library.addTag(songId, name), true);
    },
    removeTag: async (songId, tagId) => {
      await mutate(() => library.removeTag(songId, tagId), true);
    },
    deleteTag: async (tagId) => {
      const { view } = get();
      await library.deleteTag(tagId);
      if (view.kind === 'tag' && view.id === tagId) await get().setView({ kind: 'all' });
      await get().refresh();
    },

    createPlaylist: async (name) => {
      const playlist = await library.createPlaylist(name);
      await get().reloadSidebar();
      return playlist;
    },
    renamePlaylist: async (id, name) => {
      await library.renamePlaylist(id, name);
      await get().reloadSidebar();
    },
    deletePlaylist: async (id) => {
      const { view } = get();
      await library.deletePlaylist(id);
      if (view.kind === 'playlist' && view.id === id) await get().setView({ kind: 'all' });
      await get().reloadSidebar();
    },
    addToPlaylist: async (playlistId, songIds) => {
      const added = await library.addToPlaylist(playlistId, songIds);
      await get().reloadSidebar();
      return added;
    },
    removeFromPlaylist: async (playlistId, songIds) => {
      await mutate(() => library.removeFromPlaylist(playlistId, songIds), true);
    },

    deleteSongs: async (songIds) => {
      const report = await library.deleteSongs(songIds);
      set((state) => ({ selected: new Set([...state.selected].filter((id) => !report.deleted.includes(id))) }));
      await get().refresh();
      return report;
    },
  };
});
