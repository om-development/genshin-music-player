import type { Score } from '@/core/model/score';
import { basicPitchEngine } from './basicPitchAdapter';
import { cleanupTranscription, type CleanupStats } from './cleanup';
import { cancelExternalTranscription, transcribeExternal, type ExternalEngineId, type ExternalScoreResult } from './externalEngineAdapter';
import { transcribeOnlineMuscriptor } from './onlineMuscriptorAdapter';
import { fuseTranscriptions, type FusionInput, type FusionStats } from './fusion';
import type { TranscriptionProgress, TranscriptionQuality } from './types';

export interface QualityPipelineResult {
  score: Score;
  requestedQuality: TranscriptionQuality;
  actualQuality: TranscriptionQuality;
  engineLabel: string;
  enginesUsed: string[];
  warnings: string[];
  cleanup: CleanupStats;
  fusion?: FusionStats;
  durationMs: number;
}

interface PipelineArgs {
  bytes: Uint8Array;
  audioPath: string;
  fileName: string;
  quality: TranscriptionQuality;
  jobPrefix: string;
  onProgress?: (progress: TranscriptionProgress) => void;
  signal?: AbortSignal;
}

function progress(
  callback: PipelineArgs['onProgress'],
  stage: TranscriptionProgress['stage'],
  value: number,
  message: string,
): void {
  callback?.({ stage, progress: Math.max(0, Math.min(1, value)), message });
}

function externalToFusion(result: ExternalScoreResult, primary = false): FusionInput {
  const weight = result.engine.startsWith('muscriptor') ? 1.0 : result.engine === 'transkun' ? 1.05 : 0.95;
  return { id: result.engine, score: result.score, weight, primary };
}

function basicToFusion(score: Score): FusionInput {
  return { id: 'basic-pitch', score, weight: 0.58 };
}

async function tryExternal(
  args: PipelineArgs,
  engine: ExternalEngineId,
  warnings: string[],
  index: number,
): Promise<ExternalScoreResult | null> {
  if (args.signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
  const jobId = `${args.jobPrefix}-${engine}`;
  progress(args.onProgress, engine === 'transkun-separated' ? 'separate' : 'transcribe', 0.28 + index * 0.14, `Running ${engine.replaceAll('-', ' ')}`);
  const cancel = () => { void cancelExternalTranscription(jobId); };
  args.signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await transcribeExternal(jobId, args.audioPath, args.fileName, engine);
  } catch (error) {
    if (args.signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
    const message = error instanceof Error ? error.message : typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error);
    warnings.push(`${engine}: ${message}`);
    return null;
  } finally {
    args.signal?.removeEventListener('abort', cancel);
  }
}


async function tryOnlineMuscriptor(args: PipelineArgs, warnings: string[]): Promise<FusionInput | null> {
  if (args.signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
  const jobId = `${args.jobPrefix}-muscriptor-online`;
  progress(args.onProgress, 'transcribe', 0.28, 'Uploading audio to MuScriptor Online');
  const cancel = () => { void cancelExternalTranscription(jobId); };
  args.signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await transcribeOnlineMuscriptor(jobId, args.audioPath, args.fileName);
    return { id: 'muscriptor-online', score: result.score, weight: 1.0, primary: true };
  } catch (error) {
    if (args.signal?.aborted) throw new DOMException('Transcription cancelled', 'AbortError');
    const message = error instanceof Error ? error.message : typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error);
    warnings.push(`muscriptor-online: ${message}`);
    return null;
  } finally {
    args.signal?.removeEventListener('abort', cancel);
  }
}


export function resolveActualQuality(
  requested: TranscriptionQuality,
  completedEngines: readonly ExternalEngineId[],
): TranscriptionQuality {
  const hasMuLarge = completedEngines.includes('muscriptor-large');
  const hasMuMedium = completedEngines.includes('muscriptor-medium');
  const hasTranskun = completedEngines.includes('transkun') || completedEngines.includes('transkun-separated');
  if (requested === 'best') {
    if (hasMuLarge && hasTranskun) return 'best';
    if (hasMuLarge) return 'quality';
    if (hasTranskun) return 'piano';
    return 'fast';
  }
  if (requested === 'quality') return hasMuMedium ? 'quality' : 'fast';
  if (requested === 'piano') return hasTranskun ? 'piano' : 'fast';
  return 'fast';
}

