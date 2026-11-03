export const CALIBRATION_SAMPLE_MIN_MS = -1000;
export const CALIBRATION_SAMPLE_MAX_MS = 1000;
export const CALIBRATION_MIN_SAMPLES = 3;
export const CLOUD_OFFSET_MIN_MS = -200;
export const CLOUD_OFFSET_MAX_MS = 500;

export interface CalibrationEstimate {
  acceptedSamples: number;
  rejectedSamples: number;
  suggestionMs: number | null;
}

/** Estimates a signed cloud timing adjustment from user-observed cue reactions. */
export function estimateCloudTimingOffset(samplesMs: readonly number[]): CalibrationEstimate {
  const valid = samplesMs
    .filter((sample) => Number.isFinite(sample) && sample >= CALIBRATION_SAMPLE_MIN_MS && sample <= CALIBRATION_SAMPLE_MAX_MS)
    .toSorted((a, b) => a - b);
  if (valid.length < CALIBRATION_MIN_SAMPLES) {
    return {
      acceptedSamples: valid.length,
      rejectedSamples: samplesMs.length - valid.length,
      suggestionMs: null,
    };
  }
  const middle = Math.floor(valid.length / 2);
  const median = valid.length % 2 === 0 ? (valid[middle - 1]! + valid[middle]!) / 2 : valid[middle]!;
  return {
    acceptedSamples: valid.length,
    rejectedSamples: samplesMs.length - valid.length,
    suggestionMs: Math.round(Math.max(CLOUD_OFFSET_MIN_MS, Math.min(CLOUD_OFFSET_MAX_MS, -median))),
  };
}
