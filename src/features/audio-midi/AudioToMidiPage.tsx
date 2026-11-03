import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { Activity, Cloud, Cpu, ExternalLink, FileAudio, Gauge, Library, Music2, Play, Save, Sparkles, Upload, WandSparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { optimizeForInstrument, type ArrangementCandidate, type ArrangementMode, type OptimizationResult } from '@/core/arrangement/optimizer';
import { scoreToMidiBytes } from '@/core/arrangement/scoreToMidi';
import { getAudioModelCapabilities, type AudioModelCapabilities } from '@/core/transcription/externalEngineAdapter';
import { cleanupTranscription } from '@/core/transcription/cleanup';
import { transcribeQualityPipeline, type QualityPipelineResult } from '@/core/transcription/pipeline';
import { parseMidi } from '@/core/parsers/midi';
import type { TranscriptionProgress, TranscriptionQuality } from '@/core/transcription/types';
import { applyScore } from '@/features/play/applyScore';
import { notifyError } from '@/lib/notify';
import { DEFAULT_ADAPT_OPTIONS } from '@/core/model/timeline';
import { useAdaptStore } from '@/stores/adaptStore';
import { useComposerStore } from '@/stores/composerStore';
import { useInstrumentStore } from '@/stores/instrumentStore';
import { useLibraryStore } from '@/stores/libraryStore';
import { useNavigationStore } from '@/stores/navigationStore';
import { ABPreview } from './ABPreview';
import { fileNameFromPath, pickAudioFile, pickMidiFile, readAudioFile, readMidiFile } from './fileIO';

interface ImportResult {
  status: 'imported' | 'duplicate';
  songId: number;
}

interface AudioTranscriptionLogEvent {
  jobId: string;
  label: string;
  stream: 'stdout' | 'stderr' | 'status';
  message: string;
  elapsedMs: number;
}

const QUALITY_LABELS: Record<TranscriptionQuality, string> = {
  fast: 'Fast Offline · Basic Pitch',
  quality: 'Online · MuScriptor (Recommended)',
  best: 'Advanced Local · Ensemble',
  piano: 'Piano Web · Transkun',
};

const STAGE_RANGE: Record<TranscriptionProgress['stage'], [number, number]> = {
  decode: [0, 8],
  separate: [32, 58],
  transcribe: [8, 70],
  fuse: [70, 80],
  cleanup: [80, 86],
  optimize: [86, 100],
};

function percent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function CandidateMetrics({ candidate }: { candidate: ArrangementCandidate }) {
  const m = candidate.metrics;
  const rows = [
    ['Overall score', m.overallScore.toFixed(1)],
    ['Playable', percent(m.playablePercent)],
    ['Melody retention', percent(m.melodyRetentionPercent)],
    ['Exact melody pitch-class', percent(m.exactMelodyPitchClassPercent)],
    ['Melody pitch accuracy', percent(m.melodyPitchAccuracyPercent)],
    ['Mean melody pitch error', `${m.melodyMeanPitchErrorSemitones.toFixed(2)} st`],
    ['Max melody pitch error', `${m.melodyMaxPitchErrorSemitones.toFixed(0)} st`],
    ['Harmony retention', percent(m.harmonyRetentionPercent)],
    ['Support onset reduction', percent(m.supportOnsetReductionPercent)],
    ['Rhythm retention', percent(m.rhythmRetentionPercent)],
    ['Melody contour', percent(m.contourRetentionPercent)],
    ['Phrase continuity', percent(m.phraseContinuityPercent)],
    ['Source harmony fidelity', percent(m.harmonicConsistencyPercent)],
    ['Tonal alignment', percent(m.tonalAlignmentPercent)],
    ['Output notes', `${m.outputNotes} / ${m.rawNotes}`],
    ['Experimental tone-lock transpose', `${m.transpose >= 0 ? '+' : ''}${m.transpose}`],
    ['Pitch substitutions', String(m.pitchSubstitutions)],
    ['Octave relocations', String(m.octaveRelocations)],
    ['Repeat conflicts to reschedule', String(m.repeatConflicts)],
  ];
  return (
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
      {rows.map(([label, value]) => (
        <div key={label} className="rounded-md border bg-muted/30 px-3 py-2">
          <div className="text-[11px] text-muted-foreground">{label}</div>
          <div className="mt-1 text-sm font-semibold">{value}</div>
        </div>
      ))}
    </div>
  );
}

function safeMidiName(title: string, mode: ArrangementMode): string {
  const clean = title.replace(/[^a-zA-Z0-9._ -]/g, '_').replace(/\.+$/g, '').slice(0, 100) || 'audio-transcription';
  return `${clean}-${mode}.mid`;
}

function CapabilityBadges({ capabilities }: { capabilities: AudioModelCapabilities | null }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <Badge><Cloud className="mr-1 size-3" />MuScriptor Online</Badge>
      <Badge variant="secondary">Transkun Web · browser piano</Badge>
      <Badge variant="outline">Basic Pitch · offline fallback</Badge>
      {capabilities && <Badge variant="outline">Advanced local: {capabilities.nvidiaAvailable ? 'CUDA detected' : 'CPU path'}</Badge>}
    </div>
  );
}

