import type { Note } from '@/core/model/score';
import { isCompactLayout, type InstrumentTarget } from './instrumentTarget';
import { roleForTrackAt, sectionAt, type TrackRolePlan } from './roleAnalysis';

export type TextureMode = 'melody' | 'balanced' | 'rich';

export interface TextureMappedNote {
  note: Note & { pitch: number };
  trackId: string;
  melody: number;
  harmony: number;
  isMelodyAnchor: boolean;
}

export interface TextureReductionResult<T extends TextureMappedNote> {
  notes: T[];
  supportOnsetsBefore: number;
  supportOnsetsAfter: number;
  reductionPercent: number;
}

interface ActiveInterval {
  startMs: number;
  endMs: number;
}

function onsetGroups<T extends TextureMappedNote>(notes: readonly T[], windowMs: number): T[][] {
  const groups: T[][] = [];
  for (const note of [...notes].sort((a, b) => a.note.startMs - b.note.startMs || b.note.pitch - a.note.pitch)) {
    const group = groups.at(-1);
    if (!group || note.note.startMs - group[0].note.startMs > windowMs) groups.push([note]);
    else group.push(note);
  }
  return groups;
}

function mergeLeadIntervals<T extends TextureMappedNote>(anchors: readonly T[]): ActiveInterval[] {
  const sorted = anchors
    .map((note) => ({ startMs: note.note.startMs, endMs: note.note.startMs + Math.max(40, note.note.durationMs) }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: ActiveInterval[] = [];
  for (const interval of sorted) {
    const previous = merged.at(-1);
    if (!previous || interval.startMs > previous.endMs + 24) merged.push({ ...interval });
    else previous.endMs = Math.max(previous.endMs, interval.endMs);
  }
  return merged;
}

function nearestStartDistance(starts: readonly number[], value: number): number {
  if (starts.length === 0) return Number.POSITIVE_INFINITY;
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (starts[mid] < value) low = mid + 1;
    else high = mid;
  }
  let best = Number.POSITIVE_INFINITY;
  if (low < starts.length) best = Math.min(best, Math.abs(starts[low] - value));
  if (low > 0) best = Math.min(best, Math.abs(starts[low - 1] - value));
  return best;
}

function activeAt(intervals: readonly ActiveInterval[], timeMs: number): boolean {
  for (const interval of intervals) {
    if (timeMs < interval.startMs) return false;
    if (timeMs <= interval.endMs) return true;
  }
  return false;
}

function restGapAt(intervals: readonly ActiveInterval[], timeMs: number): number {
  let previousEnd: number | undefined;
  for (const interval of intervals) {
    if (timeMs >= interval.startMs && timeMs <= interval.endMs) return 0;
    if (timeMs < interval.startMs) {
      return previousEnd === undefined ? 0 : Math.max(0, interval.startMs - previousEnd);
    }
    previousEnd = interval.endMs;
  }
  return 0;
}

function timingPolicy(target: InstrumentTarget, mode: TextureMode): { restGapMs: number; accentGapMs: number; alignMs: number } {
  const compact = isCompactLayout(target);
  if (mode === 'melody') return { restGapMs: Number.POSITIVE_INFINITY, accentGapMs: Number.POSITIVE_INFINITY, alignMs: 60 };
  if (mode === 'balanced') {
    return {
      restGapMs: compact ? 820 : 700,
      accentGapMs: compact ? 360 : 300,
      alignMs: 60,
    };
  }
  return {
    restGapMs: compact ? 620 : 500,
    accentGapMs: compact ? 240 : 180,
    alignMs: 65,
  };
}

/**
 * Thin accompaniment before chord selection instead of asking a tiny Genshin
 * keyboard to reproduce every full-mix onset. Lead anchors are immutable.
 * Supporting voices are favoured at lead/chord accents and during genuine
 * breathing spaces; busy accompaniment under an active lead is suppressed.
 */
export function reduceSupportingTexture<T extends TextureMappedNote>(
  mapped: readonly T[],
  rolePlan: TrackRolePlan,
  target: InstrumentTarget,
  mode: TextureMode,
  chordWindowMs: number,
): TextureReductionResult<T> {
  if (mapped.length === 0) return { notes: [], supportOnsetsBefore: 0, supportOnsetsAfter: 0, reductionPercent: 0 };

  const groups = onsetGroups(mapped, Math.max(18, chordWindowMs));
  const anchors = mapped.filter((note) => note.isMelodyAnchor);
  const anchorStarts = anchors.map((note) => note.note.startMs).sort((a, b) => a - b);
  const activeIntervals = mergeLeadIntervals(anchors);
  const policy = timingPolicy(target, mode);
  let supportOnsetsBefore = 0;
  let supportOnsetsAfter = 0;
  const kept: T[] = [];
  const lastRestAccentBySection = new Map<number, number>();

  for (const group of groups) {
    const timeMs = group[0].note.startMs;
    const anchorGroup = group.some((note) => note.isMelodyAnchor);
    if (anchorGroup) {
      kept.push(...group);
      continue;
    }

    supportOnsetsBefore += 1;
    const section = sectionAt(rolePlan, timeMs);
    if (!section?.primaryLeadTrackId) {
      supportOnsetsAfter += 1;
      kept.push(...group);
      continue;
    }

    const counter = group.filter((note) => roleForTrackAt(rolePlan, note.trackId, timeMs) === 'counter' && note.melody >= 0.42);
    if (counter.length > 0) {
      supportOnsetsAfter += 1;
      kept.push(...group);
      continue;
    }

    if (mode === 'melody') continue;

    // Chord attacks that land with the lead are valuable even if MIDI timing is
    // a few milliseconds apart and therefore landed in a neighbouring group.
    if (nearestStartDistance(anchorStarts, timeMs) <= policy.alignMs) {
      supportOnsetsAfter += 1;
      kept.push(...group);
      continue;
    }

    // Do not fill underneath a sustained/active lead merely because the source
    // accompaniment has a busy arpeggio there.
    if (activeAt(activeIntervals, timeMs)) continue;

    const restGapMs = restGapAt(activeIntervals, timeMs);
    if (restGapMs < policy.restGapMs) continue;

    const previousAccent = lastRestAccentBySection.get(section.id) ?? Number.NEGATIVE_INFINITY;
    if (timeMs - previousAccent < policy.accentGapMs) continue;

    // Ignore tiny ornamental stabs unless they carry unusually strong harmony
    // evidence. This prevents full-mix piano flourishes from flooding rests.
    const meaningful = group.some((note) => note.note.durationMs >= 120 || note.harmony >= 0.62 || note.melody >= 0.48);
    if (!meaningful) continue;

    lastRestAccentBySection.set(section.id, timeMs);
    supportOnsetsAfter += 1;
    kept.push(...group);
  }

  const reductionPercent = supportOnsetsBefore === 0
    ? 0
    : Math.max(0, Math.min(100, (1 - supportOnsetsAfter / supportOnsetsBefore) * 100));
  return { notes: kept, supportOnsetsBefore, supportOnsetsAfter, reductionPercent };
}
