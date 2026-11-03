import type { InstrumentProfile } from '@/core/model/instrument';

export type InstrumentLayoutKind = 'standard21' | 'alternate21' | 'sustain21' | 'chordHybrid21' | 'compact14' | 'vocal14' | 'other';

export interface InstrumentChordKey {
  code: string;
  label: string;
  pitches: readonly number[];
}

export interface InstrumentTarget {
  instrumentId: string;
  instrumentName: string;
  playablePitches: readonly number[];
  pitchToCode: ReadonlyMap<number, string>;
  rows: readonly (readonly number[])[];
  minPitch: number;
  maxPitch: number;
  minRepeatGapMs: number;
  physicalKeyCount: number;
  singleNoteKeyCount: number;
  chordKeys: readonly InstrumentChordKey[];
  layoutKind: InstrumentLayoutKind;
  sustainCapable: boolean;
}

export function buildInstrumentTarget(profile: InstrumentProfile): InstrumentTarget {
  if (profile.kind !== 'pitched') throw new Error(`Instrument “${profile.name}” is not pitched`);

  const rows = profile.rows.map((row) =>
    row.keys.flatMap((key) => (typeof key.pitch === 'number' ? [key.pitch] : [])),
  );
  const pitchToCode = new Map<number, string>();
  for (const row of profile.rows) {
    for (const key of row.keys) {
      if (typeof key.pitch === 'number' && !pitchToCode.has(key.pitch)) pitchToCode.set(key.pitch, key.code);
    }
  }
  const playablePitches = [...pitchToCode.keys()].sort((a, b) => a - b);
  if (playablePitches.length === 0) throw new Error(`Instrument “${profile.name}” has no playable single-note pitches`);
  const chordKeys = profile.rows.flatMap((row) => row.keys.flatMap((key) => key.chord
    ? [{ code: key.code, label: key.label ?? key.code, pitches: [...key.chord] }]
    : []));
  const physicalKeyCount = profile.rows.reduce((sum, row) => sum + row.keys.length, 0);
  const standardPitchClasses = new Set([0, 2, 4, 5, 7, 9, 11]);
  const targetPitchClasses = new Set(playablePitches.map((pitch) => ((pitch % 12) + 12) % 12));
  const standardScale = targetPitchClasses.size === standardPitchClasses.size
    && [...targetPitchClasses].every((pc) => standardPitchClasses.has(pc));
  const layoutKind: InstrumentLayoutKind = chordKeys.length > 0 && physicalKeyCount >= 21
    ? 'chordHybrid21'
    : profile.category === 'keyboard' && playablePitches.length >= 21
      ? 'sustain21'
      : profile.category === 'vocal' && playablePitches.length === 14
        ? 'vocal14'
        : playablePitches.length <= 14 || profile.rows.length <= 2
          ? 'compact14'
          : playablePitches.length >= 21 && !standardScale
            ? 'alternate21'
            : playablePitches.length >= 21
              ? 'standard21'
              : 'other';

  return {
    instrumentId: profile.id,
    instrumentName: profile.name,
    playablePitches,
    pitchToCode,
    rows,
    minPitch: playablePitches[0],
    maxPitch: playablePitches[playablePitches.length - 1],
    minRepeatGapMs: profile.timing.minRepeatGapMs,
    physicalKeyCount,
    singleNoteKeyCount: playablePitches.length,
    chordKeys,
    layoutKind,
    sustainCapable: profile.timing.sustain || profile.category === 'keyboard' || profile.category === 'horn' || profile.category === 'vocal',
  };
}

export function isCompactLayout(target: InstrumentTarget): boolean {
  return target.layoutKind === 'compact14' || target.layoutKind === 'vocal14';
}

/** Vintage Lyre has asymmetric sounding rows, so pitch-class-only folding is unsafe. */
export function usesExactGridTuning(target: InstrumentTarget): boolean {
  return target.layoutKind === 'alternate21';
}

export function nearestPlayablePitch(
  target: InstrumentTarget,
  sourcePitch: number,
  previousMappedPitch?: number,
  previousSourcePitch?: number,
): { pitch: number; distance: number; octaveRelocated: boolean } {
  const exactOctaves: number[] = [];
  for (const pitch of target.playablePitches) {
    if (((pitch - sourcePitch) % 12 + 12) % 12 === 0) exactOctaves.push(pitch);
  }
  if (exactOctaves.length > 0) {
    const pitch = exactOctaves.reduce((best, current) =>
      Math.abs(current - sourcePitch) < Math.abs(best - sourcePitch) ? current : best,
    );
    return { pitch, distance: Math.abs(pitch - sourcePitch), octaveRelocated: pitch !== sourcePitch };
  }

  const sourceDirection =
    previousSourcePitch === undefined ? 0 : Math.sign(sourcePitch - previousSourcePitch);
  let bestPitch = target.playablePitches[0];
  let bestCost = Number.POSITIVE_INFINITY;
  for (const pitch of target.playablePitches) {
    const semitoneDistance = Math.abs(pitch - sourcePitch);
    const pitchClassDistance = Math.min(semitoneDistance % 12, 12 - (semitoneDistance % 12));
    const mappedDirection = previousMappedPitch === undefined ? 0 : Math.sign(pitch - previousMappedPitch);
    const directionPenalty = sourceDirection !== 0 && mappedDirection !== 0 && sourceDirection !== mappedDirection ? 1.75 : 0;
    const rangeEdgePenalty = pitch === target.minPitch || pitch === target.maxPitch ? 0.15 : 0;
    const cost = semitoneDistance + pitchClassDistance * 0.35 + directionPenalty + rangeEdgePenalty;
    if (cost < bestCost || (cost === bestCost && pitch > bestPitch)) {
      bestPitch = pitch;
      bestCost = cost;
    }
  }
  return {
    pitch: bestPitch,
    distance: Math.abs(bestPitch - sourcePitch),
    octaveRelocated: Math.abs(bestPitch - sourcePitch) >= 12,
  };
}
