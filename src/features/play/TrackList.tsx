import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Track } from '@/core/model/score';
import { TrackItem, type SoloMode } from './TrackItem';

interface TrackListProps {
  tracks: Track[];
  checkedIds: readonly string[];
  rates: Record<string, number | null>;
  /** 目标乐器是否为音高类：鼓轨不可参与 */
  pitched: boolean;
  locked: boolean;
  onSetChecked: (ids: string[]) => void;
  onSolo: (mode: SoloMode, trackId: string) => void;
  /** 手动切换轨道类型（纠正自动识别错误的鼓轨） */
  onToggleDrum: (trackId: string, isDrum: boolean) => void;
}

/** 音轨列表：勾选的音轨合并适配（设计 01 第 4.4 节）；滚动交给左栏中段的 overflow 容器，内部不再自建滚动 */
export function TrackList({ tracks, checkedIds, rates, pitched, locked, onSetChecked, onSolo, onToggleDrum }: TrackListProps) {
  const toggle = (trackId: string) => {
    onSetChecked(
      checkedIds.includes(trackId) ? checkedIds.filter((id) => id !== trackId) : [...checkedIds, trackId],
    );
  };
  const selectAll = () => onSetChecked(tracks.filter((track) => !pitched || !track.isDrum).map((track) => track.id));
  const list = tracks.map((track) => (
    <TrackItem
      key={track.id}
      track={track}
      checked={checkedIds.includes(track.id)}
      rate={rates[track.id] ?? null}
      drumDisabled={pitched && track.isDrum}
      locked={locked}
      onCheckedChange={() => toggle(track.id)}
      onSolo={(mode) => onSolo(mode, track.id)}
      onToggleDrum={(isDrum) => onToggleDrum(track.id, isDrum)}
    />
  ));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tracks</CardTitle>
        <CardAction className="flex items-center gap-3">
          <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={locked} onClick={selectAll}>
            Select all
          </Button>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            disabled={locked}
            onClick={() => onSetChecked([])}
          >
            Select none
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-2">{list}</div>
      </CardContent>
    </Card>
  );
}
