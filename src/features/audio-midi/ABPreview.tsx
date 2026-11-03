import { Pause, Play, Repeat2, Volume2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Note, Score } from '@/core/model/score';
import { midiToFrequency } from '@/audio/synth';

type PreviewMode = 'original' | 'raw' | 'midi' | 'both';

interface Voice {
  oscillator: OscillatorNode;
  gain: GainNode;
}

type PreviewNote = Note & { pitch: number };

function scoreNotes(value: Score): PreviewNote[] {
  return value.tracks.filter((track) => !track.isDrum).flatMap((track) => track.notes)
    .filter((note): note is PreviewNote => typeof note.pitch === 'number')
    .sort((a, b) => a.startMs - b.startMs);
}

function cursorAt(notes: readonly PreviewNote[], timeMs: number): number {
  let low = 0;
  let high = notes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (notes[middle].startMs < timeMs - 40) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function ABPreview({ audioSrc, score, rawScore }: { audioSrc: string; score: Score; rawScore?: Score }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voicesRef = useRef<Set<Voice>>(new Set());
  const cursorRef = useRef(0);
  const activeNotesRef = useRef<PreviewNote[]>([]);
  const [mode, setMode] = useState<PreviewMode>('both');
  const [playing, setPlaying] = useState(false);
  const [durationSec, setDurationSec] = useState(0);
  const [positionSec, setPositionSec] = useState(0);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStartSec, setLoopStartSec] = useState(0);
  const [loopEndSec, setLoopEndSec] = useState(0);
  const optimizedNotes = useMemo(() => scoreNotes(score), [score]);
  const rawNotes = useMemo(() => rawScore ? scoreNotes(rawScore) : optimizedNotes, [rawScore, optimizedNotes]);
  const previewModes: PreviewMode[] = rawScore ? ['original', 'raw', 'midi', 'both'] : ['original', 'midi', 'both'];

  useEffect(() => {
    activeNotesRef.current = mode === 'raw' ? rawNotes : optimizedNotes;
  }, [mode, optimizedNotes, rawNotes]);

  const stopSynth = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    for (const voice of voicesRef.current) {
      try { voice.oscillator.stop(); } catch { /* already stopped */ }
      voice.gain.disconnect();
    }
    voicesRef.current.clear();
  };

  const syncMode = (next: PreviewMode) => {
    const shouldResumeSynth = audioRef.current !== null && !audioRef.current.paused;
    stopSynth();
    setMode(next);
    activeNotesRef.current = next === 'raw' ? rawNotes : optimizedNotes;
    cursorRef.current = cursorAt(activeNotesRef.current, (audioRef.current?.currentTime ?? 0) * 1000);
    if (audioRef.current) audioRef.current.volume = next === 'midi' || next === 'raw' ? 0 : 1;
    if (masterRef.current && contextRef.current) masterRef.current.gain.setValueAtTime(next === 'original' ? 0 : 0.18, contextRef.current.currentTime);
    if (shouldResumeSynth && next !== 'original') {
      timerRef.current = setInterval(schedule, 50);
      schedule();
    }
  };

  const ensureAudioContext = () => {
    if (!contextRef.current) {
      const context = new AudioContext();
      const master = context.createGain();
      master.gain.value = mode === 'original' ? 0 : 0.18;
      master.connect(context.destination);
      contextRef.current = context;
      masterRef.current = master;
    }
    void contextRef.current.resume();
  };

  const resyncCursor = () => {
    const notes = activeNotesRef.current;
    const timeMs = (audioRef.current?.currentTime ?? 0) * 1000;
    cursorRef.current = cursorAt(notes, timeMs);
  };

  const schedule = () => {
    const audio = audioRef.current;
    const context = contextRef.current;
    const master = masterRef.current;
    if (!audio || !context || !master || audio.paused) return;
    const notes = activeNotesRef.current;
    const nowAudioMs = audio.currentTime * 1000;
    const horizonMs = nowAudioMs + 280;
    while (cursorRef.current < notes.length && notes[cursorRef.current].startMs <= horizonMs) {
      const note = notes[cursorRef.current++];
      if (note.startMs < nowAudioMs - 60) continue;
      const start = context.currentTime + Math.max(0, (note.startMs - nowAudioMs) / 1000);
      const duration = Math.max(0.04, Math.min(1.8, note.durationMs / 1000));
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'triangle';
      oscillator.frequency.setValueAtTime(midiToFrequency(note.pitch), start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.015, Math.min(0.18, note.velocity * 0.12)), start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      oscillator.connect(gain).connect(master);
      const voice = { oscillator, gain };
      voicesRef.current.add(voice);
      oscillator.onended = () => { voicesRef.current.delete(voice); gain.disconnect(); };
      oscillator.start(start);
      oscillator.stop(start + duration + 0.01);
    }
  };

  const seek = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    stopSynth();
    audio.currentTime = Math.max(0, Math.min(durationSec || seconds, seconds));
    setPositionSec(audio.currentTime);
    resyncCursor();
    if (!audio.paused) {
      ensureAudioContext();
      timerRef.current = setInterval(schedule, 50);
    }
  };

  const updateLoopStart = (seconds: number) => {
    const next = Math.max(0, Math.min(seconds, Math.max(0, loopEndSec - 0.2)));
    setLoopStartSec(next);
  };

  const updateLoopEnd = (seconds: number) => {
    const next = Math.min(durationSec, Math.max(seconds, loopStartSec + 0.2));
    setLoopEndSec(next);
  };

  const start = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    ensureAudioContext();
    resyncCursor();
    stopSynth();
    ensureAudioContext();
    timerRef.current = setInterval(schedule, 50);
    await audio.play();
    setPlaying(true);
    schedule();
  };

  const pause = () => {
    audioRef.current?.pause();
    stopSynth();
    setPlaying(false);
  };

  useEffect(() => () => {
    stopSynth();
    void contextRef.current?.close();
  }, []);

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><div className="text-xs font-medium">Synchronized A/B preview</div><div className="text-[11px] text-muted-foreground">Original audio is the timing master; MIDI preview follows the same playback position.</div></div>
        <div className="flex gap-1">
          {previewModes.map((value) => <Button key={value} size="sm" variant={mode === value ? 'default' : 'outline'} onClick={() => syncMode(value)} className="capitalize">{value === 'midi' ? 'Optimized' : value}</Button>)}
        </div>
      </div>
      <audio
        ref={audioRef}
        src={audioSrc}
        preload="metadata"
        onLoadedMetadata={(event) => {
          const duration = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
          setDurationSec(duration);
          setLoopStartSec(0);
          setLoopEndSec(duration);
        }}
        onTimeUpdate={(event) => {
          const current = event.currentTarget.currentTime;
          setPositionSec(current);
          if (loopEnabled && loopEndSec > loopStartSec && current >= loopEndSec) seek(loopStartSec);
        }}
        onSeeked={() => { stopSynth(); resyncCursor(); if (!audioRef.current?.paused) { ensureAudioContext(); timerRef.current = setInterval(schedule, 50); } }}
        onPause={() => { stopSynth(); setPlaying(false); }}
        onEnded={() => { stopSynth(); setPlaying(false); }}
        className="hidden"
      />
      <div className="space-y-2">
        <input
          aria-label="Preview position"
          type="range"
          min={0}
          max={Math.max(0.1, durationSec)}
          step={0.05}
          value={Math.min(positionSec, Math.max(0.1, durationSec))}
          onChange={(event) => seek(Number(event.currentTarget.value))}
          className="w-full"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void (playing ? Promise.resolve(pause()) : start())}>{playing ? <Pause className="size-4" /> : <Play className="size-4" />}{playing ? 'Pause' : 'Play A/B'}</Button>
          <Button size="sm" variant={loopEnabled ? 'default' : 'outline'} onClick={() => setLoopEnabled((value) => !value)}><Repeat2 className="size-4" />Loop selection</Button>
          <Volume2 className="size-4 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">{mode === 'both' ? 'Original + optimized' : mode === 'midi' ? 'Optimized only' : mode === 'raw' ? 'Raw MuScriptor/fused MIDI' : 'Original only'} · {positionSec.toFixed(1)} / {durationSec.toFixed(1)} s</span>
        </div>
        {loopEnabled && durationSec > 0 && (
          <div className="grid gap-2 rounded-md bg-muted/30 p-2 sm:grid-cols-2">
            <label className="text-[11px] text-muted-foreground">Loop start · {loopStartSec.toFixed(1)} s<input aria-label="Loop start" type="range" min={0} max={durationSec} step={0.1} value={loopStartSec} onChange={(event) => updateLoopStart(Number(event.currentTarget.value))} className="mt-1 block w-full" /></label>
            <label className="text-[11px] text-muted-foreground">Loop end · {loopEndSec.toFixed(1)} s<input aria-label="Loop end" type="range" min={0} max={durationSec} step={0.1} value={loopEndSec} onChange={(event) => updateLoopEnd(Number(event.currentTarget.value))} className="mt-1 block w-full" /></label>
          </div>
        )}
      </div>
    </div>
  );
}