export async function transcribeQualityPipeline(args: PipelineArgs): Promise<QualityPipelineResult> {
  const warnings: string[] = [];
  const started = performance.now();
  progress(args.onProgress, 'decode', 0, 'Preparing transcription pipeline');

  if (args.quality === 'fast') {
    const basic = await basicPitchEngine.transcribe(args.bytes, args.fileName, args.onProgress, args.signal);
    const cleaned = cleanupTranscription(basic.score);
    return {
      score: cleaned.score,
      requestedQuality: 'fast',
      actualQuality: 'fast',
      engineLabel: basic.engineLabel,
      enginesUsed: [basic.engineLabel],
      warnings,
      cleanup: cleaned.stats,
      durationMs: performance.now() - started,
    };
  }

  // Basic Pitch is deliberately retained as a lightweight independent vote.
  progress(args.onProgress, 'transcribe', 0.06, 'Running fast independent transcription vote');
  const basic = await basicPitchEngine.transcribe(
    args.bytes,
    args.fileName,
    (next) => progress(args.onProgress, next.stage, 0.06 + next.progress * 0.20, next.message),
    args.signal,
  );

  const fusionInputs: FusionInput[] = [];
  const enginesUsed: string[] = [];
  const completedExternal: ExternalEngineId[] = [];

  if (args.quality === 'piano') {
    // Piano Web is handled as a companion workflow in AudioToMidiPage: Transkun Web has no server API.
    warnings.push('Piano Web uses transkun-web.vercel.app in the browser. Import the downloaded MIDI back into this page for Genshin optimization.');
  } else if (args.quality === 'quality') {
    const online = await tryOnlineMuscriptor(args, warnings);
    if (online) {
      fusionInputs.push(online);
      enginesUsed.push('MuScriptor Online');
    } else {
      // The official hosted demo is free but shared and can return HTTP 503 while another
      // transcription owns the worker. After the bounded hosted retry, prefer the local
      // Medium model when available instead of immediately mislabelling the run as Fast.
      const medium = await tryExternal(args, 'muscriptor-medium', warnings, 0);
      if (medium) {
        fusionInputs.push(externalToFusion(medium, true));
        enginesUsed.push(medium.label);
        completedExternal.push('muscriptor-medium');
      }
    }
  } else {
    const muscriptor = await tryExternal(args, 'muscriptor-large', warnings, 0);
    if (muscriptor) {
      fusionInputs.push(externalToFusion(muscriptor, true));
      enginesUsed.push(muscriptor.label);
      completedExternal.push('muscriptor-large');
    }

    // Best Quality deliberately runs both the direct piano specialist and a separated-piano vote.
    // Secondary-only notes still require consensus in fusion, so a piano model cannot flood a full mix
    // with unconfirmed notes. MuScriptor remains the primary full-mix transcription when available.
    const transkun = await tryExternal(args, 'transkun', warnings, 1);
    if (transkun) {
      fusionInputs.push(externalToFusion(transkun, !muscriptor));
      enginesUsed.push(transkun.label);
      completedExternal.push('transkun');
    }

    const separated = await tryExternal(args, 'transkun-separated', warnings, 2);
    if (separated) {
      fusionInputs.push(externalToFusion(separated, !muscriptor && !transkun));
      enginesUsed.push(separated.label);
      completedExternal.push('transkun-separated');
    }
  }

  const hasOnlineMuscriptor = enginesUsed.includes('MuScriptor Online');
  const actualQuality = args.quality === 'quality'
    ? (hasOnlineMuscriptor || completedExternal.includes('muscriptor-medium') ? 'quality' : 'fast')
    : resolveActualQuality(args.quality, completedExternal);
  fusionInputs.push(basicToFusion(basic.score));
  enginesUsed.push(basic.engineLabel);
  progress(args.onProgress, 'fuse', 0.78, 'Fusing independent transcription results');
  const fused = fuseTranscriptions(fusionInputs, args.fileName.replace(/\.[^.]+$/, '') || 'Audio transcription');
  const hasPrimaryExternal = fusionInputs.some((input) => input.primary && input.id !== 'basic-pitch');
  const cleaned = cleanupTranscription(fused.score, { mode: hasPrimaryExternal ? 'primary-safe' : 'standard' });
  progress(args.onProgress, 'cleanup', 1, `Prepared ${cleaned.stats.outputNotes} notes for Genshin optimization${hasPrimaryExternal ? ' with primary timing and note content preserved' : ''}`);

  if (actualQuality !== args.quality) {
    const reason = args.quality === 'quality'
      ? 'The hosted MuScriptor demo did not accept the job and no local MuScriptor Medium run completed.'
      : 'Missing model paths are never reported as Best Quality.';
    warnings.unshift(`Requested ${args.quality} but the strongest completed pipeline was ${actualQuality}. ${reason}`);
  }

  return {
    score: cleaned.score,
    requestedQuality: args.quality,
    actualQuality,
    engineLabel: enginesUsed.join(' + '),
    enginesUsed,
    warnings,
    cleanup: cleaned.stats,
    fusion: fused.stats,
    durationMs: performance.now() - started,
  };
}
