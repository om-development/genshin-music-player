import type { Score } from '@/core/model/score';
import type { SourceNote } from './melodyAnalysis';

export type MusicalRole = 'lead' | 'counter' | 'bass' | 'harmony' | 'accompaniment';

export interface TrackRoleScore {
  trackId: string;
  trackName: string;
  noteCount: number;
  lead: number;
  bass: number;
  harmony: number;
  accompaniment: number;
  monophony: number;
  continuity: number;
  register: number;
}

export interface RoleSection {
  id: number;
  startMs: number;
  endMs: number;
  primaryLeadTrackId?: string;
  leadTrackIds: readonly string[];
  counterTrackIds: readonly string[];
  bassTrackIds: readonly string[];
  harmonyTrackIds: readonly string[];
  confidence: number;
  scores: readonly TrackRoleScore[];
}

export interface TrackRolePlan {
  sections: readonly RoleSection[];
  trackNames: ReadonlyMap<string, string>;
  dominantLeadTrackId?: string;
  dominantLeadTrackName?: string;
  leadSequence: readonly string[];
  averageConfidence: number;
}

const CHORD_WINDOW_MS = 45;
const LEAD_NAME_RE = /(?:^|\b)(?:voice|vocal|vocals|lead|melody|solo)(?:\b|$)/i;
const MELODIC_INSTRUMENT_RE = /flute|piccolo|violin|viola|cello|oboe|clarinet|bassoon|sax|trumpet|horn|trombone|harmonica|ocarina|mandolin|erhu|shamisen|koto|sitar|lead synth/i;
const BASS_NAME_RE = /(?:^|\b)(?:bass|contrabass|double bass|upright bass|bass guitar|tuba)(?:\b|$)/i;
const HARMONY_NAME_RE = /pad|chord|rhythm|accompan|ensemble|strings|organ|harp|piano|keyboard|guitar|synth/i;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function trackNameBias(name: string): { lead: number; bass: number; harmony: number; accompaniment: number } {
  let lead = 0;
  let bass = 0;
  let harmony = 0;
  let accompaniment = 0;
  if (LEAD_NAME_RE.test(name)) lead += 0.32;
  if (MELODIC_INSTRUMENT_RE.test(name)) lead += 0.09;
  if (BASS_NAME_RE.test(name)) {
    lead -= 0.24;
    bass += 0.38;
    harmony += 0.06;
  }
  if (HARMONY_NAME_RE.test(name)) {
    harmony += 0.11;
    accompaniment += 0.08;
  }
  // Piano/guitar/strings are intentionally not excluded from lead: a sparse,
  // monophonic solo section can still win through the musical features below.
  return { lead, bass, harmony, accompaniment };
}

function buildSectionBounds(score: Score, notes: readonly SourceNote[]): number[] {
  if (notes.length === 0) return [0, 1];
  const endMs = Math.max(...notes.map((item) => item.note.startMs + item.note.durationMs));
  const beatMs = score.meta.bpm && score.meta.bpm > 0 ? 60_000 / score.meta.bpm : 500;
  const baseLength = Math.max(5_000, Math.min(12_000, beatMs * 16));
  const boundaries = new Set<number>([0, Math.ceil(endMs + 1)]);
  for (let cursor = baseLength; cursor < endMs; cursor += baseLength) boundaries.add(Math.round(cursor));

  const ordered = [...notes].sort((a, b) => a.note.startMs - b.note.startMs);
  let previousEnd = ordered[0].note.startMs + ordered[0].note.durationMs;
  const silenceThreshold = Math.max(1_100, baseLength * 0.28);
  for (let index = 1; index < ordered.length; index += 1) {
    const nextStart = ordered[index].note.startMs;
    const gap = nextStart - previousEnd;
    if (gap >= silenceThreshold) boundaries.add(Math.round(previousEnd + gap / 2));
    previousEnd = Math.max(previousEnd, ordered[index].note.startMs + ordered[index].note.durationMs);
  }

  const sorted = [...boundaries].sort((a, b) => a - b);
  const merged: number[] = [];
  for (const value of sorted) {
    const previous = merged.at(-1);
    if (previous === undefined || value - previous >= 2_000 || value >= endMs) merged.push(value);
  }
  if (merged.at(-1)! < endMs) merged.push(Math.ceil(endMs + 1));
  return merged;
}

