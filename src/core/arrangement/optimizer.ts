import { adapt, hitRate } from '@/core/adapter/adapt';
import type { InstrumentProfile } from '@/core/model/instrument';
import type { Note, Score } from '@/core/model/score';
import type { AdaptOptions } from '@/core/model/timeline';
import { chooseArrangementCluster } from './harmonyReducer';
import { buildInstrumentTarget, isCompactLayout, type InstrumentTarget } from './instrumentTarget';
import {
  analyzeImportance,
  collectPitchedNotes,
  estimateTonalContext,
  extractMelodyPhrases,
  pitchClass,
  type TonalContext,
  type WeightedNote,
} from './melodyAnalysis';
import { mapMelodyPhrases, projectSupportingPitch, type PhraseMappingResult } from './phraseMapper';
import { buildTrackRolePlan, type TrackRolePlan } from './roleAnalysis';
import { reduceSupportingTexture } from './textureReducer';
import {
  buildTonalLock,
  tonalDistancePenalty,
  transposeTonalContext,
  type TonalLock,
  type TonalTransposeOption,
} from './tonalAlignment';

export type ArrangementMode = 'melody' | 'balanced' | 'rich';

export interface ArrangementMetrics {
  rawNotes: number;
  outputNotes: number;
  playablePercent: number;
  melodyRetentionPercent: number;
  harmonyRetentionPercent: number;
  rhythmRetentionPercent: number;
  contourRetentionPercent: number;
  phraseContinuityPercent: number;
  harmonicConsistencyPercent: number;
  exactMelodyPitchClassPercent: number;
  melodyPitchAccuracyPercent: number;
  melodyMeanPitchErrorSemitones: number;
  melodyMaxPitchErrorSemitones: number;
  tonalAlignmentPercent: number;
  supportOnsetReductionPercent: number;
  preferredTranspose: number;
  droppedMelodyNotes: number;
  droppedHarmonyNotes: number;
  pitchSubstitutions: number;
  octaveRelocations: number;
  repeatConflicts: number;
  transpose: number;
  overallScore: number;
}

export interface ArrangementCandidate {
  mode: ArrangementMode;
  score: Score;
  metrics: ArrangementMetrics;
}

export interface OptimizationResult {
  instrumentId: string;
  rawScore: Score;
  /** Dominant lead across sections, retained for compact UI/backward compatibility. */
  leadTrack?: { id: string; name: string; confidence: number };
  rolePlan: {
    sectionCount: number;
    leadSequence: readonly string[];
    confidence: number;
  };
  /** Tone lock is algorithmically tested but still requires listening validation. */
  toneLockValidation: 'experimental';
  candidates: Record<ArrangementMode, ArrangementCandidate>;
  recommended: ArrangementMode;
  evaluatedCandidates: number;
}

interface MappedNote extends WeightedNote {
  sourcePitch: number;
  mappedPitch: number;
  distance: number;
  pitchClassDistance: number;
  mappingCost: number;
  octaveRelocated: boolean;
  isMelodyAnchor: boolean;
  phraseId?: number;
}

const CHORD_WINDOW_MS = 35;

interface SearchVariant {
  melodyBias: number;
  harmonyBias: number;
  polyphonyDelta: number;
  chordWindowMs: number;
}

const SEARCH_VARIANTS: readonly SearchVariant[] = [
  { melodyBias: 0, harmonyBias: 0, polyphonyDelta: 0, chordWindowMs: 35 },
  { melodyBias: 0.08, harmonyBias: 0.06, polyphonyDelta: -1, chordWindowMs: 28 },
  { melodyBias: -0.06, harmonyBias: -0.08, polyphonyDelta: 1, chordWindowMs: 42 },
  { melodyBias: 0.04, harmonyBias: -0.04, polyphonyDelta: 0, chordWindowMs: 50 },
];

