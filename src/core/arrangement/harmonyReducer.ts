import type { Note } from '@/core/model/score';
import { pitchClass, pitchClassDistance } from './melodyAnalysis';
import { isCompactLayout, type InstrumentTarget } from './instrumentTarget';

export type HarmonyMode = 'melody' | 'balanced' | 'rich';

export interface ClusterMappedNote {
  note: Note & { pitch: number };
  mappedPitch: number;
  sourcePitch: number;
  distance: number;
  pitchClassDistance: number;
  melody: number;
  harmony: number;
  isMelodyAnchor: boolean;
}

export interface HarmonySelectionOptions {
  mode: HarmonyMode;
  melodyBias: number;
  harmonyBias: number;
  polyphonyDelta: number;
}

function basePolyphony(target: InstrumentTarget, mode: HarmonyMode): number {
  const compact = isCompactLayout(target);
  if (target.layoutKind === 'vocal14') return 1;
  if (mode === 'melody') return 1;
  if (mode === 'balanced') return compact ? 2 : 3;
  return compact ? 3 : 5;
}

function thresholds(target: InstrumentTarget, mode: HarmonyMode): { melody: number; harmony: number } {
  const compact = isCompactLayout(target);
  if (mode === 'melody') return { melody: compact ? 0.30 : 0.32, harmony: 0.99 };
  if (mode === 'balanced') return { melody: compact ? 0.17 : 0.18, harmony: compact ? 0.30 : 0.18 };
  return { melody: compact ? 0.12 : 0.10, harmony: compact ? 0.18 : 0.08 };
}

function consonanceScore(melodyPitch: number | undefined, candidate: number): number {
  if (melodyPitch === undefined) return 0;
  const interval = pitchClassDistance(melodyPitch, candidate);
  if (interval === 0) return -0.7;
  if (interval === 3 || interval === 4) return 0.9;
  if (interval === 5 || interval === 7) return 1.0;
  if (interval === 1 || interval === 2 || interval === 6) return -0.45;
  return 0.25;
}

/**
 * Reduce a full-mix onset to the voices the selected Genshin instrument can
 * actually express. Melody is always protected; remaining slots favour useful
 * chord tones instead of simply taking the next-highest salience score.
 */
export function chooseArrangementCluster<T extends ClusterMappedNote>(
  group: readonly T[],
  target: InstrumentTarget,
  options: HarmonySelectionOptions,
): T[] {
  if (group.length === 0) return [];
  const compact = isCompactLayout(target);
  const threshold = thresholds(target, options.mode);
  const baseMaxPolyphony = basePolyphony(target, options.mode);
  const maxPolyphony = Math.max(1, Math.min(baseMaxPolyphony, baseMaxPolyphony + options.polyphonyDelta));
  const minMelody = Math.max(0, Math.min(1, threshold.melody + options.melodyBias));
  const minHarmony = Math.max(0, Math.min(1, threshold.harmony + options.harmonyBias));
  const melodyAnchor = [...group]
    .filter((note) => note.isMelodyAnchor)
    .sort((a, b) => b.melody - a.melody || b.note.pitch - a.note.pitch)[0];

  const selected: T[] = [];
  const mapped = new Set<number>();
  const pitchClasses = new Set<number>();
  if (melodyAnchor) {
    selected.push(melodyAnchor);
    mapped.add(melodyAnchor.mappedPitch);
    pitchClasses.add(pitchClass(melodyAnchor.mappedPitch));
  }

  if (selected.length >= maxPolyphony) return selected;

  const ranked = [...group]
    .filter((note) => note !== melodyAnchor)
    .sort((a, b) => {
      const melodyPitch = melodyAnchor?.mappedPitch;
      const aNovelPc = pitchClasses.has(pitchClass(a.mappedPitch)) ? -0.6 : 0.35;
      const bNovelPc = pitchClasses.has(pitchClass(b.mappedPitch)) ? -0.6 : 0.35;
      const compactPenaltyA = compact && melodyPitch !== undefined && Math.abs(a.mappedPitch - melodyPitch) <= 2 ? 0.75 : 0;
      const compactPenaltyB = compact && melodyPitch !== undefined && Math.abs(b.mappedPitch - melodyPitch) <= 2 ? 0.75 : 0;
      const aScore = a.melody * 1.45 + a.harmony * (options.mode === 'rich' ? 1.25 : 0.82)
        + consonanceScore(melodyPitch, a.mappedPitch) + aNovelPc - a.pitchClassDistance * 0.48 - compactPenaltyA;
      const bScore = b.melody * 1.45 + b.harmony * (options.mode === 'rich' ? 1.25 : 0.82)
        + consonanceScore(melodyPitch, b.mappedPitch) + bNovelPc - b.pitchClassDistance * 0.48 - compactPenaltyB;
      return bScore - aScore || a.mappedPitch - b.mappedPitch;
    });

  for (const note of ranked) {
    const important = note.melody >= minMelody || note.harmony >= minHarmony;
    if (!important && selected.length > 0) continue;
    if (mapped.has(note.mappedPitch)) continue;
    const notePc = pitchClass(note.mappedPitch);
    if (compact && pitchClasses.has(notePc) && selected.length > 0) continue;
    selected.push(note);
    mapped.add(note.mappedPitch);
    pitchClasses.add(notePc);
    if (selected.length >= maxPolyphony) break;
  }

  if (selected.length === 0) {
    selected.push([...group].sort((a, b) => b.melody - a.melody || b.harmony - a.harmony)[0]);
  }
  return selected;
}
