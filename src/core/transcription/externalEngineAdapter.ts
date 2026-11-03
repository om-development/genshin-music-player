import { invoke } from '@tauri-apps/api/core';
import { parseMidi } from '@/core/parsers/midi';
import type { Score } from '@/core/model/score';
import { hasTauriRuntime } from '@/ipc/commands';

export type ExternalEngineId = 'muscriptor-medium' | 'muscriptor-large' | 'transkun' | 'transkun-separated';

export interface AudioModelCapabilities {
  uvxAvailable: boolean;
  nvidiaAvailable: boolean;
  ffmpegAvailable: boolean;
  hfTokenPresent: boolean;
  hfAuthenticated: boolean;
  hfUsername: string | null;
  muscriptorRequiresLicenseAcceptance: boolean;
  muscriptorAvailable: boolean;
  muscriptorBootstrapAvailable: boolean;
  transkunAvailable: boolean;
  separatorAvailable: boolean;
  transkunBootstrapAvailable: boolean;
  separatorBootstrapAvailable: boolean;
}

interface ExternalTranscriptionResult {
  engine: ExternalEngineId;
  engineLabel: string;
  midiBytes: number[];
  elapsedMs: number;
  usedCuda: boolean;
  usedSourceSeparation: boolean;
}

export interface ExternalScoreResult {
  engine: ExternalEngineId;
  label: string;
  score: Score;
  elapsedMs: number;
  usedCuda: boolean;
  usedSourceSeparation: boolean;
}

export async function getAudioModelCapabilities(): Promise<AudioModelCapabilities> {
  if (!hasTauriRuntime()) {
    return {
      uvxAvailable: false,
      nvidiaAvailable: false,
      ffmpegAvailable: false,
      hfTokenPresent: false,
      hfAuthenticated: false,
      hfUsername: null,
      muscriptorRequiresLicenseAcceptance: true,
      muscriptorAvailable: false,
      muscriptorBootstrapAvailable: false,
      transkunAvailable: false,
      separatorAvailable: false,
      transkunBootstrapAvailable: false,
      separatorBootstrapAvailable: false,
    };
  }
  return invoke<AudioModelCapabilities>('audio_model_capabilities');
}

export async function cancelExternalTranscription(jobId: string): Promise<boolean> {
  if (!hasTauriRuntime()) return false;
  return invoke<boolean>('audio_transcription_cancel', { jobId });
}

export async function transcribeExternal(
  jobId: string,
  audioPath: string,
  fileName: string,
  engine: ExternalEngineId,
): Promise<ExternalScoreResult> {
  const result = await invoke<ExternalTranscriptionResult>('audio_transcribe_external', {
    jobId,
    audioPath,
    engine,
  });
  const bytes = Uint8Array.from(result.midiBytes);
  return {
    engine: result.engine,
    label: result.engineLabel,
    score: parseMidi(bytes, fileName.replace(/\.[^.]+$/, '') || 'Audio transcription'),
    elapsedMs: result.elapsedMs,
    usedCuda: result.usedCuda,
    usedSourceSeparation: result.usedSourceSeparation,
  };
}