function sectionFeatureScore(
  trackId: string,
  trackName: string,
  notes: readonly SourceNote[],
  sectionStart: number,
  sectionEnd: number,
  globalMinPitch: number,
  globalMaxPitch: number,
): TrackRoleScore | undefined {
  const sectionNotes = notes
    .filter((item) => item.trackId === trackId && item.note.startMs < sectionEnd && item.note.startMs + item.note.durationMs >= sectionStart)
    .sort((a, b) => a.note.startMs - b.note.startMs || b.note.pitch - a.note.pitch);
  if (sectionNotes.length === 0) return undefined;

  const pitchSpan = Math.max(1, globalMaxPitch - globalMinPitch);
  const medianPitch = median(sectionNotes.map((item) => item.note.pitch));
  const register = clamp01((medianPitch - globalMinPitch) / pitchSpan);
  const averageDuration = sectionNotes.reduce((sum, item) => sum + item.note.durationMs, 0) / sectionNotes.length;
  const duration = clamp01(averageDuration / 950);
  const averageVelocity = sectionNotes.reduce((sum, item) => sum + item.note.velocity, 0) / sectionNotes.length;
  const sectionSeconds = Math.max(0.5, (sectionEnd - sectionStart) / 1000);
  const density = clamp01((sectionNotes.length / sectionSeconds) / 8);

  let chordFollowers = 0;
  let smoothIntervals = 0;
  let intervalCount = 0;
  for (let index = 1; index < sectionNotes.length; index += 1) {
    const previous = sectionNotes[index - 1];
    const current = sectionNotes[index];
    if (current.note.startMs - previous.note.startMs <= CHORD_WINDOW_MS) chordFollowers += 1;
    else {
      intervalCount += 1;
      if (Math.abs(current.note.pitch - previous.note.pitch) <= 7) smoothIntervals += 1;
    }
  }
  const monophony = 1 - clamp01(chordFollowers / Math.max(1, sectionNotes.length - 1));
  const continuity = intervalCount === 0 ? monophony : smoothIntervals / intervalCount;
  const polyphony = 1 - monophony;
  const first = sectionNotes[0].note.startMs;
  const last = Math.max(...sectionNotes.map((item) => item.note.startMs + item.note.durationMs));
  const activity = clamp01((last - first) / Math.max(1, sectionEnd - sectionStart));
  const bias = trackNameBias(trackName);

  const lead = clamp01(
    0.28 * monophony
      + 0.19 * continuity
      + 0.14 * register
      + 0.12 * duration
      + 0.10 * averageVelocity
      + 0.10 * activity
      + 0.07 * (1 - density)
      + bias.lead,
  );
  const bass = clamp01(
    0.42 * (1 - register)
      + 0.16 * monophony
      + 0.13 * continuity
      + 0.12 * activity
      + 0.07 * duration
      + bias.bass,
  );
  const harmony = clamp01(
    0.34 * polyphony
      + 0.18 * density
      + 0.14 * duration
      + 0.10 * activity
      + 0.08 * (1 - register)
      + bias.harmony,
  );
  const accompaniment = clamp01(
    0.30 * density
      + 0.24 * polyphony
      + 0.15 * activity
      + 0.10 * (1 - continuity)
      + bias.accompaniment,
  );

  return {
    trackId,
    trackName,
    noteCount: sectionNotes.length,
    lead,
    bass,
    harmony,
    accompaniment,
    monophony,
    continuity,
    register,
  };
}

function compressedLeadSequence(sections: readonly RoleSection[], names: ReadonlyMap<string, string>): string[] {
  const sequence: string[] = [];
  for (const section of sections) {
    const id = section.primaryLeadTrackId;
    if (!id) continue;
    const name = names.get(id) ?? id;
    if (sequence.at(-1) !== name) sequence.push(name);
  }
  return sequence;
}

/**
 * Infer musical roles per section instead of assigning one permanent role to a
 * MIDI track. Track names are only a prior; note density, monophony, register,
 * continuity and activity can promote piano/guitar/violin/etc. during solos.
 */