export function AudioToMidiPage() {
  const entries = useInstrumentStore((state) => state.entries);
  const defaultTarget = useAdaptStore((state) => state.targetId);
  const pitchedEntries = useMemo(() => entries.filter((entry) => entry.profile.kind === 'pitched'), [entries]);
  const initialTarget = pitchedEntries.some((entry) => entry.profile.id === defaultTarget) ? defaultTarget : (pitchedEntries[0]?.profile.id ?? '');
  const [targetId, setTargetId] = useState(initialTarget);
  const [quality, setQuality] = useState<TranscriptionQuality>('quality');
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState('Choose an audio file to begin');
  const [pipeline, setPipeline] = useState<QualityPipelineResult | null>(null);
  const [result, setResult] = useState<OptimizationResult | null>(null);
  const [mode, setMode] = useState<ArrangementMode>('balanced');
  const [capabilities, setCapabilities] = useState<AudioModelCapabilities | null>(null);
  const [allowExternalAccess, setAllowExternalAccess] = useState(false);
  const [modelActivity, setModelActivity] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const profile = pitchedEntries.find((entry) => entry.profile.id === targetId)?.profile;
  const candidate = result?.candidates[mode] ?? null;

  useEffect(() => {
    void getAudioModelCapabilities().then(setCapabilities).catch(() => setCapabilities(null));
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<AudioTranscriptionLogEvent>('audio-transcription://log', ({ payload }) => {
      if (!active || !payload.jobId.startsWith('audio-midi-')) return;
      const seconds = (payload.elapsedMs / 1000).toFixed(1);
      const prefix = payload.stream === 'status' ? '' : `${payload.stream}: `;
      const line = `[${seconds}s] ${payload.label} · ${prefix}${payload.message}`;
      setModelActivity((current) => [...current.slice(-39), line]);
      if (payload.stream === 'status') {
        setStatus(`${payload.label} · ${payload.message}`);
      }
    }).then((stop) => {
      if (active) unlisten = stop;
      else void stop();
    }).catch(() => undefined);
    return () => {
      active = false;
      if (unlisten) void unlisten();
    };
  }, []);

  useEffect(() => () => { if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl); }, [audioPreviewUrl]);

  const chooseAudio = async () => {
    try {
      const path = await pickAudioFile();
      if (!path) return;
      setAudioPath(path);
      setAudioPreviewUrl(null);
      setResult(null);
      setPipeline(null);
      setStatus('Ready to analyze');
    } catch (error) {
      notifyError(error, 'Unable to open audio file');
    }
  };

  const updatePipelineProgress = (next: TranscriptionProgress) => {
    const [from, to] = STAGE_RANGE[next.stage];
    setProgress(from + next.progress * (to - from));
    setStatus(next.message);
  };

  const changeTarget = (value: string) => {
    setTargetId(value);
    const nextProfile = pitchedEntries.find((entry) => entry.profile.id === value)?.profile;
    if (pipeline && nextProfile) {
      const optimized = optimizeForInstrument(pipeline.score, nextProfile);
      setResult(optimized);
      setMode(optimized.recommended);
      setStatus(`Re-optimized cached transcription for ${nextProfile.name} — no AI transcription rerun`);
    } else {
      setResult(null);
    }
  };

  const changeQuality = (value: string) => {
    setQuality(value as TranscriptionQuality);
    setPipeline(null);
    setResult(null);
    setProgress(0);
    setStatus(audioPath ? 'Quality mode changed — analyze to run the selected transcription stack' : 'Choose an audio file to begin');
  };

  const analyze = async () => {
    if (!audioPath || !profile || running) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setResult(null);
    setPipeline(null);
    setProgress(0);
    setModelActivity([]);
    try {
      setStatus(`Reading ${fileNameFromPath(audioPath)}`);
      const bytes = await readAudioFile(audioPath);
      // BlobPart requires an ArrayBuffer-backed view in newer TypeScript DOM typings.
      // Copy from Uint8Array<ArrayBufferLike> so SharedArrayBuffer-compatible inputs
      // never leak through this browser preview boundary.
      const previewBuffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(previewBuffer).set(bytes);
      const previewUrl = URL.createObjectURL(new Blob([previewBuffer]));
      setAudioPreviewUrl(previewUrl);
      const transcription = await transcribeQualityPipeline({
        bytes,
        audioPath,
        fileName: fileNameFromPath(audioPath),
        quality,
        jobPrefix: `audio-midi-${Date.now()}`,
        onProgress: updatePipelineProgress,
        signal: controller.signal,
      });
      setPipeline(transcription);
      setStatus(`Searching high-quality arrangements for ${profile.name}`);
      setProgress(88);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const optimized = optimizeForInstrument(transcription.score, profile);
      setResult(optimized);
      setMode(optimized.recommended);
      setProgress(100);
      setStatus(`Complete — evaluated ${optimized.evaluatedCandidates} Genshin arrangements`);
      toast.success('Audio-to-Genshin conversion complete');
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        setStatus('Conversion cancelled');
        toast.info('Conversion cancelled');
      } else {
        setStatus('Conversion failed');
        notifyError(error, 'Audio-to-MIDI failed');
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  const importTranskunMidi = async () => {
    if (!profile || running) return;
    try {
      const path = await pickMidiFile('Import MIDI downloaded from Transkun Web');
      if (!path) return;
      const bytes = await readMidiFile(path);
      const raw = parseMidi(bytes, fileNameFromPath(path).replace(/\.(mid|midi)$/i, '') || 'Transkun piano transcription');
      const cleaned = cleanupTranscription(raw, { mode: 'conservative' });
      const importedPipeline: QualityPipelineResult = {
        score: cleaned.score,
        requestedQuality: 'piano',
        actualQuality: 'piano',
        engineLabel: 'Transkun Web · imported MIDI',
        enginesUsed: ['Transkun Web'],
        warnings: ['Transkun Web runs piano transcription in the browser. This MIDI was imported locally; the Genshin optimizer runs entirely inside this app.'],
        cleanup: cleaned.stats,
        durationMs: 0,
      };
      const optimized = optimizeForInstrument(cleaned.score, profile);
      setPipeline(importedPipeline);
      setResult(optimized);
      setMode(optimized.recommended);
      setProgress(100);
      setStatus(`Imported Transkun piano MIDI · evaluated ${optimized.evaluatedCandidates} Genshin arrangements`);
      toast.success('Transkun MIDI imported and optimized');
    } catch (error) {
      notifyError(error, 'Unable to import Transkun MIDI');
    }
  };

  const saveCandidate = async (selected: ArrangementCandidate): Promise<ImportResult> => {
    const bytes = scoreToMidiBytes(selected.score);
    const imported = await invoke<ImportResult>('audio_midi_import', {
      filename: safeMidiName(result?.rawScore.meta.title ?? selected.score.meta.title, selected.mode),
      bytes: Array.from(bytes),
    });
    await useLibraryStore.getState().refresh().catch(() => undefined);
    toast.success(imported.status === 'duplicate' ? 'Already in Library' : 'Saved to Library');
    return imported;
  };

  const openPlayer = async () => {
    if (!candidate) return;
    if (profile) useAdaptStore.getState().setTarget(profile.id);
    const opened = applyScore(candidate.score, {
      fileName: safeMidiName(result?.rawScore.meta.title ?? candidate.score.meta.title, candidate.mode),
      sourceInstrumentId: profile?.id,
    });
    if (!opened) return;

    // Audio-to-MIDI candidates are already fully adapted to the selected instrument.
    // Do not run a second recommendation pass that can transpose them again or clamp
    // Rich arrangements back to the generic 3-note polyphony default. Keep the score
    // pitch/timing intact and let player-core handle only physical repeat safety.
    useAdaptStore.getState().setPreparedOptions({
      ...DEFAULT_ADAPT_OPTIONS,
      tracks: candidate.score.tracks.map((track) => track.id),
      transpose: 0,
      octaveShift: 0,
      blackKeyPolicy: 'skip',
      outOfRangePolicy: 'drop',
      maxPolyphony: 6,
      chordWindowMs: 0,
      useChordKeys: profile?.rows.some((row) => row.keys.some((key) => key.chord !== undefined)) ?? false,
    });
    await useNavigationStore.getState().navigate('play');
  };

  const openComposer = async () => {
    if (!candidate) return;
    try {
      const imported = await saveCandidate(candidate);
      useComposerStore.getState().queueOpen(imported.songId);
      await useNavigationStore.getState().navigate('composer');
    } catch (error) {
      notifyError(error, 'Unable to open result in Composer');
    }
  };

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        title="Audio to Genshin MIDI"
        description="Online-first transcription with local fallback and profile-driven Genshin arrangement"
        actions={<Badge variant="outline"><Sparkles className="mr-1 size-3" />Online-first pipeline</Badge>}
      />
      <div className="grid gap-4 p-4 xl:grid-cols-[380px_minmax(0,1fr)]">
        <Card>
          <CardHeader><CardTitle className="text-sm">Conversion setup</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <CapabilityBadges capabilities={capabilities} />
            <div>
              <div className="mb-1.5 text-xs font-medium">Audio</div>
              <Button variant="outline" className="w-full justify-start" onClick={() => void chooseAudio()} disabled={running}>
                <FileAudio className="size-4" /><span className="truncate">{audioPath ? fileNameFromPath(audioPath) : 'Choose WAV / MP3 / FLAC / OGG / M4A'}</span>
              </Button>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium">Target instrument</div>
              <Select value={targetId} onValueChange={changeTarget} disabled={running}>
                <SelectTrigger><SelectValue placeholder="Select instrument" /></SelectTrigger>
                <SelectContent>
                  {pitchedEntries.map((entry) => {
                    const singleNotes = entry.profile.rows.reduce((sum, row) => sum + row.keys.filter((key) => typeof key.pitch === 'number').length, 0);
                    const accompanimentKeys = entry.profile.rows.reduce((sum, row) => sum + row.keys.filter((key) => key.chord !== undefined).length, 0);
                    const layout = accompanimentKeys > 0
                      ? `${singleNotes} notes + ${accompanimentKeys} accompaniment keys`
                      : `${singleNotes} notes${entry.profile.timing.sustain ? ' · sustain' : ''}`;
                    return <SelectItem key={entry.profile.id} value={entry.profile.id}>{entry.profile.name} · {entry.profile.rows.length} row · {layout}</SelectItem>;
                  })}
                </SelectContent>
              </Select>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium">Transcription quality</div>
              <Select value={quality} onValueChange={changeQuality} disabled={running}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="quality">Online · MuScriptor full mix (Recommended)</SelectItem>
                  <SelectItem value="piano">Piano Web · Transkun (piano only)</SelectItem>
                  <SelectItem value="fast">Fast Offline · Basic Pitch</SelectItem>
                  <SelectItem value="best">Advanced Local · MuScriptor + Transkun + Demucs</SelectItem>
                </SelectContent>
              </Select>
              <p className="mt-1.5 text-[11px] text-muted-foreground">Recommended sends the selected audio to MuScriptor's hosted demo and receives MIDI back. Piano Web uses Transkun's browser app; Advanced Local keeps the older Python/GPU stack.</p>
            </div>
            {quality === 'quality' && (
              <label className="flex items-start gap-2 rounded-md border bg-muted/25 p-3 text-xs">
                <Checkbox checked={allowExternalAccess} onCheckedChange={(checked) => setAllowExternalAccess(checked === true)} disabled={running} />
                <span><span className="font-medium">Allow this audio to be uploaded to MuScriptor Online for this conversion.</span><span className="mt-1 block text-muted-foreground">The hosted demo states that uploaded audio is transcribed on the server and not kept afterwards. Basic Pitch remains the local fallback.</span></span>
              </label>
            )}
            {quality === 'best' && (
              <label className="flex items-start gap-2 rounded-md border bg-muted/25 p-3 text-xs">
                <Checkbox checked={allowExternalAccess} onCheckedChange={(checked) => setAllowExternalAccess(checked === true)} disabled={running} />
                <span><span className="font-medium">Allow Advanced Local model bootstrap/downloads for this session.</span><span className="mt-1 block text-muted-foreground">This can download large Python/Torch/model packages and may be very slow without a GPU.</span></span>
              </label>
            )}
            {quality === 'piano' ? (
              <div className="space-y-2 rounded-md border bg-muted/25 p-3">
                <p className="text-xs font-medium">Transkun Web is a piano-only browser transcriber.</p>
                <p className="text-[11px] text-muted-foreground">Open the web app, transcribe the same piano audio, download the MIDI, then import it here. Transkun Web runs client-side and does not expose a server API.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button asChild variant="outline"><a href="https://transkun-web.vercel.app/" target="_blank" rel="noreferrer"><ExternalLink className="size-4" />Open Transkun Web</a></Button>
                  <Button onClick={() => void importTranskunMidi()} disabled={!profile || running}><Upload className="size-4" />Import Transkun MIDI</Button>
                </div>
              </div>
            ) : (
              <Button className="w-full" disabled={!audioPath || !profile || running || ((quality === 'quality' || quality === 'best') && !allowExternalAccess)} onClick={() => void analyze()}>
                <WandSparkles className="size-4" />{running ? 'Analyzing…' : quality === 'quality' ? 'Upload & Convert Online' : quality === 'best' ? 'Run Advanced Local' : 'Analyze & Convert'}
              </Button>
            )}
            {running && <Button variant="outline" className="w-full" onClick={() => abortRef.current?.abort()}>Cancel current conversion</Button>}
            <div className="space-y-2"><Progress value={progress} /><p className="text-xs text-muted-foreground" role="status">{status}</p></div>
            {modelActivity.length > 0 && (
              <div className="rounded-md border bg-muted/30 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">Model activity</span>
                  <span className="text-[11px] text-muted-foreground">live · latest {Math.min(modelActivity.length, 8)} lines</span>
                </div>
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-muted-foreground">
                  {modelActivity.slice(-8).join('\n')}
                </pre>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-4">
          {!result ? (
            <Card className="min-h-72"><CardContent className="flex min-h-72 flex-col items-center justify-center gap-3 text-center text-muted-foreground">
              <Music2 className="size-10" />
              <div><p className="font-medium text-foreground">Tuning-first Genshin arrangement</p><p className="mt-1 max-w-2xl text-sm">Recommended keeps MuScriptor as the primary transcription source while Basic Pitch acts as a confidence vote. The v20 arranger locks the best global key first, preserves playable melody pitch-classes exactly, limits chromatic substitutions to the nearest playable scale degree, then applies section-aware texture reduction for the selected 3-row/21-key or 2-row/14-key profile.</p></div>
            </CardContent></Card>
          ) : (
            <>
              <Card>
                <CardHeader className="flex-row items-start justify-between gap-3">
                  <div><CardTitle className="text-sm">Transcription pipeline</CardTitle><p className="mt-1 text-xs text-muted-foreground">Requested {QUALITY_LABELS[pipeline?.requestedQuality ?? quality]} · actual {QUALITY_LABELS[pipeline?.actualQuality ?? 'fast']}</p></div>
                  <div className="flex flex-wrap gap-2"><Badge><Cpu className="mr-1 size-3" />{pipeline?.enginesUsed.length ?? 1} engine(s)</Badge><Badge variant="outline"><Gauge className="mr-1 size-3" />{result.evaluatedCandidates} arrangements</Badge></div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="text-xs"><span className="font-medium">Used:</span> {pipeline?.engineLabel}</div>
                  {result.rolePlan.leadSequence.length > 0 && <div className="text-xs text-muted-foreground">Lead plan: <span className="font-medium text-foreground">{result.rolePlan.leadSequence.slice(0, 6).join(' → ')}{result.rolePlan.leadSequence.length > 6 ? ' …' : ''}</span> · {result.rolePlan.sectionCount} section(s) · confidence {(result.rolePlan.confidence * 100).toFixed(0)}%</div>}
                  <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs text-muted-foreground">Tuning lock: <span className="font-medium text-foreground">v20 accuracy-first</span> · strong tonal matches use one global transpose; playable melody pitch-classes are octave-only. Listening validation is still pending.</div>
                  {pipeline?.fusion && <div className="text-xs text-muted-foreground">Fusion: {pipeline.fusion.sourceCount} sources · {pipeline.fusion.consensusNotes} consensus notes · {pipeline.fusion.outputNotes} fused notes.</div>}
                  {pipeline?.warnings.map((warning) => <div key={warning} className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">{warning}</div>)}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex-row items-center justify-between gap-3">
                  <div><CardTitle className="text-sm">Genshin arrangements</CardTitle><p className="mt-1 text-xs text-muted-foreground">Optimized for {profile?.name}; ★ is the highest-scoring candidate.</p></div>
                  <Badge variant="outline"><Activity className="mr-1 size-3" />Profile-driven mapping</Badge>
                </CardHeader>
                <CardContent>
                  <Tabs value={mode} onValueChange={(value) => setMode(value as ArrangementMode)}>
                    <TabsList>{(['melody', 'balanced', 'rich'] as const).map((name) => <TabsTrigger key={name} value={name} className="capitalize">{name}{result.recommended === name ? ' ★' : ''}</TabsTrigger>)}</TabsList>
                    {(['melody', 'balanced', 'rich'] as const).map((name) => (
                      <TabsContent key={name} value={name} className="mt-4 space-y-4">
                        <CandidateMetrics candidate={result.candidates[name]} />
                        {audioPreviewUrl && <ABPreview audioSrc={audioPreviewUrl} score={result.candidates[name].score} rawScore={pipeline?.score} />}
                        <div className="flex flex-wrap gap-2">
                          <Button onClick={() => void saveCandidate(result.candidates[name]).catch((error) => notifyError(error, 'Unable to save result'))}><Save className="size-4" />Save to Library</Button>
                          <Button variant="outline" onClick={() => void openPlayer()}><Play className="size-4" />Open in Player</Button>
                          <Button variant="outline" onClick={() => void openComposer()}><WandSparkles className="size-4" />Open in Composer</Button>
                          <Button variant="ghost" onClick={() => void useNavigationStore.getState().navigate('library')}><Library className="size-4" />Library</Button>
                        </div>
                      </TabsContent>
                    ))}
                  </Tabs>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
