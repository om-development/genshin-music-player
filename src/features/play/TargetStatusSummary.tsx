import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { getTargetStatus } from '@/ipc/commands';
import type { TargetStatus } from '@/ipc/types';
import { SUPPORT_STATUS_LABEL, targetKindLabel } from '@/lib/target';
import { useEnvStore } from '@/stores/envStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTransportStore } from '@/stores/transportStore';

export function TargetStatusSummary() {
  const settings = useSettingsStore((state) => state.settings);
  const target = settings?.target.kind ?? null;
  const offset = target === 'customWindow'
    ? settings?.target.custom?.cloudLatencyOffsetMs ?? 0
    : target && target !== 'nativeGenshin' && target !== 'autoDetect'
      ? settings?.cloudLatencyOffsets[target] ?? 0
      : 0;
  const platform = useEnvStore((state) => state.env?.platform ?? 'windows');
  const playerState = useTransportStore((state) => state.playerState);
  const [status, setStatus] = useState<TargetStatus | null>(null);
  useEffect(() => {
    let active = true;
    void getTargetStatus().then((next) => { if (active) setStatus(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [target]);
  const support = status?.support;
  const supportLabel = support ? SUPPORT_STATUS_LABEL[support] : null;
  const foreground = playerState.kind === 'playing' ? 'Target validated during playback' : playerState.kind === 'waitingFocus' || (playerState.kind === 'paused' && playerState.reason === 'focusLost') ? 'Waiting for target foreground' : 'Playback requires the selected target in the foreground';
  return (
    <section className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-xs" aria-label="Playback target status">
      <span className="font-medium">Playback target</span>
      <span>{target ? targetKindLabel(target) : 'Loading target'}</span>
      <Badge variant="outline">{supportLabel ?? 'Status unavailable'}</Badge>
      <span className="text-muted-foreground">{foreground}</span>
      {offset !== 0 && <span>Cloud offset: {offset > 0 ? '+' : ''}{offset} ms</span>}
      <span className="ml-auto text-muted-foreground">{platform === 'windows' ? 'Windows SendInput' : platform}</span>
    </section>
  );
}