const MODE_WEIGHTS: Record<ArrangementMode, {
  melody: number;
  contour: number;
  continuity: number;
  harmony: number;
  rhythm: number;
  playability: number;
  fidelity: number;
}> = {
  // v20: tuning accuracy is the dominant ranking signal. Playability is still
  // required, but mapped candidates are already projected onto the target, so
  // a near-100% hit rate must not outweigh wrong melody notes.
  melody: { melody: 0.18, contour: 0.11, continuity: 0.08, harmony: 0.03, rhythm: 0.09, playability: 0.03, fidelity: 0.48 },
  balanced: { melody: 0.15, contour: 0.09, continuity: 0.07, harmony: 0.15, rhythm: 0.09, playability: 0.03, fidelity: 0.42 },
  rich: { melody: 0.13, contour: 0.07, continuity: 0.06, harmony: 0.21, rhythm: 0.08, playability: 0.03, fidelity: 0.42 },
};

function onsetGroups<T extends { note: Note }>(notes: readonly T[], windowMs = CHORD_WINDOW_MS): T[][] {
  const groups: T[][] = [];
  for (const note of notes) {
    const current = groups.at(-1);
    if (!current || note.note.startMs - current[0].note.startMs > windowMs) groups.push([note]);
    else current.push(note);
  }
  return groups;
}

function chordPitchClassesByNote(notes: readonly WeightedNote[], transpose: number): ReadonlyMap<Note, ReadonlySet<number>> {
  const byNote = new Map<Note, ReadonlySet<number>>();
  for (const group of onsetGroups(notes)) {
    const pcs = new Set(group.map((item) => pitchClass(item.note.pitch + transpose)));
    for (const item of group) byNote.set(item.note, pcs);
  }
  return byNote;
}

function mapNotes(
  notes: readonly WeightedNote[],
  target: InstrumentTarget,
  transpose: number,
  tonal: TonalContext,
  phraseMapping: PhraseMappingResult,
): MappedNote[] {
  const chordPcs = chordPitchClassesByNote(notes, transpose);
  const targetCenter = (target.minPitch + target.maxPitch) / 2;
  return notes.map((weighted) => {
    const sourcePitch = weighted.note.pitch + transpose;
    const melodyMap = phraseMapping.byNote.get(weighted.note);
    if (melodyMap) {
      return {
        ...weighted,
        sourcePitch,
        mappedPitch: melodyMap.pitch,
        distance: Math.abs(melodyMap.pitch - sourcePitch),
        pitchClassDistance: melodyMap.pitchClassDistance,
        mappingCost: melodyMap.mappingCost,
        octaveRelocated: melodyMap.octaveRelocated,
        isMelodyAnchor: true,
        phraseId: melodyMap.phraseId,
      };
    }

    const sourceRelative = sourcePitch - targetCenter;
    const octaveNormalized = sourcePitch - Math.round(sourceRelative / 12) * 12;
    const compact = isCompactLayout(target);
    const harmonyRegisterOffset = compact ? -3.5 * weighted.harmony : -5 * weighted.harmony;
    const preferredCenter = Math.max(target.minPitch, Math.min(target.maxPitch, octaveNormalized + harmonyRegisterOffset));
    const projected = projectSupportingPitch(
      target,
      sourcePitch,
      tonal,
      chordPcs.get(weighted.note) ?? new Set<number>(),
      preferredCenter,
    );
    return {
      ...weighted,
      sourcePitch,
      mappedPitch: projected.pitch,
      distance: Math.abs(projected.pitch - sourcePitch),
      pitchClassDistance: projected.pitchClassDistance,
      mappingCost: projected.mappingCost,
      octaveRelocated: projected.octaveRelocated,
      isMelodyAnchor: false,
    };
  });
}

function clusterByOnset(notes: readonly MappedNote[], windowMs: number): MappedNote[][] {
  return onsetGroups(notes, windowMs);
}

const VOCAL_MIN_ONSET_MS = 80;
const VOCAL_REPEAT_ONSET_MS = 150;

/**
 * Vodyanitsa is a singer, not a polyphonic keyboard. Keep one lead line and
 * remove repeated syllable-like retriggers / tiny ornaments that sound robotic
 * when every MIDI subdivision is replayed by the voice. Pitch changes are kept
 * more aggressively than same-pitch repeats so the melody contour survives.
 */
