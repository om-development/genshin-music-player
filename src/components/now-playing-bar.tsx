import { Headphones, Pause, Play, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { targetKindLabel } from '@/lib/target';
import { useSettingsStore } from '@/stores/settingsStore';
import { useAdaptStore } from '@/stores/adaptStore';
import { useInstrumentStore } from '@/stores/instrumentStore';
import { useNavigationStore } from '@/stores/navigationStore';
import { useScoreStore } from '@/stores/scoreStore';
import { useTransportStore } from '@/stores/transportStore';

export function NowPlayingBar() {
  const score = useScoreStore((state) => state.score);
  const playerState = useTransportStore((state) => state.playerState);
  const execution = useTransportStore((state) => state.execution);
  const progress = useTransportStore((state) => state.progress);
  const previewing = useTransportStore((state) => state.previewing);
  const previewPosition = useTransportStore((state) => state.previewPositionMs);
  const position = previewing ? previewPosition : (progress?.positionMs ?? 0);
  const duration = execution?.durationMs ?? 0;
  const entries = useInstrumentStore((state) => state.entries);
  const targetId = useAdaptStore((state) => state.targetId);
  const instrument = entries.find((entry) => entry.profile.id === targetId)?.profile;
  const settings = useTransportStore((state) => state.playerState);
  const targetKind = useSettingsStore((state) => state.settings?.target.kind ?? 'autoDetect');
  const simulateSound = useSettingsStore((state) => state.settings?.simulateSound ?? false);
  const navigate = useNavigationStore((state) => state.navigate);
  const active = previewing || ['playing', 'countdown', 'waitingFocus', 'paused'].includes(playerState.kind);
  const pausable = playerState.kind === 'playing';
  const resumable = playerState.kind === 'paused';

  return (
    <footer className="grid min-h-14 grid-cols-[minmax(140px,1fr)_auto_minmax(140px,1fr)] items-center gap-3 border-t bg-background px-4 py-2" aria-label="Now Playing">
      <button type="button" className="min-w-0 text-left" onClick={() => void navigate('play')}>
        <span className="block truncate text-sm font-medium">{score?.meta.title ?? 'No score loaded'}</span>
        <span className="block truncate text-xs text-muted-foreground">{instrument?.name ?? 'No instrument'}{settings.kind === 'playing' ? ' · Playing' : settings.kind === 'paused' ? ' · Paused' : ''}</span>
      </button>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" className="size-8" aria-label={previewing ? 'Stop preview' : 'Preview'} disabled={!execution || (!previewing && active)} onClick={() => {
          const transport = useTransportStore.getState();
          const profile = useInstrumentStore.getState().entries.find((entry) => entry.profile.id === useAdaptStore.getState().targetId)?.profile;
          if (transport.previewing) void transport.stopPreview();
          else if (profile) transport.startPreview(profile);
        }}><Headphones /></Button>
        <Button variant="ghost" size="icon" className="size-8" aria-label={pausable ? 'Pause playback' : 'Play or resume'} disabled={!execution || (!pausable && !resumable && active)} onClick={() => {
          const transport = useTransportStore.getState();
          if (transport.previewing) void transport.stopPreview();
          else if (simulateSound) {
            void (async () => {
              await transport.stop().catch(() => false);
              const currentProfile = useInstrumentStore.getState().entries.find((entry) => entry.profile.id === useAdaptStore.getState().targetId)?.profile;
              if (currentProfile) useTransportStore.getState().startPreview(currentProfile);
            })();
          } else if (transport.playerState.kind === 'paused') void transport.resume();
          else void transport.play();
        }}>{pausable ? <Pause /> : <Play />}</Button>
        <Button variant="ghost" size="icon" className="size-8" aria-label="Stop playback" disabled={!active && playerState.kind !== 'error'} onClick={() => {
          const transport = useTransportStore.getState();
          if (transport.previewing) void transport.stopPreview();
          else void transport.stop();
        }}><Square /></Button>
      </div>
      <div className="min-w-0">
        <div className="mb-1 flex justify-end gap-2 truncate text-xs text-muted-foreground">
          <span className="truncate">{targetKindLabel(targetKind)}</span>
          <span className="shrink-0 tabular-nums">{duration > 0 ? `${Math.floor(position / 60000)}:${String(Math.floor(position / 1000) % 60).padStart(2, '0')}` : '--:--'}</span>
        </div>
        <Progress value={duration > 0 ? Math.min(100, (position / duration) * 100) : 0} className="h-1" aria-label="Playback progress" />
      </div>
    </footer>
  );
}

