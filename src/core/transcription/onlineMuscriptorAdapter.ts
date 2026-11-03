import { invoke } from '@tauri-apps/api/core';
import { parseMidi } from '@/core/parsers/midi';
import type { Score } from '@/core/model/score';
import { hasTauriRuntime } from '@/ipc/commands';

export const DEFAULT_MUSCRIPTOR_ONLINE_ENDPOINT = 'https://muscriptor.kyutai.org/transcribe';

interface OnlineMuscriptorResponse {
  midiBytes: number[];
  elapsedMs: number;
  endpoint: string;
}

export interface OnlineMuscriptorResult {
  score: Score;
  label: string;
  elapsedMs: number;
  endpoint: string;
}

export async function transcribeOnlineMuscriptor(
  jobId: string,
  audioPath: string,
  fileName: string,
  endpoint = DEFAULT_MUSCRIPTOR_ONLINE_ENDPOINT,
): Promise<OnlineMuscriptorResult> {
  if (!hasTauriRuntime()) throw new Error('Online MuScriptor requires the desktop app runtime.');
  const result = await invoke<OnlineMuscriptorResponse>('audio_transcribe_online_muscriptor', {
    jobId,
    audioPath,
    endpoint,
  });
  return {
    score: parseMidi(Uint8Array.from(result.midiBytes), fileName.replace(/\.[^.]+$/, '') || 'Audio transcription'),
    label: 'MuScriptor Online',
    elapsedMs: result.elapsedMs,
    endpoint: result.endpoint,
  };
}