function applyVocalLinePolicy(notes: readonly MappedNote[], target: InstrumentTarget): MappedNote[] {
  if (target.layoutKind !== 'vocal14') return [...notes];
  const sorted = [...notes].sort((a, b) => a.note.startMs - b.note.startMs || b.melody - a.melody);
  const anchors = sorted.filter((note) => note.isMelodyAnchor);
  const source = anchors.length > 0 ? anchors : sorted;
  const kept: MappedNote[] = [];

  for (const note of source) {
    const previous = kept.at(-1);
    if (!previous) {
      kept.push(note);
      continue;
    }
    const gapMs = note.note.startMs - previous.note.startMs;
    const pitchDelta = Math.abs(note.mappedPitch - previous.mappedPitch);

    // Same-pitch repeats are kept here so buildScore can merge them into one
    // longer held vowel without losing the end time of the phrase.
    if (note.mappedPitch === previous.mappedPitch && gapMs < VOCAL_REPEAT_ONSET_MS) {
      kept.push(note);
      continue;
    }

    // Very dense stepwise ornamentation is thinned, but large contour changes
    // and clearly stronger lead notes survive.
    if (gapMs < VOCAL_MIN_ONSET_MS && pitchDelta <= 2 && note.melody <= previous.melody + 0.08) continue;
    if (gapMs < 55 && pitchDelta <= 4 && note.melody <= previous.melody + 0.18) continue;

    kept.push(note);
  }
  return kept;
}

/** Count very short same-key repeats without deleting them from the musical arrangement. */
function enforceRepeatSafety(notes: readonly MappedNote[], profile: InstrumentProfile): { notes: MappedNote[]; conflicts: number } {
  const sorted = [...notes].sort((a, b) => a.note.startMs - b.note.startMs || b.melody - a.melody);
  const lastStartByPitch = new Map<number, number>();
  let conflicts = 0;
  for (const note of sorted) {
    const previousStart = lastStartByPitch.get(note.mappedPitch);
    if (previousStart !== undefined && note.note.startMs - previousStart < profile.timing.minRepeatGapMs) {
      conflicts += 1;
    }
    lastStartByPitch.set(note.mappedPitch, note.note.startMs);
  }
  // Physical repeat safety is applied later by player-core, which can move the later
  // key press to the nearest safe time. Removing a note here makes it impossible for
  // every playback backend to recover the intended musical event.
  return { notes: sorted, conflicts };
}

function buildScore(raw: Score, notes: readonly MappedNote[], mode: ArrangementMode, target: InstrumentTarget): Score {
  const toNotes = (items: readonly MappedNote[]) => {
    const sorted = items
      .map((item) => ({
        startMs: item.note.startMs,
        durationMs: item.note.durationMs,
        pitch: item.mappedPitch,
        velocity: item.note.velocity,
      }))
      .sort((a, b) => a.startMs - b.startMs || (b.pitch ?? 0) - (a.pitch ?? 0));
    if (target.layoutKind !== 'vocal14') return sorted;

    // Consecutive copies of the same sung pitch become one held vowel. This
    // lowers trigger frequency without changing pitch or deleting the phrase's
    // tail, which sounds much more like Vodyanitsa than MIDI-style retriggers.
    const merged: typeof sorted = [];
    for (const note of sorted) {
      const previous = merged.at(-1);
      if (previous && previous.pitch === note.pitch && note.startMs - previous.startMs < VOCAL_REPEAT_ONSET_MS) {
        const endMs = Math.max(previous.startMs + previous.durationMs, note.startMs + note.durationMs);
        previous.durationMs = endMs - previous.startMs;
        previous.velocity = Math.max(previous.velocity, note.velocity);
      } else {
        merged.push({ ...note });
      }
    }
    return merged;
  };

  const tracks = target.layoutKind === 'chordHybrid21'
    ? [
        { id: `optimized-melody-${mode}`, name: `${mode} melody`, isDrum: false as const, notes: toNotes(notes.filter((item) => item.isMelodyAnchor)) },
        { id: `optimized-support-${mode}`, name: `${mode} chord support`, isDrum: false as const, notes: toNotes(notes.filter((item) => !item.isMelodyAnchor)) },
      ].filter((track) => track.notes.length > 0)
    : [{ id: `optimized-${mode}`, name: `${mode} arrangement`, isDrum: false as const, notes: toNotes(notes) }];

  return {
    meta: { ...raw.meta, title: `${raw.meta.title} — ${mode[0].toUpperCase()}${mode.slice(1)}` },
    tracks,
  };
}

