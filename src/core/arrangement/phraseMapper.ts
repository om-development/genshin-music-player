import type { Note } from '@/core/model/score';
import { usesExactGridTuning, type InstrumentTarget } from './instrumentTarget';
import { pitchClass, pitchClassDistance, type MelodyPhrase, type TonalContext } from './melodyAnalysis';

export interface PhraseMappedNote {
  pitch: number;
  mappingCost: number;
  pitchClassDistance: number;
  octaveRelocated: boolean;
  phraseId: number;
}

export interface PhraseMappingResult {
  byNote: ReadonlyMap<Note, PhraseMappedNote>;
  contourRetentionPercent: number;
  phraseContinuityPercent: number;
}

const MAJOR_DEGREES = [0, 2, 4, 5, 7, 9, 11] as const;
const MINOR_DEGREES = [0, 2, 3, 5, 7, 8, 10] as const;

function nearestScaleDegree(sourcePitch: number, tonal: TonalContext): { degree: number; accidental: number } {
  const intervals = tonal.mode === 'major' ? MAJOR_DEGREES : MINOR_DEGREES;
  let best = { degree: 0, accidental: 0, distance: Number.POSITIVE_INFINITY };
  for (let degree = 0; degree < intervals.length; degree += 1) {
    const pc = (tonal.root + intervals[degree]) % 12;
    const octave = Math.round((sourcePitch - pc) / 12);
    const diatonicPitch = pc + octave * 12;
    const accidental = sourcePitch - diatonicPitch;
    const distance = Math.abs(accidental);
    if (distance < best.distance || (distance === best.distance && Math.abs(accidental) < Math.abs(best.accidental))) {
      best = { degree, accidental, distance };
    }
  }
  return { degree: best.degree, accidental: best.accidental };
}

function exactGridDegreePitch(
  sourcePitch: number,
  target: InstrumentTarget,
  tonal: TonalContext,
  preferredShift: number,
  degreeOffset = 0,
): number {
  const preferredPitch = sourcePitch + preferredShift * 12;
  const rows = target.rows.filter((row) => row.length >= 7).map((row) => [...row].sort((a, b) => a - b));
  if (rows.length === 0) {
    return target.playablePitches.reduce((best, candidate) =>
      Math.abs(candidate - preferredPitch) < Math.abs(best - preferredPitch) ? candidate : best,
    );
  }
  const row = rows.reduce((best, candidate) => {
    const center = candidate.reduce((sum, pitch) => sum + pitch, 0) / candidate.length;
    const bestCenter = best.reduce((sum, pitch) => sum + pitch, 0) / best.length;
    return Math.abs(center - preferredPitch) < Math.abs(bestCenter - preferredPitch) ? candidate : best;
  });
  const { degree, accidental } = nearestScaleDegree(sourcePitch, tonal);
  const mappedDegree = ((degree + degreeOffset) % row.length + row.length) % row.length;
  const base = row[Math.min(mappedDegree, row.length - 1)];
  if (accidental === 0) return base;
  const desired = base + Math.max(-2, Math.min(2, accidental));
  return row.reduce((best, candidate) =>
    Math.abs(candidate - desired) < Math.abs(best - desired) ? candidate : best,
  );
}

function exactGridPhraseDegreeOffset(
  sourcePitches: readonly number[],
  target: InstrumentTarget,
  tonal: TonalContext,
  preferredShift: number,
): number {
  if (!usesExactGridTuning(target) || sourcePitches.length < 2) return 0;
  const degreeCount = Math.max(1, ...target.rows.map((row) => row.length));
  let bestOffset = 0;
  let bestCost = Number.POSITIVE_INFINITY;

  for (let offset = 0; offset < degreeCount; offset += 1) {
    const mapped = sourcePitches.map((pitch) => exactGridDegreePitch(pitch, target, tonal, preferredShift, offset));
    let cost = mapped.reduce((sum, pitch, index) => sum + Math.abs(pitch - sourcePitches[index]) * 0.55, 0);

    for (let index = 1; index < mapped.length; index += 1) {
      const sourceInterval = sourcePitches[index] - sourcePitches[index - 1];
      const mappedInterval = mapped[index] - mapped[index - 1];
      if (sourceInterval === 0) {
        cost += Math.abs(mappedInterval) * 0.35;
        continue;
      }
      const sourceDirection = Math.sign(sourceInterval);
      const mappedDirection = Math.sign(mappedInterval);
      if (mappedDirection !== sourceDirection) cost += mappedDirection === 0 ? 14 : 30;
      cost += Math.abs(Math.abs(mappedInterval) - Math.min(12, Math.abs(sourceInterval))) * 0.8;
      cost += Math.max(0, Math.abs(mappedInterval) - 7) * 1.4;
    }

    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      bestOffset = offset;
    }
  }
  return bestOffset;
}

