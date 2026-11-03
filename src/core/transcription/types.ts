import type { Score } from '@/core/model/score';

export type TranscriptionEngineId = 'basic-pitch' | 'muscriptor' | 'transkun';
export type TranscriptionQuality = 'fast' | 'quality' | 'best' | 'piano';

export interface TranscriptionProgress {
  stage: 'decode' | 'separate' | 'transcribe' | 'fuse' | 'cleanup' | 'optimize';
  progress: number;
  message: string;
}

export interface TranscriptionResult {
  engine: TranscriptionEngineId;
  engineLabel: string;
  score: Score;
  noteCount: number;
  durationMs: number;
}

export interface TranscriptionEngine {
  id: TranscriptionEngineId;
  label: string;
  available(): Promise<boolean>;
  transcribe(
    bytes: Uint8Array,
    fileName: string,
    onProgress?: (progress: TranscriptionProgress) => void,
    signal?: AbortSignal,
  ): Promise<TranscriptionResult>;
}
