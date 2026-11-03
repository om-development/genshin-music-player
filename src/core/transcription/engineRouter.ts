import { basicPitchEngine } from './basicPitchAdapter';
import type { TranscriptionEngine, TranscriptionQuality } from './types';

export interface EngineRoute {
  engine: TranscriptionEngine;
  requestedQuality: TranscriptionQuality;
  actualQuality: 'fast';
  degraded: boolean;
  reason?: string;
}

/**
 * Phase 13A ships the native engine contract with Basic Pitch as the local baseline.
 * MuScriptor / Transkun sidecars are added in Phase 13C. Quality modes never silently
 * pretend that Basic Pitch is the final Best Quality pipeline.
 */
export async function routeTranscriptionEngine(quality: TranscriptionQuality): Promise<EngineRoute> {
  if (!(await basicPitchEngine.available())) throw new Error('Basic Pitch is not installed. Run pnpm install before building the application.');
  if (quality === 'fast') return { engine: basicPitchEngine, requestedQuality: quality, actualQuality: 'fast', degraded: false };
  return {
    engine: basicPitchEngine,
    requestedQuality: quality,
    actualQuality: 'fast',
    degraded: true,
    reason: 'The quality model pack is not installed yet. Phase 13C will add MuScriptor and Transkun; this run uses the Fast Offline engine and is labeled accordingly.',
  };
}
