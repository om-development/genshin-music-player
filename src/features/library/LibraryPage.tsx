import { getCurrentWebview } from '@tauri-apps/api/webview';
import { FileUp, FolderOpen, ListPlus, Pencil, ShieldCheck, Tag, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/page-header';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { applyScoreGuardMessage, openLibrarySong } from '@/features/play/applyScore';
import { pickScoreFiles } from '@/features/play/fileIO';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import * as library from '@/ipc/library';
import type { ImportSummary, PlaylistInfo, SongSummary, SortKey, TagInfo } from '@/ipc/library';
import { notifyError } from '@/lib/notify';
import { isPlayerActive } from '@/lib/playerStatus';
import { type LibraryView, useLibraryStore } from '@/stores/libraryStore';
import { useComposerStore } from '@/stores/composerStore';
import { useNavigationStore } from '@/stores/navigationStore';
import { useTransportStore } from '@/stores/transportStore';
import { ConfirmDialog } from './ConfirmDialog';
import { LibrarySidebar } from './LibrarySidebar';
import { NameDialog } from './NameDialog';
import { SongTable } from './SongTable';

type DialogState =
  | { kind: 'newPlaylist' }
  | { kind: 'renamePlaylist'; playlist: PlaylistInfo }
  | { kind: 'deletePlaylist'; playlist: PlaylistInfo }
  | { kind: 'deleteTag'; tag: TagInfo }
  | { kind: 'addTag'; songIds: number[] }
  | { kind: 'renameSong'; song: SongSummary }
  | { kind: 'deleteSongs'; songIds: number[] };

const VIEW_TITLES: Record<LibraryView['kind'], string> = {
  all: 'All songs',
  favorites: 'Favorites',
  recent: 'Recently played',
  problems: 'Needs attention',
  playlist: 'Playlist',
  tag: 'Tag',
};

function importMessage(summary: ImportSummary): string {
  const parts = [
    summary.imported > 0 && `${summary.imported} imported`,
    summary.duplicates > 0 && `${summary.duplicates} already in library`,
    summary.invalid > 0 && `${summary.invalid} invalid`,
    summary.failed > 0 && `${summary.failed} failed`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : 'Nothing to import';
}

function ImportReport({ summary, onDismiss }: { summary: ImportSummary; onDismiss: () => void }) {
  const problems = summary.items.filter((item) => item.status === 'invalid' || item.status === 'failed');
  return (
    <div className="mx-4 mt-3 rounded-md border bg-muted/40 p-3 text-sm" role="status">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">Import finished: {importMessage(summary)}</span>
        <Button variant="ghost" size="icon" className="size-6" aria-label="Dismiss import report" onClick={onDismiss}>
          <X className="size-3.5" />
        </Button>
      </div>
      {problems.length > 0 && (
        <ul className="mt-2 max-h-28 list-disc overflow-y-auto pl-5 text-xs text-muted-foreground">
          {problems.map((item) => (
            <li key={item.source}>
              {item.source.split(/[\\/]/).pop()}: {item.message ?? item.status}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 曲库页：搜索 / 排序 / 筛选 / 收藏 / 标签 / 歌单 / 导入 / 删除，列表由后端分页并虚拟滚动 */
export function LibraryPage() {
  const store = useLibraryStore();
  const { available, unavailableMessage, view, items, total, selected, tags, playlists, lastImport } = store;
  const [searchText, setSearchText] = useState(store.search);
  const debouncedSearch = useDebouncedValue(searchText, 250);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const playerActive = useTransportStore((state) => isPlayerActive(state.playerState));

  useEffect(() => {
    void useLibraryStore.getState().init();
  }, []);

  useEffect(() => {
    if (useLibraryStore.getState().search !== debouncedSearch) void useLibraryStore.getState().setSearch(debouncedSearch);
  }, [debouncedSearch]);

  const runImport = useCallback(async (paths: string[]) => {
    if (paths.length === 0) return;
    try {
      const summary = await useLibraryStore.getState().importPaths(paths);
      if (summary.imported + summary.duplicates > 0 && summary.invalid + summary.failed === 0) toast.success(importMessage(summary));
      else toast.warning(importMessage(summary));
    } catch (error) {
      notifyError(error, 'Import failed');
    }
  }, []);
  const runImportRef = useRef(runImport);
  useEffect(() => {
    runImportRef.current = runImport;
  });

  const importFiles = useCallback(async () => {
    try {
      await runImportRef.current(await pickScoreFiles());
    } catch (error) {
      notifyError(error, 'Unable to open the file dialog');
    }
  }, []);

  // 拖放：与演奏页同一套入口，统一走受管导入；仅在曲库页挂载期间订阅
  useEffect(() => {
    const internals = (window as { __TAURI_INTERNALS__?: { metadata?: unknown } }).__TAURI_INTERNALS__;
    if (!internals?.metadata) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'enter' || event.payload.type === 'over') setDragOver(true);
        else if (event.payload.type === 'leave') setDragOver(false);
        else if (event.payload.type === 'drop') {
          setDragOver(false);
          void runImportRef.current(event.payload.paths);
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const openInComposer = useCallback(async (song: SongSummary) => {
    try {
      useComposerStore.getState().queueOpen(song.id);
      await useNavigationStore.getState().navigate('composer');
    } catch (error) {
      notifyError(error, 'Unable to open Composer');
    }
  }, []);

  const openSong = useCallback(async (song: SongSummary) => {
    if (isPlayerActive(useTransportStore.getState().playerState)) {
      toast.info(applyScoreGuardMessage);
      return;
    }
    if (await openLibrarySong(song)) await useNavigationStore.getState().navigate('play');
  }, []);

  const verify = useCallback(async () => {
    try {
      const report = await library.verifyLibrary(true);
      await useLibraryStore.getState().refresh();
      toast.info(
        `Checked ${report.checked}: ${report.ready} ready, ${report.missing} missing, ${report.invalid} invalid` +
          (report.orphanFiles > 0 ? `, ${report.orphanFiles} unreferenced file(s)` : ''),
      );
    } catch (error) {
      notifyError(error, 'Library check failed');
    }
  }, []);

  const selectedIds = [...selected];
  const selectedSongs = items.filter((song) => selected.has(song.id));
  const single = selectedSongs.length === 1 ? selectedSongs[0] : null;
  const title =
    view.kind === 'playlist'
      ? (playlists.find((p) => p.id === view.id)?.name ?? VIEW_TITLES.playlist)
      : view.kind === 'tag'
        ? `#${tags.find((t) => t.id === view.id)?.name ?? VIEW_TITLES.tag}`
        : VIEW_TITLES[view.kind];

  const guard = async (action: () => Promise<unknown>, context: string) => {
    try {
      await action();
    } catch (error) {
      notifyError(error, context);
    }
  };

  const onSort = useCallback((key: SortKey) => void useLibraryStore.getState().setSort(key), []);
  const onNearEnd = useCallback(() => void useLibraryStore.getState().loadMore(), []);
  const onToggleFavorite = useCallback((song: SongSummary) => {
    void useLibraryStore
      .getState()
      .toggleFavorite(song)
      .catch((error: unknown) => notifyError(error, 'Unable to update favorite'));
  }, []);

  if (available === false) {
    return (
      <Empty className="h-full justify-center">
        <EmptyHeader>
          <EmptyTitle>Library unavailable</EmptyTitle>
          <EmptyDescription>{unavailableMessage ?? 'The local library could not be opened.'}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const noSongsAtAll = items.length === 0 && total === 0 && !store.search && view.kind === 'all' && store.loaded && !store.loading;

  return (
    <div className="flex h-full min-h-0">
      <LibrarySidebar
        view={view}
        playlists={playlists}
        tags={tags}
        onSelect={(next) => void useLibraryStore.getState().setView(next)}
        onNewPlaylist={() => setDialog({ kind: 'newPlaylist' })}
        onRenamePlaylist={(playlist) => setDialog({ kind: 'renamePlaylist', playlist })}
        onDeletePlaylist={(playlist) => setDialog({ kind: 'deletePlaylist', playlist })}
        onDeleteTag={(tag) => setDialog({ kind: 'deleteTag', tag })}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader title={title} description={`${total.toLocaleString('en-US')} songs`} actions={<>
          <Button variant="outline" size="sm" onClick={() => void verify()}><ShieldCheck className="size-4" />Check files</Button>
          <Button size="sm" onClick={() => void importFiles()}><FolderOpen className="size-4" />Import</Button>
        </>} />
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <Input
            className="h-8 max-w-xs"
            placeholder="Search title, file name or tag"
            aria-label="Search songs"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
          <span className="ml-auto text-xs text-muted-foreground">Search and sort run through the local library</span>
        </div>
        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2 text-sm" role="toolbar" aria-label="Selection actions">
            <span className="font-medium">{selected.size} selected</span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  <ListPlus className="size-4" />
                  Add to playlist
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuLabel>Playlist</DropdownMenuLabel>
                {playlists.length === 0 && <DropdownMenuItem disabled>No playlists yet</DropdownMenuItem>}
                {playlists.map((playlist) => (
                  <DropdownMenuItem
                    key={playlist.id}
                    onSelect={() =>
                      void guard(async () => {
                        const added = await useLibraryStore.getState().addToPlaylist(playlist.id, selectedIds);
                        toast.success(added > 0 ? `Added ${added} to “${playlist.name}”` : `Already in “${playlist.name}”`);
                      }, 'Unable to add to playlist')
                    }
                  >
                    {playlist.name}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setDialog({ kind: 'newPlaylist' })}>New playlist…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'addTag', songIds: selectedIds })}>
              <Tag className="size-4" />
              Add tag…
            </Button>
            {single && single.tags.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    Remove tag
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {single.tags.map((tag) => (
                    <DropdownMenuItem
                      key={tag.id}
                      onSelect={() => void guard(() => useLibraryStore.getState().removeTag(single.id, tag.id), 'Unable to remove tag')}
                    >
                      {tag.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {single && (
              <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'renameSong', song: single })}>
                <Pencil className="size-4" />
                Rename…
              </Button>
            )}
            {view.kind === 'playlist' && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void guard(
                    () => useLibraryStore.getState().removeFromPlaylist(view.id, selectedIds),
                    'Unable to remove from playlist',
                  )
                }
              >
                Remove from playlist
              </Button>
            )}
            <Button variant="destructive" size="sm" onClick={() => setDialog({ kind: 'deleteSongs', songIds: selectedIds })}>
              <Trash2 className="size-4" />
              Delete from library…
            </Button>
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => useLibraryStore.getState().clearSelection()}>
              Clear
            </Button>
          </div>
        )}
        {lastImport && <ImportReport summary={lastImport} onDismiss={() => useLibraryStore.setState({ lastImport: null })} />}
        {store.error && (
          <p className="mx-4 mt-3 rounded-md border border-destructive/50 p-2 text-sm text-destructive" role="alert">
            {store.error}
          </p>
        )}
        {noSongsAtAll ? (
          <Empty className="m-4 flex-1 justify-center rounded-xl border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FileUp />
              </EmptyMedia>
              <EmptyTitle>Your library is empty</EmptyTitle>
              <EmptyDescription>
                Import MIDI, JSON or text scores, or drag files into this window. Files are copied into the app’s library; your originals are never touched.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => void importFiles()}>
                <FolderOpen className="size-4" />
                Import files
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <SongTable
            songs={items}
            total={total}
            selected={selected}
            sort={store.sort}
            descending={store.descending}
            loading={store.loading}
            onSort={onSort}
            onToggleSelected={(id) => useLibraryStore.getState().toggleSelected(id)}
            onSelectOnly={(id) => useLibraryStore.getState().selectOnly(id)}
            onToggleAll={(all) => (all ? useLibraryStore.getState().selectAllLoaded() : useLibraryStore.getState().clearSelection())}
            onToggleFavorite={onToggleFavorite}
            onOpen={(song) => void openSong(song)}
            onNearEnd={onNearEnd}
            onOpenInComposer={(song) => void openInComposer(song)}
          />
        )}
        {playerActive && <p className="border-t px-3 py-1 text-xs text-muted-foreground">Playback is running. Stop it before opening another song.</p>}
      </div>

      {dialog?.kind === 'newPlaylist' && (
        <NameDialog
          title="New playlist"
          label="Playlist name"
          confirmLabel="Create"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const playlist = await useLibraryStore.getState().createPlaylist(name);
            if (selectedIds.length > 0) await useLibraryStore.getState().addToPlaylist(playlist.id, selectedIds);
          }}
        />
      )}
      {dialog?.kind === 'renamePlaylist' && (
        <NameDialog
          title="Rename playlist"
          label="Playlist name"
          initialValue={dialog.playlist.name}
          confirmLabel="Rename"
          onClose={() => setDialog(null)}
          onSubmit={(name) => useLibraryStore.getState().renamePlaylist(dialog.playlist.id, name)}
        />
      )}
      {dialog?.kind === 'renameSong' && (
        <NameDialog
          title="Rename song"
          description="Changes the display title only. The imported file is not modified."
          label="Song title"
          initialValue={dialog.song.title}
          confirmLabel="Rename"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await library.renameSong(dialog.song.id, name);
            await useLibraryStore.getState().refresh();
          }}
        />
      )}
      {dialog?.kind === 'addTag' && (
        <NameDialog
          title="Add tag"
          description={`Adds a tag to ${dialog.songIds.length} selected song(s).`}
          label="Tag name"
          confirmLabel="Add"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            for (const id of dialog.songIds) await library.addTag(id, name);
            await useLibraryStore.getState().refresh();
          }}
        />
      )}
      {dialog?.kind === 'deletePlaylist' && (
        <ConfirmDialog
          title="Delete playlist"
          description={`Delete “${dialog.playlist.name}”? The songs stay in your library.`}
          confirmLabel="Delete playlist"
          onClose={() => setDialog(null)}
          onConfirm={() => useLibraryStore.getState().deletePlaylist(dialog.playlist.id)}
        />
      )}
      {dialog?.kind === 'deleteTag' && (
        <ConfirmDialog
          title="Delete tag"
          description={`Delete the tag “${dialog.tag.name}”? It is removed from ${dialog.tag.songCount} song(s); the songs stay in your library.`}
          confirmLabel="Delete tag"
          onClose={() => setDialog(null)}
          onConfirm={() => useLibraryStore.getState().deleteTag(dialog.tag.id)}
        />
      )}
      {dialog?.kind === 'deleteSongs' && (
        <ConfirmDialog
          title="Delete from library"
          description={`Delete ${dialog.songIds.length} song(s) from the library? This removes their playlists, tags, favorites and history and deletes the library’s copy of the file. Your original files are not touched.`}
          confirmLabel="Delete"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const report = await useLibraryStore.getState().deleteSongs(dialog.songIds);
            if (report.failed.length > 0) toast.error(`${report.failed.length} song(s) could not be deleted: ${report.failed[0].message}`);
            else if (report.leftovers.length > 0)
              toast.warning(`Deleted, but ${report.leftovers.length} file(s) could not be removed from disk yet. They are cleaned up on next start.`);
            else toast.success(`Deleted ${report.deleted.length} song(s)`);
          }}
        />
      )}
      {dragOver && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70" data-testid="drop-overlay">
          <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-primary bg-background px-12 py-10">
            <FileUp className="size-8 text-muted-foreground" />
            <span className="text-sm font-medium">Release to import into the library</span>
          </div>
        </div>
      )}
    </div>
  );
}