function retention(selected: readonly MappedNote[], all: readonly WeightedNote[], key: 'harmony'): number {
  const total = all.reduce((sum, note) => sum + note[key], 0);
  if (total <= 0) return 100;
  const selectedRefs = new Set(selected.map((note) => note.note));
  const kept = all.reduce((sum, note) => sum + (selectedRefs.has(note.note) ? note[key] : 0), 0);
  return Math.max(0, Math.min(100, (kept / total) * 100));
}

function melodyRetention(selected: readonly MappedNote[], mapped: readonly MappedNote[]): number {
  const selectedRefs = new Set(selected.map((note) => note.note));
  const weight = (note: MappedNote) => note.isMelodyAnchor ? 1.15 + note.melody * 0.85 : note.melody * 0.12;
  const total = mapped.reduce((sum, note) => sum + weight(note), 0);
  if (total <= 0) return 100;
  const kept = mapped.reduce((sum, note) => sum + (selectedRefs.has(note.note) ? weight(note) : 0), 0);
  return Math.max(0, Math.min(100, (kept / total) * 100));
}

function selectedMelodyQuality(selected: readonly MappedNote[]): { contour: number; continuity: number; rhythm: number } {
  const melody = selected.filter((note) => note.isMelodyAnchor).sort((a, b) => a.note.startMs - b.note.startMs);
  if (melody.length <= 1) return { contour: melody.length === 1 ? 100 : 0, continuity: melody.length === 1 ? 100 : 0, rhythm: melody.length === 1 ? 100 : 0 };
  let contourTotal = 0;
  let contourScore = 0;
  let continuityTotal = 0;
  let continuityScore = 0;
  for (let index = 1; index < melody.length; index += 1) {
    const previous = melody[index - 1];
    const current = melody[index];
    if (previous.phraseId !== current.phraseId) continue;
    const sourceInterval = current.sourcePitch - previous.sourcePitch;
    const mappedInterval = current.mappedPitch - previous.mappedPitch;
    if (Math.abs(sourceInterval) >= 2) {
      contourTotal += 1;
      if (Math.sign(sourceInterval) === Math.sign(mappedInterval)) contourScore += 1;
      else if (mappedInterval === 0) contourScore += 0.2;
    }
    continuityTotal += 1;
    const error = Math.abs(Math.abs(mappedInterval) - Math.min(12, Math.abs(sourceInterval)));
    continuityScore += Math.max(0, 1 - error / 12);
  }
  const starts = new Set(melody.map((note) => Math.round(note.note.startMs / CHORD_WINDOW_MS)));
  const rhythm = Math.min(100, (starts.size / melody.length) * 100);
  return {
    contour: contourTotal === 0 ? 100 : (contourScore / contourTotal) * 100,
    continuity: continuityTotal === 0 ? 100 : (continuityScore / continuityTotal) * 100,
    rhythm,
  };
}

interface MelodyPitchAccuracy {
  exactPercent: number;
  accuracyPercent: number;
  meanErrorSemitones: number;
  maxErrorSemitones: number;
}

function melodyPitchAccuracy(selected: readonly MappedNote[], mapped: readonly MappedNote[]): MelodyPitchAccuracy {
  const anchors = mapped.filter((note) => note.isMelodyAnchor);
  if (anchors.length === 0) {
    return { exactPercent: 100, accuracyPercent: 100, meanErrorSemitones: 0, maxErrorSemitones: 0 };
  }
  const selectedByRef = new Map(selected.filter((note) => note.isMelodyAnchor).map((note) => [note.note, note]));
  let exact = 0;
  let accuracy = 0;
  let errorSum = 0;
  let maxError = 0;
  for (const source of anchors) {
    const kept = selectedByRef.get(source.note);
    // A dropped melody anchor is a severe fidelity error, not an opportunity to
    // make the mean/max pitch-error diagnostics look cleaner by excluding it.
    const error = kept ? kept.pitchClassDistance : 6;
    errorSum += error;
    maxError = Math.max(maxError, error);
    if (!kept) continue;
    if (error === 0) exact += 1;
    // 0 semitone = perfect, 1 = tolerable chromatic projection, 2 = poor,
    // >=3 is treated as a tuning failure. Dropped anchors score zero.
    accuracy += Math.max(0, 1 - error / 3);
  }
  return {
    exactPercent: (exact / anchors.length) * 100,
    accuracyPercent: (accuracy / anchors.length) * 100,
    meanErrorSemitones: errorSum / anchors.length,
    maxErrorSemitones: maxError,
  };
}

