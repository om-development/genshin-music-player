import { AlertTriangle, ArrowDown, ArrowUp, Play, Star, WandSparkles } from 'lucide-react';
import { useEffect } from 'react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import type { SongStatus, SongSummary, SortKey } from '@/ipc/library';
import { cn } from '@/lib/utils';
import { formatDuration, formatRelativeTime } from './format';
import { useVirtualRows } from './useVirtualRows';

export const ROW_HEIGHT = 44;

const GRID = 'grid grid-cols-[2rem_2rem_minmax(0,1fr)_5rem_5.5rem_5rem_7rem] items-center gap-2 px-3';

const STATUS_LABEL: Record<Exclude<SongStatus, 'ready'>, string> = {
  missing: 'Missing file',
  invalid: 'Invalid',
};

interface SongTableProps {
  songs: SongSummary[];
  total: number;
  selected: ReadonlySet<number>;
  sort: SortKey;
  descending: boolean;
  loading: boolean;
  onSort: (key: SortKey) => void;
  onToggleSelected: (id: number) => void;
  onSelectOnly: (id: number) => void;
  onToggleAll: (all: boolean) => void;
  onToggleFavorite: (song: SongSummary) => void;
  onOpen: (song: SongSummary) => void;
  onOpenInComposer: (song: SongSummary) => void;
  onNearEnd: () => void;
}

function SortHeader({
  label,
  field,
  sort,
  descending,
  onSort,
  className,
}: {
  label: string;
  field: SortKey;
  sort: SortKey;
  descending: boolean;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const active = sort === field;
  return (
    <button
      type="button"
      className={cn('flex items-center gap-1 text-left hover:text-foreground', active && 'text-foreground', className)}
      aria-label={`Sort by ${label}`}
      aria-pressed={active}
      onClick={() => onSort(field)}
    >
      {label}
      {active && (descending ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
    </button>
  );
}

/**
 * 歌曲表：固定行高虚拟滚动。后端分页，滚到接近已加载末尾时触发 onNearEnd 继续取下一页，
 * 所以界面永远只渲染视口内的几十行，也不会一次性加载全部歌曲。
 */
export function SongTable(props: SongTableProps) {
  const { songs, total, selected, sort, descending, loading, onSort, onNearEnd } = props;
  const { attach, onScroll, start, end, totalHeight, offsetTop } = useVirtualRows(songs.length, ROW_HEIGHT);
  const allSelected = songs.length > 0 && selected.size === songs.length;

  const lastRendered = end;
  useEffect(() => {
    if (songs.length < total && lastRendered >= songs.length - 10) onNearEnd();
  }, [lastRendered, songs.length, total, onNearEnd]);

  return (
    <div className="flex min-h-0 flex-1 flex-col" role="table" aria-label="Songs" aria-rowcount={total}>
      <div className={cn(GRID, 'h-9 shrink-0 border-b text-xs font-medium text-muted-foreground')} role="row">
        <Checkbox
          aria-label="Select all loaded songs"
          checked={allSelected}
          onCheckedChange={(next) => props.onToggleAll(next === true)}
        />
        <span aria-hidden />
        <SortHeader label="Title" field="title" sort={sort} descending={descending} onSort={onSort} />
        <span>Duration</span>
        <SortHeader label="Last played" field="lastPlayedAt" sort={sort} descending={descending} onSort={onSort} />
        <SortHeader label="Plays" field="playCount" sort={sort} descending={descending} onSort={onSort} />
        <SortHeader label="Added" field="importedAt" sort={sort} descending={descending} onSort={onSort} />
      </div>
      <div ref={attach} className="min-h-0 flex-1 overflow-y-auto" onScroll={onScroll} data-testid="song-scroll">
        <div style={{ height: totalHeight, position: 'relative' }}>
          <div style={{ transform: `translateY(${offsetTop}px)` }}>
            {songs.slice(start, end).map((song, i) => (
              <SongRow key={song.id} {...props} song={song} index={start + i} rowSelected={selected.has(song.id)} />
            ))}
          </div>
        </div>
      </div>
      <div className="flex h-8 shrink-0 items-center justify-between border-t px-3 text-xs text-muted-foreground">
        <span>
          {total === 0 ? 'No songs' : `${songs.length.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} loaded`}
        </span>
        {loading && <span>Loading…</span>}
      </div>
    </div>
  );
}

function SongRow({
  song,
  index,
  rowSelected: selected,
  onToggleSelected,
  onSelectOnly,
  onToggleFavorite,
  onOpen,
  onOpenInComposer,
}: SongTableProps & { song: SongSummary; index: number; rowSelected: boolean }) {
  const broken = song.status !== 'ready';
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      data-testid="song-row"
      style={{ height: ROW_HEIGHT }}
      className={cn(GRID, 'border-b text-sm', selected && 'bg-accent', !selected && 'hover:bg-muted/50')}
      onClick={() => onSelectOnly(song.id)}
      onDoubleClick={() => !broken && onOpen(song)}
    >
      <Checkbox
        aria-label={`Select ${song.title}`}
        checked={selected}
        onClick={(event) => event.stopPropagation()}
        onCheckedChange={() => onToggleSelected(song.id)}
      />
      <button
        type="button"
        className="flex size-7 items-center justify-center rounded hover:bg-muted"
        aria-label={song.favorite ? `Remove ${song.title} from favorites` : `Add ${song.title} to favorites`}
        aria-pressed={song.favorite}
        onClick={(event) => {
          event.stopPropagation();
          onToggleFavorite(song);
        }}
      >
        <Star className={cn('size-4', song.favorite ? 'fill-yellow-400 text-yellow-400' : 'text-muted-foreground')} />
      </button>
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium" title={song.originalFilename}>
          {song.title}
        </span>
        {broken && (
          <Badge variant="destructive" className="shrink-0 gap-1" title={song.statusDetail ?? undefined}>
            <AlertTriangle className="size-3" />
            {STATUS_LABEL[song.status as Exclude<SongStatus, 'ready'>]}
          </Badge>
        )}
        {song.tags.slice(0, 3).map((tag) => (
          <Badge key={tag.id} variant="secondary" className="shrink-0">
            {tag.name}
          </Badge>
        ))}
        {song.tags.length > 3 && <span className="shrink-0 text-xs text-muted-foreground">+{song.tags.length - 3}</span>}
      </div>
      <span className="tabular-nums text-muted-foreground">{formatDuration(song.durationMs)}</span>
      <span className="truncate text-muted-foreground">{formatRelativeTime(song.lastPlayedAt)}</span>
      <span className="tabular-nums text-muted-foreground">{song.playCount}</span>
      <div className="flex items-center justify-between gap-1 text-muted-foreground">
        <span className="truncate">{formatRelativeTime(song.importedAt)}</span>
        <button
          type="button"
          className="flex size-7 items-center justify-center rounded text-foreground hover:bg-muted disabled:opacity-40"
          aria-label={`Open ${song.title} in Composer`}
          title="Open in Composer"
          disabled={broken}
          onClick={(event) => {
            event.stopPropagation();
            onOpenInComposer(song);
          }}
        >
          <WandSparkles className="size-4" />
        </button>
        <button
          type="button"
          className="flex size-7 items-center justify-center rounded text-foreground hover:bg-muted disabled:opacity-40"
          aria-label={`Open ${song.title} in Play`}
          disabled={broken}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(song);
          }}
        >
          <Play className="size-4" />
        </button>
      </div>
    </div>
  );
}
