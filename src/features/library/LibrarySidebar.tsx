import { Clock, Library, ListMusic, MoreHorizontal, Plus, Star, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { PlaylistInfo, TagInfo } from '@/ipc/library';
import { cn } from '@/lib/utils';
import type { LibraryView } from '@/stores/libraryStore';

interface LibrarySidebarProps {
  view: LibraryView;
  playlists: PlaylistInfo[];
  tags: TagInfo[];
  onSelect: (view: LibraryView) => void;
  onNewPlaylist: () => void;
  onRenamePlaylist: (playlist: PlaylistInfo) => void;
  onDeletePlaylist: (playlist: PlaylistInfo) => void;
  onDeleteTag: (tag: TagInfo) => void;
}

function sameView(a: LibraryView, b: LibraryView): boolean {
  if (a.kind !== b.kind) return false;
  return 'id' in a && 'id' in b ? a.id === b.id : true;
}

function NavButton({
  active,
  icon,
  label,
  count,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted',
        active && 'bg-accent font-medium',
      )}
      onClick={onClick}
    >
      {icon}
      <span className="truncate">{label}</span>
      {count !== undefined && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  );
}

/** 曲库左栏：固定视图 + 歌单 + 标签。歌曲数量来自后端聚合，不在前端数 */
export function LibrarySidebar({
  view,
  playlists,
  tags,
  onSelect,
  onNewPlaylist,
  onRenamePlaylist,
  onDeletePlaylist,
  onDeleteTag,
}: LibrarySidebarProps) {
  const fixed: { view: LibraryView; label: string; icon: React.ReactNode }[] = [
    { view: { kind: 'all' }, label: 'All songs', icon: <Library className="size-4" /> },
    { view: { kind: 'favorites' }, label: 'Favorites', icon: <Star className="size-4" /> },
    { view: { kind: 'recent' }, label: 'Recently played', icon: <Clock className="size-4" /> },
    { view: { kind: 'problems' }, label: 'Needs attention', icon: <TriangleAlert className="size-4" /> },
  ];
  return (
    <nav aria-label="Library views" className="flex w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r p-3">
      <div className="flex flex-col gap-0.5">
        {fixed.map((item) => (
          <div key={item.view.kind} className="flex">
            <NavButton
              active={sameView(view, item.view)}
              icon={item.icon}
              label={item.label}
              onClick={() => onSelect(item.view)}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center justify-between px-2 text-xs font-medium text-muted-foreground">
          Playlists
          <Button variant="ghost" size="icon" className="size-6" aria-label="New playlist" onClick={onNewPlaylist}>
            <Plus className="size-3.5" />
          </Button>
        </div>
        {playlists.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No playlists yet</p>}
        {playlists.map((playlist) => (
          <div key={playlist.id} className="group flex items-center">
            <NavButton
              active={view.kind === 'playlist' && view.id === playlist.id}
              icon={<ListMusic className="size-4 shrink-0" />}
              label={playlist.name}
              count={playlist.songCount}
              onClick={() => onSelect({ kind: 'playlist', id: playlist.id })}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-6" aria-label={`Playlist options for ${playlist.name}`}>
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onRenamePlaylist(playlist)}>Rename…</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => onDeletePlaylist(playlist)}>
                  Delete playlist…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-0.5">
        <div className="px-2 text-xs font-medium text-muted-foreground">Tags</div>
        {tags.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No tags yet</p>}
        {tags.map((tag) => (
          <div key={tag.id} className="group flex items-center">
            <NavButton
              active={view.kind === 'tag' && view.id === tag.id}
              icon={<span className="size-4 shrink-0 text-center text-muted-foreground">#</span>}
              label={tag.name}
              count={tag.songCount}
              onClick={() => onSelect({ kind: 'tag', id: tag.id })}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-6" aria-label={`Tag options for ${tag.name}`}>
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" onSelect={() => onDeleteTag(tag)}>
                  Delete tag (keeps songs)…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ))}
      </div>
    </nav>
  );
}