function preferredOctaveShift(sourcePitches: readonly number[], target: InstrumentTarget): number {
  const sorted = [...sourcePitches].sort((a, b) => a - b);
  const sourceMedian = sorted[Math.floor(sorted.length / 2)] ?? ((target.minPitch + target.maxPitch) / 2);
  const targetCenter = (target.minPitch + target.maxPitch) / 2;
  // On Vintage, the octave is part of the tuning because each row has a
  // different pitch set. If a phrase already sits on the instrument, do not
  // drag it toward the global center and accidentally change rows.
  if (usesExactGridTuning(target) && sourceMedian >= target.minPitch - 2 && sourceMedian <= target.maxPitch + 2) return 0;
  return Math.max(-5, Math.min(5, Math.round((targetCenter - sourceMedian) / 12)));
}

function nearestPitchClassStates(
  sourcePitch: number,
  target: InstrumentTarget,
  tonal: TonalContext,
  lockExactPitch = false,
  preferredShift = 0,
  preserveExactGridIdentity = false,
  exactGridDegreeOffset = 0,
): readonly number[] {
  if (lockExactPitch && target.pitchToCode.has(sourcePitch) && (!usesExactGridTuning(target) || preserveExactGridIdentity)) return [sourcePitch];

  // Vintage Lyre is not one seven-note scale repeated across octaves. Its high
  // row has Db/Ab while the rows below have D/A. Pitch-class-first mapping can
  // therefore turn D5 into D4 just to keep the letter name, which produces a
  // huge register jump and sounds out of tune. For asymmetric grids, map to the
  // nearest actual sounding button in the intended register.
  if (usesExactGridTuning(target)) {
    return [exactGridDegreePitch(sourcePitch, target, tonal, preferredShift, exactGridDegreeOffset)];
  }

  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of target.playablePitches) {
    bestDistance = Math.min(bestDistance, pitchClassDistance(sourcePitch, candidate));
  }
  // v20 tuning invariant for regular repeating layouts: if the transposed pitch
  // class exists on the target, move by octaves before changing scale degree.
  return target.playablePitches.filter((candidate) => pitchClassDistance(sourcePitch, candidate) === bestDistance);
}

function nodeCost(
  sourcePitch: number,
  candidate: number,
  preferredShift: number,
  tonal: TonalContext,
  target: InstrumentTarget,
): number {
  if (sourcePitch === candidate) return 0;
  const pcDistance = pitchClassDistance(sourcePitch, candidate);
  const preferredPitch = sourcePitch + preferredShift * 12;
  const registerDistance = Math.abs(candidate - preferredPitch);
  const scalePenalty = tonal.scalePitchClasses.has(pitchClass(candidate)) ? 0 : 1.8;
  if (usesExactGridTuning(target)) {
    // Exact-grid instruments prefer a nearby real button over an octave jump to
    // a matching pitch class. One semitone in-register is less damaging than a
    // twelve-semitone relocation across Vintage Lyre's asymmetric rows.
    return registerDistance * 5.4 + pcDistance * 1.8 + scalePenalty * 0.35;
  }
  const registerPenalty = registerDistance * 0.085;
  const exactOctaveBonus = pcDistance === 0 ? -2.4 : 0;
  return pcDistance * 8.5 + registerPenalty + scalePenalty + exactOctaveBonus;
}