function sourceHarmonyFidelity(selected: readonly MappedNote[], mapped: readonly MappedNote[]): number {
  const selectedByRef = new Map(selected.map((note) => [note.note, note]));
  let totalWeight = 0;
  let keptScore = 0;
  for (const source of mapped) {
    if (source.isMelodyAnchor) continue;
    const weight = Math.max(0.05, source.harmony);
    totalWeight += weight;
    const kept = selectedByRef.get(source.note);
    if (!kept) continue;
    const pitchFaith = Math.max(0, 1 - kept.pitchClassDistance / 3);
    keptScore += weight * pitchFaith;
  }
  return totalWeight <= 0 ? 100 : (keptScore / totalWeight) * 100;
}

function onsetRetention(selected: readonly MappedNote[], mapped: readonly MappedNote[], windowMs: number): number {
  const selectedRefs = new Set(selected.map((note) => note.note));
  const groups = onsetGroups([...mapped].sort((a, b) => a.note.startMs - b.note.startMs), windowMs);
  if (groups.length === 0) return 100;
  let totalWeight = 0;
  let keptWeight = 0;
  for (const group of groups) {
    const hasMelody = group.some((note) => note.isMelodyAnchor);
    const weight = hasMelody ? 1.8 : 1;
    totalWeight += weight;
    if (group.some((note) => selectedRefs.has(note.note))) keptWeight += weight;
  }
  return totalWeight <= 0 ? 100 : (keptWeight / totalWeight) * 100;
}