export function buildTrackRolePlan(score: Score, notes: readonly SourceNote[]): TrackRolePlan {
  if (notes.length === 0) {
    return { sections: [], trackNames: new Map(), leadSequence: [], averageConfidence: 0 };
  }
  const trackNames = new Map<string, string>();
  for (const note of notes) trackNames.set(note.trackId, note.trackName);
  const trackIds = [...trackNames.keys()];
  const pitches = notes.map((item) => item.note.pitch);
  const globalMinPitch = Math.min(...pitches);
  const globalMaxPitch = Math.max(...pitches);
  const bounds = buildSectionBounds(score, notes);
  const sections: RoleSection[] = [];

  for (let index = 0; index < bounds.length - 1; index += 1) {
    const startMs = bounds[index];
    const endMs = bounds[index + 1];
    const scores = trackIds
      .map((trackId) => sectionFeatureScore(
        trackId,
        trackNames.get(trackId) ?? trackId,
        notes,
        startMs,
        endMs,
        globalMinPitch,
        globalMaxPitch,
      ))
      .filter((value): value is TrackRoleScore => Boolean(value));
    if (scores.length === 0) continue;

    const leadRank = [...scores]
      .sort((a, b) => (b.lead - b.bass * 0.34) - (a.lead - a.bass * 0.34) || b.noteCount - a.noteCount);
    const primary = leadRank[0];
    const second = leadRank[1];
    const primaryAdjusted = primary ? primary.lead - primary.bass * 0.34 : 0;
    const secondAdjusted = second ? second.lead - second.bass * 0.34 : 0;
    const confidence = clamp01(0.55 + (primaryAdjusted - secondAdjusted) * 1.4);
    const leadTrackIds = primary ? [primary.trackId] : [];
    const counterTrackIds = second
      && secondAdjusted >= 0.42
      && primaryAdjusted - secondAdjusted <= 0.16
      && second.bass < 0.62
      ? [second.trackId]
      : [];
    const bassTrackIds = scores.filter((item) => item.bass >= 0.58 && item.bass > item.lead + 0.05).map((item) => item.trackId);
    const harmonyTrackIds = scores
      .filter((item) => item.trackId !== primary?.trackId && item.harmony >= 0.45)
      .sort((a, b) => b.harmony - a.harmony)
      .map((item) => item.trackId);

    sections.push({
      id: sections.length,
      startMs,
      endMs,
      primaryLeadTrackId: primary?.trackId,
      leadTrackIds,
      counterTrackIds,
      bassTrackIds,
      harmonyTrackIds,
      confidence,
      scores,
    });
  }

  const leadDurations = new Map<string, number>();
  for (const section of sections) {
    if (!section.primaryLeadTrackId) continue;
    leadDurations.set(
      section.primaryLeadTrackId,
      (leadDurations.get(section.primaryLeadTrackId) ?? 0) + Math.max(1, section.endMs - section.startMs),
    );
  }
  const dominantLeadTrackId = [...leadDurations.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const averageConfidence = sections.length === 0
    ? 0
    : sections.reduce((sum, section) => sum + section.confidence, 0) / sections.length;

  return {
    sections,
    trackNames,
    dominantLeadTrackId,
    dominantLeadTrackName: dominantLeadTrackId ? trackNames.get(dominantLeadTrackId) : undefined,
    leadSequence: compressedLeadSequence(sections, trackNames),
    averageConfidence,
  };
}

export function sectionAt(plan: TrackRolePlan | undefined, timeMs: number): RoleSection | undefined {
  if (!plan || plan.sections.length === 0) return undefined;
  return plan.sections.find((section) => timeMs >= section.startMs && timeMs < section.endMs) ?? plan.sections.at(-1);
}

export function roleForTrackAt(plan: TrackRolePlan | undefined, trackId: string, timeMs: number): MusicalRole | undefined {
  const section = sectionAt(plan, timeMs);
  if (!section) return undefined;
  if (section.primaryLeadTrackId === trackId || section.leadTrackIds.includes(trackId)) return 'lead';
  if (section.counterTrackIds.includes(trackId)) return 'counter';
  if (section.bassTrackIds.includes(trackId)) return 'bass';
  if (section.harmonyTrackIds.includes(trackId)) return 'harmony';
  return 'accompaniment';
}

export function leadPriorityAt(plan: TrackRolePlan | undefined, trackId: string, timeMs: number): number {
  const role = roleForTrackAt(plan, trackId, timeMs);
  if (role === 'lead') return 1;
  if (role === 'counter') return 0.56;
  if (role === 'bass') return -0.55;
  if (role === 'harmony') return -0.18;
  if (role === 'accompaniment') return -0.10;
  return 0;
}
