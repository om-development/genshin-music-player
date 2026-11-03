import type { Score } from '@/core/model/score';
import type { TranscriptionEngine, TranscriptionProgress, TranscriptionResult } from './types';

const MODEL_URL = '/models/basic-pitch/audio-midi-model.json';
const SAMPLE_RATE = 22_050;

type BasicPitchModule = typeof import('@spotify/basic-pitch');
let modulePromise: Promise<BasicPitchModule> | null = null;

function loadBasicPitch(): Promise<BasicPitchModule> {
  modulePromise ??= import('@spotify/basic-pitch');
  return modulePromise;
}

async function decodeAudio(bytes: Uint8Array, signal?: AbortSignal): Promise<AudioBuffer> {
  if (signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  try {
    const copy = Uint8Array.from(bytes).buffer;
    return await context.decodeAudioData(copy);
  } finally {
    await context.close();
  }
}


export function mixAudioBufferToMono(audio: AudioBuffer): Float32Array {
  const mono = new Float32Array(audio.length);
  const channels = Math.max(1, audio.numberOfChannels);
  for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
    const input = audio.getChannelData(channel);
    for (let index = 0; index < audio.length; index += 1) mono[index] += input[index] / channels;
  }
  return mono;
}

function titleFromFileName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '') || 'Audio transcription';
}

function emit(onProgress: ((progress: TranscriptionProgress) => void) | undefined, progress: TranscriptionProgress): void {
  onProgress?.(progress);
}

export const basicPitchEngine: TranscriptionEngine = {
  id: 'basic-pitch',
  label: 'Basic Pitch (Fast Offline)',
  async available() {
    try {
      await loadBasicPitch();
      return true;
    } catch {
      return false;
    }
  },
  async transcribe(bytes, fileName, onProgress, signal): Promise<TranscriptionResult> {
    emit(onProgress, { stage: 'decode', progress: 0, message: 'Decoding audio' });
    const audio = await decodeAudio(bytes, signal);
    emit(onProgress, { stage: 'decode', progress: 1, message: 'Audio decoded' });

    const { BasicPitch, noteFramesToTime, outputToNotesPoly } = await loadBasicPitch();
    if (signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
    const frames: number[][] = [];
    const onsets: number[][] = [];
    const basicPitch = new BasicPitch(MODEL_URL);
    const mono = mixAudioBufferToMono(audio);

    await basicPitch.evaluateModel(
      mono,
      (frameBatch, onsetBatch) => {
        if (signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
        frames.push(...frameBatch);
        onsets.push(...onsetBatch);
      },
      (progress) => emit(onProgress, { stage: 'transcribe', progress, message: `Detecting notes ${Math.floor(progress * 100)}%` }),
    );

    if (signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
    emit(onProgress, { stage: 'cleanup', progress: 0, message: 'Converting model output to notes' });
    const detected = noteFramesToTime(
      outputToNotesPoly(frames, onsets, 0.5, 0.3, 11, true, 3000, 0, true),
    );

    const score: Score = {
      meta: { title: titleFromFileName(fileName), source: 'midi' },
      tracks: [
        {
          id: 'audio-main',
          name: 'Transcribed audio',
          isDrum: false,
          notes: detected
            .map((note) => ({
              startMs: Math.max(0, note.startTimeSeconds * 1000),
              durationMs: Math.max(1, note.durationSeconds * 1000),
              pitch: note.pitchMidi,
              velocity: Math.max(0, Math.min(1, note.amplitude)),
            }))
            .filter((note) => Number.isInteger(note.pitch) && note.pitch >= 0 && note.pitch <= 127)
            .sort((a, b) => a.startMs - b.startMs || (b.pitch ?? 0) - (a.pitch ?? 0)),
        },
      ],
    };
    const noteCount = score.tracks[0].notes.length;
    const durationMs = score.tracks[0].notes.reduce((max, note) => Math.max(max, note.startMs + note.durationMs), 0);
    emit(onProgress, { stage: 'cleanup', progress: 1, message: `Detected ${noteCount} notes` });
    return { engine: 'basic-pitch', engineLabel: 'Basic Pitch (Fast Offline)', score, noteCount, durationMs };
  },
};