function evaluateCandidate(
  raw: Score,
  profile: InstrumentProfile,
  target: InstrumentTarget,
  weighted: readonly WeightedNote[],
  mapped: readonly MappedNote[],
  phraseMapping: PhraseMappingResult,
  transpose: number,
  tonalLock: TonalLock,
  tonalOption: TonalTransposeOption,
  mode: ArrangementMode,
  variant: SearchVariant,
  rolePlan: TrackRolePlan,
): ArrangementCandidate {
  const texture = reduceSupportingTexture(mapped, rolePlan, target, mode, variant.chordWindowMs);
  const picked = clusterByOnset(texture.notes, variant.chordWindowMs).flatMap((group) => chooseArrangementCluster(group, target, {
    mode,
    melodyBias: variant.melodyBias,
    harmonyBias: variant.harmonyBias,
    polyphonyDelta: variant.polyphonyDelta,
  }));
  const voiced = applyVocalLinePolicy(picked, target);
  const repeatSafe = enforceRepeatSafety(voiced, profile);
  const score = buildScore(raw, repeatSafe.notes, mode, target);
  const compact = isCompactLayout(target);
  const basePolyphony = mode === 'melody' ? 1 : mode === 'balanced' ? (compact ? 2 : 3) : (compact ? 3 : 5);
  const adaptOptions: AdaptOptions = {
    tracks: score.tracks.map((track) => track.id),
    transpose: 0,
    octaveShift: 0,
    blackKeyPolicy: 'skip',
    outOfRangePolicy: 'drop',
    maxPolyphony: Math.max(1, Math.min(basePolyphony, basePolyphony + variant.polyphonyDelta)),
    chordWindowMs: variant.chordWindowMs,
    useChordKeys: target.chordKeys.length > 0,
  };
  const adapted = adapt(score, profile, adaptOptions);
  const playablePercent = hitRate(adapted.report) * 100;
  const melodyRetentionPercent = melodyRetention(repeatSafe.notes, mapped);
  const harmonyRetentionPercent = retention(repeatSafe.notes, weighted, 'harmony');
  const selectedQuality = selectedMelodyQuality(repeatSafe.notes);
  const contourRetentionPercent = Math.min(100, selectedQuality.contour * 0.72 + phraseMapping.contourRetentionPercent * 0.28);
  const phraseContinuityPercent = Math.min(100, selectedQuality.continuity * 0.74 + phraseMapping.phraseContinuityPercent * 0.26);
  const melodyAnchorCount = mapped.filter((note) => note.isMelodyAnchor).length;
  const keptMelodyAnchorCount = repeatSafe.notes.filter((note) => note.isMelodyAnchor).length;
  const melodyOnsetRetention = melodyAnchorCount === 0 ? 100 : (keptMelodyAnchorCount / melodyAnchorCount) * 100;
  const overallOnsetRetention = onsetRetention(repeatSafe.notes, mapped, variant.chordWindowMs);
  const rhythmRetentionPercent = Math.max(0, Math.min(100,
    melodyOnsetRetention * 0.52 + selectedQuality.rhythm * 0.13 + overallOnsetRetention * 0.35 - repeatSafe.conflicts * 0.20,
  ));
  const pitchAccuracy = melodyPitchAccuracy(repeatSafe.notes, mapped);
  // Source-relative harmony fidelity replaces the old mostly-in-scale score.
  // A Genshin lyre output is already diatonic, so merely being in C major was
  // not evidence that the source chord/scale degrees were preserved.
  const harmonicConsistencyPercent = sourceHarmonyFidelity(repeatSafe.notes, mapped);
  const pitchFidelity = pitchAccuracy.accuracyPercent * 0.82 + harmonicConsistencyPercent * 0.18;
  const weights = MODE_WEIGHTS[mode];
  const compactDensityPenalty = compact && mode !== 'melody' && repeatSafe.notes.length > weighted.length * 0.72 ? 2.0 : 0;
  const toneLockPenalty = tonalDistancePenalty(tonalLock, tonalOption);
  const overallScore =
    melodyRetentionPercent * weights.melody +
    contourRetentionPercent * weights.contour +
    phraseContinuityPercent * weights.continuity +
    harmonicConsistencyPercent * weights.harmony +
    rhythmRetentionPercent * weights.rhythm +
    playablePercent * weights.playability +
    pitchFidelity * weights.fidelity -
    toneLockPenalty - compactDensityPenalty;

  const selectedRefs = new Set(repeatSafe.notes.map((note) => note.note));
  const droppedMelodyNotes = weighted.filter((note) => note.melody >= 0.55 && !selectedRefs.has(note.note)).length;
  const droppedHarmonyNotes = weighted.filter((note) => note.harmony >= 0.55 && !selectedRefs.has(note.note)).length;

  return {
    mode,
    score,
    metrics: {
      rawNotes: weighted.length,
      outputNotes: repeatSafe.notes.length,
      playablePercent,
      melodyRetentionPercent,
      harmonyRetentionPercent,
      rhythmRetentionPercent,
      contourRetentionPercent,
      phraseContinuityPercent,
      harmonicConsistencyPercent,
      exactMelodyPitchClassPercent: pitchAccuracy.exactPercent,
      melodyPitchAccuracyPercent: pitchAccuracy.accuracyPercent,
      melodyMeanPitchErrorSemitones: pitchAccuracy.meanErrorSemitones,
      melodyMaxPitchErrorSemitones: pitchAccuracy.maxErrorSemitones,
      tonalAlignmentPercent: tonalOption.alignmentPercent,
      supportOnsetReductionPercent: texture.reductionPercent,
      preferredTranspose: tonalLock.preferredTranspose,
      droppedMelodyNotes,
      droppedHarmonyNotes,
      pitchSubstitutions: repeatSafe.notes.filter((note) => note.pitchClassDistance > 0).length,
      octaveRelocations: repeatSafe.notes.filter((note) => note.octaveRelocated).length,
      repeatConflicts: repeatSafe.conflicts + adapted.report.dropped.tooDense,
      transpose,
      overallScore: Math.max(0, Math.min(100, overallScore)),
    },
  };
}

