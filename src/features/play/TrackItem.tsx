import { Headphones, Play } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { midiToNoteName } from '@/core/music/pitch';
import type { Track } from '@/core/model/score';
import { formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';
import { formatTimeShort, rateTextClass, trackStats } from './scoreInfo';

export type SoloMode = 'preview' | 'play';

interface TrackItemProps {
  track: Track;
  checked: boolean;
  /** 单独适配这条音轨的命中率；没有可处理的音时为 null */
  rate: number | null;
  /** 音高类乐器下鼓轨不可参与适配 */
  drumDisabled: boolean;
  locked: boolean;
  onCheckedChange: (checked: boolean) => void;
  onSolo: (mode: SoloMode) => void;
  /** 手动切换轨道类型（纠正自动识别错误的鼓轨） */
  onToggleDrum: (isDrum: boolean) => void;
}

/** 单条音轨（设计 01 第 4.4 节） */
export function TrackItem({ track, checked, rate, drumDisabled, locked, onCheckedChange, onSolo, onToggleDrum }: TrackItemProps) {
  const stats = trackStats(track);
  const soloDisabled = drumDisabled || !checked || locked;
  const subParts = [
    `${track.notes.length} notes`,
    track.isDrum || !stats?.hasPitch ? null : `${midiToNoteName(stats.minPitch)}–${midiToNoteName(stats.maxPitch)}`,
    `First note ${formatTimeShort(stats?.firstMs ?? 0)}`,
  ].filter((part) => part !== null);
  return (
    <Item variant="outline" size="sm" className={cn('gap-3', checked && 'bg-accent/40')}>
      <ItemMedia>
        {drumDisabled ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <Checkbox checked={checked} disabled aria-label={`Select ${track.name}`} onCheckedChange={() => undefined} />
              </span>
            </TooltipTrigger>
            <TooltipContent>Drum tracks are not adapted to pitched instruments</TooltipContent>
          </Tooltip>
        ) : (
          <Checkbox
            checked={checked}
            disabled={locked}
            aria-label={`Select ${track.name}`}
            onCheckedChange={(value) => onCheckedChange(value === true)}
          />
        )}
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="min-w-0 items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="truncate">{track.name}</span>
            </TooltipTrigger>
            <TooltipContent>{track.name}</TooltipContent>
          </Tooltip>
          {track.isDrum && <Badge variant="secondary">Drum</Badge>}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={track.isDrum ? 'Switch to normal track' : 'Switch to drum track'}
                disabled={locked}
                onClick={() => onToggleDrum(!track.isDrum)}
                className="rounded border border-dashed px-1 text-[10px] leading-4 text-muted-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
              >
                {track.isDrum ? 'Treat as melody' : 'Treat as drums'}
              </button>
            </TooltipTrigger>
            <TooltipContent>MIDI drum tracks are detected by channel 10. Switch the track type manually if the detection is wrong.</TooltipContent>
          </Tooltip>
        </ItemTitle>
        <ItemDescription className="truncate">{subParts.join(' · ')}</ItemDescription>
      </ItemContent>
      <ItemActions className="gap-2 self-center">
        <span
          className={cn(
            'w-12 text-right text-sm font-medium tabular-nums',
            rate === null ? 'text-muted-foreground' : rateTextClass(rate),
          )}
        >
          {rate === null ? '—' : formatPercent(rate)}
        </span>
        <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={`Preview ${track.name} only`}
            disabled={soloDisabled}
            onClick={() => onSolo('preview')}
          >
            <Headphones className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={`Play ${track.name} only`}
            disabled={soloDisabled}
            onClick={() => onSolo('play')}
          >
            <Play className="size-3.5" />
          </Button>
        </div>
      </ItemActions>
    </Item>
  );
}
