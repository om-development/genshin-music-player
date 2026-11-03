import { usesExactGridTuning, type InstrumentTarget } from './instrumentTarget';
import { pitchClass, type TonalContext, type WeightedNote } from './melodyAnalysis';
import { leadPriorityAt, type TrackRolePlan } from './roleAnalysis';

export interface TonalTransposeOption {
  transpose: number;
  alignmentPercent: number;
  weightedCoveragePercent: number;
  scaleCoveragePercent: number;
}

export interface TonalLock {
  source: TonalContext;
  preferredTranspose: number;
  preferredAlignmentPercent: number;
  options: readonly TonalTransposeOption[];
}

const CANONICAL_TRANSPOSITIONS = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5] as const;

function noteWeight(note: WeightedNote, rolePlan?: TrackRolePlan): number {
  const duration = Math.min(1, note.note.durationMs / 1200);
  const priority = leadPriorityAt(rolePlan, note.trackId, note.note.startMs);
  const roleMultiplier = priority >= 0.9 ? 2.45 : priority >= 0.5 ? 1.55 : priority <= -0.5 ? 0.72 : 1;
  return (0.45 + note.melody * 1.25 + note.harmony * 0.35 + duration * 0.25) * roleMultiplier;
}

function transposedScale(context: TonalContext, transpose: number): Set<number> {
  return new Set([...context.scalePitchClasses].map((pc) => pitchClass(pc + transpose)));
}

function scaleCoverage(context: TonalContext, targetPitchClasses: ReadonlySet<number>, transpose: number): number {
  const shifted = transposedScale(context, transpose);
  if (shifted.size === 0) return 1;
  let hit = 0;
  for (const pc of shifted) if (targetPitchClasses.has(pc)) hit += 1;
  return hit / shifted.size;
}

function foldNearTarget(pitch: number, target: InstrumentTarget): number {
  const center = (target.minPitch + target.maxPitch) / 2;
  return pitch + Math.round((center - pitch) / 12) * 12;
}

function exactGridWeightedCoverage(
  notes: readonly WeightedNote[],
  target: InstrumentTarget,
  transpose: number,
  rolePlan?: TrackRolePlan,
): number {
  let total = 0;
  let hit = 0;
  for (const note of notes) {
    const weight = noteWeight(note, rolePlan);
    total += weight;
    const folded = foldNearTarget(note.note.pitch + transpose, target);
    const distance = Math.min(...target.playablePitches.map((pitch) => Math.abs(pitch - folded)));
    const fidelity = distance === 0 ? 1 : distance === 1 ? 0.84 : distance === 2 ? 0.42 : distance === 3 ? 0.12 : 0;
    hit += weight * fidelity;
  }
  return total <= 0 ? 1 : hit / total;
}

function weightedNoteCoverage(notes: readonly WeightedNote[], targetPitchClasses: ReadonlySet<number>, transpose: number, rolePlan?: TrackRolePlan): number {
  let total = 0;
  let hit = 0;
  for (const note of notes) {
    const weight = noteWeight(note, rolePlan);
    total += weight;
    if (targetPitchClasses.has(pitchClass(note.note.pitch + transpose))) hit += weight;
  }
  return total <= 0 ? 1 : hit / total;
}

function canonicalDistance(transpose: number): number {
  return Math.abs(transpose);
}

/**
 * Rank pitch-class transpositions before any range/register optimization.
 *
 * Genshin lyres/horns are diatonic. If a source song is in D major/B minor,
 * for example, -2 semitones maps its complete diatonic set onto C major/A
 * minor. We lock that tonal relationship first, then let octave placement and
 * phrase mapping solve range problems without changing the song's key again.
 */
export function buildTonalLock(
  notes: readonly WeightedNote[],
  source: TonalContext,
  target: InstrumentTarget,
  rolePlan?: TrackRolePlan,
): TonalLock {
  const targetPitchClasses = new Set(target.playablePitches.map(pitchClass));
  const exactGrid = usesExactGridTuning(target);

  // Exact-grid instruments such as Vintage Lyre have octave-dependent sounding
  // notes. A global key transpose can move an otherwise correct melody away
  // from its intended row before the row-aware mapper even runs. Preserve the
  // source key and let nearest-button/register-aware mapping handle each note.
  if (exactGrid) {
    const weightedCoverage = exactGridWeightedCoverage(notes, target, 0, rolePlan);
    const zero: TonalTransposeOption = {
      transpose: 0,
      alignmentPercent: weightedCoverage * 100,
      weightedCoveragePercent: weightedCoverage * 100,
      scaleCoveragePercent: weightedCoverage * 100,
    };
    return {
      source,
      preferredTranspose: 0,
      preferredAlignmentPercent: zero.alignmentPercent,
      options: [zero],
    };
  }

  const raw = CANONICAL_TRANSPOSITIONS.map((transpose): TonalTransposeOption => {
    const weightedCoverage = weightedNoteCoverage(notes, targetPitchClasses, transpose, rolePlan);
    const scale = scaleCoverage(source, targetPitchClasses, transpose);
    const alignment = weightedCoverage * 0.72 + scale * 0.28;
    return {
      transpose,
      alignmentPercent: alignment * 100,
      weightedCoveragePercent: weightedCoverage * 100,
      scaleCoveragePercent: scale * 100,
    };
  }).sort((a, b) =>
    b.alignmentPercent - a.alignmentPercent
    || b.scaleCoveragePercent - a.scaleCoveragePercent
    || canonicalDistance(a.transpose) - canonicalDistance(b.transpose)
    || a.transpose - b.transpose,
  );

  const preferred = raw[0] ?? {
    transpose: 0,
    alignmentPercent: 100,
    weightedCoveragePercent: 100,
    scaleCoveragePercent: 100,
  };

  // Tone lock: only search transpositions that are musically close to the best
  // scale fit. This prevents range/playability metrics from selecting a remote
  // key that sounds obviously wrong. Keep a few near-equal alternatives for
  // genuinely chromatic or ambiguous material.
  const threshold = Math.max(78, preferred.alignmentPercent - 5.0);
  // v20: when tonal evidence is strong, the transpose really is a lock.
  // Range and candidate-ranking heuristics must not be allowed to move the song
  // to a second-best key just because that key is easier on the instrument.
  const options = preferred.alignmentPercent >= 90
    ? [preferred]
    : raw.filter((item) => item.alignmentPercent >= threshold).slice(0, 3);
  if (!options.some((item) => item.transpose === preferred.transpose)) options.unshift(preferred);

  return {
    source,
    preferredTranspose: preferred.transpose,
    preferredAlignmentPercent: preferred.alignmentPercent,
    options,
  };
}

export function transposeTonalContext(source: TonalContext, transpose: number): TonalContext {
  return {
    root: pitchClass(source.root + transpose),
    mode: source.mode,
    scalePitchClasses: transposedScale(source, transpose),
  };
}

export function tonalDistancePenalty(lock: TonalLock, option: TonalTransposeOption): number {
  const alignmentLoss = Math.max(0, lock.preferredAlignmentPercent - option.alignmentPercent);
  const preferredDistance = Math.abs(option.transpose - lock.preferredTranspose);
  return alignmentLoss * 1.2 + preferredDistance * 0.8;
}