export function optimizeForInstrument(rawScore: Score, profile: InstrumentProfile): OptimizationResult {
  if (profile.kind !== 'pitched') throw new Error('Audio-to-MIDI currently targets pitched Genshin instruments only');
  const notes = collectPitchedNotes(rawScore);
  if (notes.length === 0) throw new Error('The transcription did not contain pitched notes');
  const rolePlan = buildTrackRolePlan(rawScore, notes);
  const weighted = analyzeImportance(notes, rolePlan);
  const phrases = extractMelodyPhrases(weighted, rolePlan);
  const target = buildInstrumentTarget(profile);
  const sourceTonal = estimateTonalContext(weighted, 0);
  const tonalLock = buildTonalLock(weighted, sourceTonal, target, rolePlan);
  const modes: ArrangementMode[] = ['melody', 'balanced', 'rich'];
  const best = new Map<ArrangementMode, ArrangementCandidate>();
  let evaluatedCandidates = 0;

  for (const tonalOption of tonalLock.options) {
    const transpose = tonalOption.transpose;
    // Preserve the detected source mode/root relationship. Range planning may
    // move notes by octaves, but it must never silently choose a new key.
    const tonal = transposeTonalContext(sourceTonal, transpose);
    const phraseMapping = mapMelodyPhrases(phrases, target, tonal, transpose);
    const mapped = mapNotes(weighted, target, transpose, tonal, phraseMapping);
    for (const mode of modes) {
      for (const variant of SEARCH_VARIANTS) {
        const candidate = evaluateCandidate(rawScore, profile, target, weighted, mapped, phraseMapping, transpose, tonalLock, tonalOption, mode, variant, rolePlan);
        evaluatedCandidates += 1;
        const current = best.get(mode);
        if (!current || candidate.metrics.overallScore > current.metrics.overallScore) best.set(mode, candidate);
      }
    }
  }

  const candidates = Object.fromEntries(modes.map((mode) => [mode, best.get(mode)!])) as Record<ArrangementMode, ArrangementCandidate>;

  // v22 fidelity gate: "Recommended" may optimize texture only after the melody is
  // effectively tied with the best available candidate. A richer candidate must not
  // win by trading away a lead note or measurable pitch accuracy for extra harmony.
  const bestPitchAccuracy = Math.max(...modes.map((mode) => candidates[mode].metrics.melodyPitchAccuracyPercent));
  const bestExactPitchClass = Math.max(...modes.map((mode) => candidates[mode].metrics.exactMelodyPitchClassPercent));
  const fewestDroppedMelody = Math.min(...modes.map((mode) => candidates[mode].metrics.droppedMelodyNotes));
  const fidelityEligible = modes.filter((mode) => {
    const metrics = candidates[mode].metrics;
    return metrics.melodyPitchAccuracyPercent >= bestPitchAccuracy - 0.5
      && metrics.exactMelodyPitchClassPercent >= bestExactPitchClass - 0.5
      && metrics.droppedMelodyNotes <= fewestDroppedMelody + 1;
  });
  const recommendationPool = fidelityEligible.length > 0 ? fidelityEligible : modes;
  const recommended = target.layoutKind === 'vocal14'
    ? 'melody'
    : recommendationPool.reduce((winner, mode) =>
        candidates[mode].metrics.overallScore > candidates[winner].metrics.overallScore ? mode : winner,
      recommendationPool.includes('balanced') ? 'balanced' : recommendationPool[0]);

  const dominantLeadId = rolePlan.dominantLeadTrackId;
  return {
    instrumentId: profile.id,
    rawScore,
    leadTrack: dominantLeadId ? {
      id: dominantLeadId,
      name: rolePlan.dominantLeadTrackName ?? dominantLeadId,
      confidence: rolePlan.averageConfidence,
    } : undefined,
    rolePlan: {
      sectionCount: rolePlan.sections.length,
      leadSequence: rolePlan.leadSequence,
      confidence: rolePlan.averageConfidence,
    },
    toneLockValidation: 'experimental',
    candidates,
    recommended,
    evaluatedCandidates,
  };
}
