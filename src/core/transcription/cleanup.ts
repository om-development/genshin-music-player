import type { Note, Score, Track } from '@/core/model/score';

export interface CleanupStats {
  inputNotes: number;
  outputNotes: number;
  removedShort: number;
  removedQuiet: number;
  mergedDuplicates: number;
}

export interface CleanupResult {
  score: Score;
  stats: CleanupStats;
}

export interface CleanupOptions {
  mode?: 'standard' | 'conservative' | 'primary-safe';
}

interface CleanupThresholds {
  minDurationMs: number;
  minVelocity: number;
  duplicateOnsetMs: number;
  duplicateDurationMs: number;
}

const STANDARD_THRESHOLDS: CleanupThresholds = {
  minDurationMs: 38,
  minVelocity: 0.04,
  duplicateOnsetMs: 24,
  duplicateDurationMs: 55,
};

const CONSERVATIVE_THRESHOLDS: CleanupThresholds = {
  minDurationMs: 20,
  minVelocity: 0.02,
  duplicateOnsetMs: 10,
  duplicateDurationMs: 35,
};

const PRIMARY_SAFE_THRESHOLDS: CleanupThresholds = {
  // A high-quality MuScriptor/Transkun primary is already a musical transcription.
  // Preserve every authored note and only merge near-identical duplicate observations;
  // texture reduction belongs to the Genshin arranger, not this transcription boundary.
  minDurationMs: 0,
  minVelocity: 0,
  duplicateOnsetMs: 2,
  duplicateDurationMs: 5,
};

function cleanTrack(track: Track, stats: CleanupStats, thresholds: CleanupThresholds): Track {
  const sorted = [...track.notes]
    .filter((note) => {
      if (note.durationMs < thresholds.minDurationMs) {
        stats.removedShort += 1;
        return false;
      }
      if (note.velocity < thresholds.minVelocity) {
        stats.removedQuiet += 1;
        return false;
      }
      return true;
    })
    .sort((a, b) => a.startMs - b.startMs || (b.pitch ?? 0) - (a.pitch ?? 0));

  const kept: Note[] = [];
  for (const note of sorted) {
    const duplicate = kept.findLast((candidate) =>
      candidate.pitch === note.pitch &&
      Math.abs(candidate.startMs - note.startMs) <= thresholds.duplicateOnsetMs &&
      Math.abs(candidate.durationMs - note.durationMs) <= thresholds.duplicateDurationMs,
    );
    if (duplicate) {
      duplicate.startMs = Math.min(duplicate.startMs, note.startMs);
      duplicate.durationMs = Math.max(duplicate.durationMs, note.durationMs);
      duplicate.velocity = Math.max(duplicate.velocity, note.velocity);
      stats.mergedDuplicates += 1;
      continue;
    }
    kept.push({ ...note });
  }
  return { ...track, notes: kept };
}

export function cleanupTranscription(score: Score, options: CleanupOptions = {}): CleanupResult {
  const thresholds = options.mode === 'primary-safe'
    ? PRIMARY_SAFE_THRESHOLDS
    : options.mode === 'conservative'
      ? CONSERVATIVE_THRESHOLDS
      : STANDARD_THRESHOLDS;
  const stats: CleanupStats = {
    inputNotes: score.tracks.reduce((sum, track) => sum + track.notes.length, 0),
    outputNotes: 0,
    removedShort: 0,
    removedQuiet: 0,
    mergedDuplicates: 0,
  };
  const tracks = score.tracks.map((track) => cleanTrack(track, stats, thresholds)).filter((track) => track.notes.length > 0);
  stats.outputNotes = tracks.reduce((sum, track) => sum + track.notes.length, 0);
  return { score: { ...score, tracks }, stats };
}
