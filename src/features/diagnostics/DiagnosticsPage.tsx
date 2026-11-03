import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { getAudioModelCapabilities, type AudioModelCapabilities } from '@/core/transcription/externalEngineAdapter';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { getInputEnvironment, getTargetStatus } from '@/ipc/commands';
import type { InputEnvironmentStatus, TargetStatus } from '@/ipc/types';
import * as library from '@/ipc/library';
import type { LibraryStatus } from '@/ipc/library';
import { listRepositories } from '@/ipc/repositories';
import type { RepositoryInfo } from '@/ipc/repositories';
import { targetKindLabel, SUPPORT_STATUS_LABEL } from '@/lib/target';
import { useEnvStore } from '@/stores/envStore';
import { useLibraryStore } from '@/stores/libraryStore';
import { useTransportStore } from '@/stores/transportStore';
import { useScoreStore } from '@/stores/scoreStore';
import { useSettingsStore } from '@/stores/settingsStore';

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-3 border-b py-2 text-sm last:border-0"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{value}</dd></div>;
}

export function DiagnosticsPage() {
  const env = useEnvStore((state) => state.env);
  const envStatus = useEnvStore((state) => state.status);
  const playerState = useTransportStore((state) => state.playerState);
  const progress = useTransportStore((state) => state.progress);
  const summary = useTransportStore((state) => state.summary);
  const execution = useTransportStore((state) => state.execution);
  const score = useScoreStore((state) => state.score);
  const [target, setTarget] = useState<TargetStatus | null>(null);
  const [inputEnvironment, setInputEnvironment] = useState<InputEnvironmentStatus | null>(null);
  const [repositories, setRepositories] = useState<RepositoryInfo[] | null>(null);
  const [repositoryError, setRepositoryError] = useState<string | null>(null);
  const [libraryStatus, setLibraryStatus] = useState<LibraryStatus | null>(null);
  const [audioModels, setAudioModels] = useState<AudioModelCapabilities | null>(null);

  useEffect(() => {
    let active = true;
    void getTargetStatus().then((value) => { if (active) setTarget(value); }).catch(() => undefined);
    void getInputEnvironment().then((value) => { if (active) setInputEnvironment(value); }).catch(() => undefined);
    void listRepositories().then((value) => { if (active) setRepositories(value); }).catch((error: unknown) => {
      if (active) setRepositoryError(error instanceof Error ? error.message : 'Repository status unavailable');
    });
    void library.libraryStatus().then((value) => { if (active) setLibraryStatus(value); }).catch(() => undefined);
    void getAudioModelCapabilities().then((value) => { if (active) setAudioModels(value); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const stateText = playerState.kind === 'paused' ? `Paused (${playerState.reason})` : playerState.kind === 'error' ? `Error: ${playerState.message}` : playerState.kind;
  const foregroundText = target?.foreground.state === 'matched' ? `Matched: ${targetKindLabel(target.foreground.kind)}` : target?.foreground.state ?? 'Unavailable';
  const targetKind = target?.selection.kind;
  const settings = useSettingsStore((state) => state.settings);
  const cloudOffset = targetKind === 'customWindow'
    ? target?.selection.custom?.cloudLatencyOffsetMs ?? 0
    : targetKind && targetKind !== 'nativeGenshin' && targetKind !== 'autoDetect'
      ? settings?.cloudLatencyOffsets[targetKind] ?? 0
      : 0;
  const cloudTuning = targetKind === 'customWindow'
    ? target?.selection.custom?.cloudTuning
    : targetKind && targetKind !== 'nativeGenshin' && targetKind !== 'autoDetect'
      ? settings?.cloudTuning[targetKind]
      : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Diagnostics" description="Runtime and integration status" />
      <div className="min-h-0 flex-1 overflow-auto px-5">
        <div className="max-w-3xl divide-y">
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Runtime</h2><dl>
            <Detail label="Connection" value={envStatus === 'ready' ? 'Connected' : envStatus === 'error' ? 'Unavailable' : 'Loading'} />
            <Detail label="Platform / backend" value={env ? `${env.platform} / ${env.backend}` : 'Unavailable'} />
            <Detail label="App version" value={env?.appVersion ?? 'Unavailable'} />
            {env && <Detail label="Elevation" value={env.platform === 'windows' ? (env.elevated ? 'Administrator' : 'Standard user') : 'Not applicable'} />}
          </dl></section>
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Keyboard input environment</h2><dl>
            <Detail label="Preflight" value={inputEnvironment ? inputEnvironment.state === 'safe' ? 'Safe' : inputEnvironment.state === 'risky' ? 'Blocked — action required' : inputEnvironment.state === 'notApplicable' ? 'Not applicable' : 'Unknown' : 'Loading'} />
            <Detail label="Foreground layout" value={inputEnvironment?.foregroundLanguage ? `${inputEnvironment.foregroundLanguage}${inputEnvironment.foregroundLanguageId ? ` (${inputEnvironment.foregroundLanguageId})` : ''}` : 'Unavailable'} />
            <Detail label="Vietnamese layout" value={inputEnvironment?.vietnameseLayoutActive == null ? 'Unavailable' : inputEnvironment.vietnameseLayoutActive ? 'Active — switch to ENG' : 'Not active'} />
            <Detail label="Vietnamese input tools" value={inputEnvironment ? inputEnvironment.detectedInputTools.length ? inputEnvironment.detectedInputTools.join(', ') : inputEnvironment.processScanAvailable ? 'None detected' : 'Process scan unavailable' : 'Loading'} />
            <Detail label="Playback guard" value={inputEnvironment?.message ?? 'Loading'} />
          </dl></section>
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Playback</h2><dl>
            <Detail label="State" value={stateText} />
            <Detail label="Loaded score" value={score?.meta.title ?? 'None'} />
            <Detail label="Timeline events" value={String(execution?.events.length ?? 0)} />
            <Detail label="Position" value={progress ? `${Math.round(progress.positionMs)} ms` : 'Unavailable'} />
            {summary && <Detail label="Last run" value={`${summary.completed ? 'Completed' : 'Stopped'}; ${summary.eventsSent} events; P95 lateness ${summary.latenessP95Ms.toFixed(1)} ms`} />}
          </dl></section>
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Target</h2><dl>
            <Detail label="Selected" value={target ? targetKindLabel(target.selection.kind) : 'Unavailable'} />
            <Detail label="Support" value={target ? SUPPORT_STATUS_LABEL[target.support] : 'Unavailable'} />
            <Detail label="Foreground" value={foregroundText} />
            <Detail label="Cloud latency offset" value={`${cloudOffset > 0 ? '+' : ''}${cloudOffset} ms`} />
            <Detail label="Minimum key duration" value={`${cloudTuning?.minimumKeyDurationMs ?? 0} ms`} />
            <Detail label="Chord spread" value={`${cloudTuning?.chordSpreadMs ?? 0} ms`} />
            <Detail label="Rapid-repeat gap" value={`${cloudTuning?.rapidRepeatGapMs ?? 0} ms`} />
            <Detail label="Detection" value={target?.detection.state ?? 'Unavailable'} />
          </dl></section>
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Composer</h2><dl>
            <Detail label="Integration" value="Local bundled Composer" />
            <Detail label="Status" value="Open Composer to validate its live READY state" />
          </dl></section>
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Audio to Genshin MIDI</h2><dl>
            <Detail label="Architecture" value="Online-first transcription; Composer remains optional final editing only" />
            <Detail label="Recommended" value="MuScriptor Online full-mix transcription + local Basic Pitch vote" />
            <Detail label="Piano Web" value="Transkun Web browser transcription; import downloaded MIDI back into Audio to MIDI" />
            <Detail label="Fast Offline" value="Basic Pitch local model" />
            <Detail label="Advanced Local" value={audioModels ? audioModels.uvxAvailable ? 'uvx available' : 'uvx missing — online and Fast Offline still work' : 'Loading'} />
            <Detail label="Advanced GPU" value={audioModels ? audioModels.nvidiaAvailable ? 'NVIDIA/CUDA detected' : 'CPU path; local MuScriptor Large can be extremely slow' : 'Loading'} />
            <Detail label="Advanced FFmpeg" value={audioModels ? audioModels.ffmpegAvailable ? 'Ready' : 'Missing — only legacy local Transkun/Demucs are affected' : 'Loading'} />
            <Detail label="Advanced Hugging Face" value={audioModels ? audioModels.hfAuthenticated ? `Logged in${audioModels.hfUsername ? ` as ${audioModels.hfUsername}` : ''}` : 'Not required for Recommended Online; required only for local MuScriptor weights' : 'Loading'} />
            <Detail label="Genshin optimizer" value="Profile-driven 3-row/21-key and 2-row/14-key mapping; 300 candidates per conversion" />
          </dl></section>
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Library</h2><dl>
            <Detail label="Availability" value={libraryStatus ? libraryStatus.available ? 'Available' : libraryStatus.message ?? 'Unavailable' : useLibraryStore.getState().available === false ? useLibraryStore.getState().unavailableMessage ?? 'Unavailable' : 'Loading'} />
            <Detail label="Schema" value={libraryStatus?.schemaVersion == null ? 'Unavailable' : String(libraryStatus.schemaVersion)} />
          </dl></section>
          <section className="py-4"><h2 className="mb-2 text-sm font-semibold">Repositories</h2>
            {repositoryError ? <p className="text-sm text-destructive" role="alert">{repositoryError}</p> : repositories === null ? <p className="text-sm text-muted-foreground">Loading repository state…</p> : repositories.length ? <ul className="divide-y">{repositories.map((repository) => <li key={repository.repositoryId} className="py-2 text-sm"><span className="font-medium">{repository.name}</span><span className="ml-2 text-muted-foreground">{repository.version}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">No repositories imported.</p>}
          </section>
          {summary && <Collapsible className="py-4">
            <CollapsibleTrigger className="flex h-8 items-center gap-2 text-sm font-semibold hover:text-foreground">Recent execution details</CollapsibleTrigger>
            <CollapsibleContent className="pt-2"><dl>
              <Detail label="P50 lateness" value={`${summary.latenessP50Ms.toFixed(1)} ms`} />
              <Detail label="Maximum lateness" value={`${summary.latenessMaxMs.toFixed(1)} ms`} />
              <Detail label="Resync count" value={String(summary.resyncCount)} />
              <Detail label="Dropped events" value={String(summary.dropped)} />
              {summary.logPath && <Detail label="Execution log" value={summary.logPath} />}
            </dl></CollapsibleContent>
          </Collapsible>}
        </div>
      </div>
    </div>
  );
}