function transitionCost(
  previousSource: number,
  source: number,
  previousMapped: number,
  mapped: number,
): number {
  const sourceInterval = source - previousSource;
  const mappedInterval = mapped - previousMapped;
  const sourceDirection = Math.sign(sourceInterval);
  const mappedDirection = Math.sign(mappedInterval);
  const meaningfulMove = Math.abs(sourceInterval) >= 2;
  const directionPenalty = meaningfulMove && mappedDirection !== 0 && sourceDirection !== mappedDirection ? 6.5 : 0;
  const collapsedPenalty = meaningfulMove && mappedInterval === 0 ? 3.4 : 0;
  const intervalShapePenalty = Math.abs(Math.abs(mappedInterval) - Math.min(12, Math.abs(sourceInterval))) * 0.24;
  const leapPenalty = Math.max(0, Math.abs(mappedInterval) - 9) * 0.32;
  const octaveDriftPenalty = Math.abs((mapped - source) - (previousMapped - previousSource)) * 0.045;
  return directionPenalty + collapsedPenalty + intervalShapePenalty + leapPenalty + octaveDriftPenalty;
}

function mapPhrase(
  phrase: MelodyPhrase,
  target: InstrumentTarget,
  tonal: TonalContext,
  transpose: number,
): Map<Note, PhraseMappedNote> {
  const notes = phrase.notes;
  const sourcePitches = notes.map((item) => item.note.pitch + transpose);
  const preferredShift = preferredOctaveShift(sourcePitches, target);
  const exactGridIdentityRatio = usesExactGridTuning(target)
    ? sourcePitches.filter((pitch) => target.pitchToCode.has(pitch)).length / Math.max(1, sourcePitches.length)
    : 1;
  const preserveExactGridIdentity = exactGridIdentityRatio >= 0.8;
  const exactGridDegreeOffset = preserveExactGridIdentity
    ? 0
    : exactGridPhraseDegreeOffset(sourcePitches, target, tonal, preferredShift);
  const statesByNote = sourcePitches.map((sourcePitch) => nearestPitchClassStates(
    sourcePitch,
    target,
    tonal,
    true,
    preferredShift,
    preserveExactGridIdentity,
    exactGridDegreeOffset,
  ));
  const costs: number[][] = [];
  const back: number[][] = [];

  for (let noteIndex = 0; noteIndex < notes.length; noteIndex += 1) {
    const sourcePitch = sourcePitches[noteIndex];
    const states = statesByNote[noteIndex];
    costs[noteIndex] = Array(states.length).fill(Number.POSITIVE_INFINITY);
    back[noteIndex] = Array(states.length).fill(-1);
    for (let stateIndex = 0; stateIndex < states.length; stateIndex += 1) {
      const candidate = states[stateIndex];
      const local = nodeCost(sourcePitch, candidate, preferredShift, tonal, target) * (0.82 + notes[noteIndex].melody * 0.32);
      if (noteIndex === 0) {
        costs[noteIndex][stateIndex] = local;
        continue;
      }
      const previousStates = statesByNote[noteIndex - 1];
      for (let previousIndex = 0; previousIndex < previousStates.length; previousIndex += 1) {
        const total = costs[noteIndex - 1][previousIndex] + local + transitionCost(
          sourcePitches[noteIndex - 1],
          sourcePitch,
          previousStates[previousIndex],
          candidate,
        );
        if (total < costs[noteIndex][stateIndex]) {
          costs[noteIndex][stateIndex] = total;
          back[noteIndex][stateIndex] = previousIndex;
        }
      }
    }
  }

  let cursor = costs.at(-1)!.reduce((best, value, index, list) => value < list[best] ? index : best, 0);
  const mappedPitches = Array<number>(notes.length);
  for (let noteIndex = notes.length - 1; noteIndex >= 0; noteIndex -= 1) {
    mappedPitches[noteIndex] = statesByNote[noteIndex][cursor];
    cursor = back[noteIndex][cursor];
    if (cursor < 0 && noteIndex > 0) cursor = 0;
  }

  const result = new Map<Note, PhraseMappedNote>();
  for (let index = 0; index < notes.length; index += 1) {
    const sourcePitch = sourcePitches[index];
    const mapped = mappedPitches[index];
    result.set(notes[index].note, {
      pitch: mapped,
      mappingCost: nodeCost(sourcePitch, mapped, preferredShift, tonal, target),
      pitchClassDistance: pitchClassDistance(sourcePitch, mapped),
      octaveRelocated: pitchClassDistance(sourcePitch, mapped) === 0 && mapped !== sourcePitch,
      phraseId: phrase.id,
    });
  }
  return result;
}

function continuityScores(phrases: readonly MelodyPhrase[], mapping: ReadonlyMap<Note, PhraseMappedNote>, transpose: number): { contour: number; continuity: number } {
  let contourTotal = 0;
  let contourKept = 0;
  let continuityTotal = 0;
  let continuityScore = 0;
  for (const phrase of phrases) {
    for (let index = 1; index < phrase.notes.length; index += 1) {
      const previous = phrase.notes[index - 1];
      const current = phrase.notes[index];
      const previousMapped = mapping.get(previous.note)?.pitch;
      const currentMapped = mapping.get(current.note)?.pitch;
      if (previousMapped === undefined || currentMapped === undefined) continue;
      const sourceInterval = (current.note.pitch + transpose) - (previous.note.pitch + transpose);
      const mappedInterval = currentMapped - previousMapped;
      if (Math.abs(sourceInterval) >= 2) {
        contourTotal += 1;
        if (Math.sign(sourceInterval) === Math.sign(mappedInterval)) contourKept += 1;
        else if (mappedInterval === 0) contourKept += 0.25;
      }
      continuityTotal += 1;
      const intervalError = Math.abs(Math.abs(mappedInterval) - Math.min(12, Math.abs(sourceInterval)));
      continuityScore += Math.max(0, 1 - intervalError / 12);
    }
  }
  return {
    contour: contourTotal === 0 ? 100 : (contourKept / contourTotal) * 100,
    continuity: continuityTotal === 0 ? 100 : (continuityScore / continuityTotal) * 100,
  };
}

export function mapMelodyPhrases(
  phrases: readonly MelodyPhrase[],
  target: InstrumentTarget,
  tonal: TonalContext,
  transpose: number,
): PhraseMappingResult {
  const byNote = new Map<Note, PhraseMappedNote>();
  for (const phrase of phrases) {
    const mapped = mapPhrase(phrase, target, tonal, transpose);
    for (const [note, value] of mapped) byNote.set(note, value);
  }
  const quality = continuityScores(phrases, byNote, transpose);
  return { byNote, contourRetentionPercent: quality.contour, phraseContinuityPercent: quality.continuity };
}

export function projectSupportingPitch(
  target: InstrumentTarget,
  sourcePitch: number,
  tonal: TonalContext,
  chordPitchClasses: ReadonlySet<number>,
  preferredCenter: number,
): { pitch: number; mappingCost: number; pitchClassDistance: number; octaveRelocated: boolean } {
  const exactGrid = usesExactGridTuning(target);
  const candidatePitches = exactGrid ? target.playablePitches : nearestPitchClassStates(sourcePitch, target, tonal);
  let bestPitch = candidatePitches[0] ?? target.playablePitches[0];
  let bestCost = Number.POSITIVE_INFINITY;
  const foldedSource = sourcePitch + Math.round((preferredCenter - sourcePitch) / 12) * 12;
  for (const candidate of candidatePitches) {
    const pcDistance = pitchClassDistance(sourcePitch, candidate);
    const candidatePc = pitchClass(candidate);
    const sameChordPc = chordPitchClasses.has(candidatePc);
    const scalePenalty = tonal.scalePitchClasses.has(candidatePc) ? 0 : 1.2;
    const chordPenalty = sameChordPc ? -0.75 : 0.35;
    const registerPenalty = Math.abs(candidate - preferredCenter) * (exactGrid ? 0.34 : 0.045);
    const sourceRegisterPenalty = exactGrid ? Math.abs(candidate - foldedSource) * 0.55 : 0;
    const exactOctaveBonus = !exactGrid && pcDistance === 0 ? -1.15 : 0;
    const cost = pcDistance * (exactGrid ? 2.35 : 1.85) + scalePenalty + chordPenalty + registerPenalty + sourceRegisterPenalty + exactOctaveBonus;
    if (cost < bestCost || (cost === bestCost && candidate < bestPitch)) {
      bestPitch = candidate;
      bestCost = cost;
    }
  }
  return {
    pitch: bestPitch,
    mappingCost: bestCost,
    pitchClassDistance: pitchClassDistance(sourcePitch, bestPitch),
    octaveRelocated: pitchClassDistance(sourcePitch, bestPitch) === 0 && bestPitch !== sourcePitch,
  };
}
