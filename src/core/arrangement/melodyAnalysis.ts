import type { Note, Score } from '@/core/model/score';
import { leadPriorityAt, sectionAt, type TrackRolePlan } from './roleAnalysis';

export interface SourceNote {
  note: Note & { pitch: number };
  trackId: string;
  trackName: string;
}

export interface WeightedNote extends SourceNote {
  melody: number;
  harmony: number;
}

export interface TonalContext {
  root: number;
  mode: 'major' | 'minor';
  scalePitchClasses: ReadonlySet<number>;
}

export interface MelodyPhrase {
  id: number;
  notes: readonly WeightedNote[];
}

export interface LeadTrackChoice {
  trackId: string;
  trackName: string;
  explicit: boolean;
  noteCount: number;
  confidence: number;
}

const CHORD_WINDOW_MS = 35;
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88] as const;
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] as const;
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11] as const;
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10] as const;
const EXPLICIT_LEAD_RE = /(?:^|\b)(?:voice|vocal|vocals|lead|melody|solo)(?:\b|$)/i;

export function pitchClass(pitch: number): number {
  return ((pitch % 12) + 12) % 12;
}

export function pitchClassDistance(a: number, b: number): number {
  const delta = Math.abs(pitchClass(a) - pitchClass(b));
  return Math.min(delta, 12 - delta);
}

export function collectPitchedNotes(score: Score): SourceNote[] {
  return score.tracks
    .filter((track) => !track.isDrum)
    .flatMap((track) => track.notes
      .filter((note): note is Note & { pitch: number } => typeof note.pitch === 'number')
      .map((note) => ({ note, trackId: track.id, trackName: track.name })))
    .sort((a, b) => a.note.startMs - b.note.startMs || b.note.pitch - a.note.pitch);
}

function trackRoleBias(trackName: string): { melody: number; harmony: number } {
  const name = trackName.toLowerCase();
  let melody = 0;
  let harmony = 0;
  if (EXPLICIT_LEAD_RE.test(name)) melody += 0.34;
  else if (/flute|violin|oboe|clarinet|sax|trumpet|horn/.test(name)) melody += 0.12;
  if (/bass|contrabass|tuba/.test(name)) { melody -= 0.12; harmony += 0.10; }
  if (/pad|chord|rhythm|accompan|strings|guitar/.test(name)) harmony += 0.08;
  if (/piano|keyboard|harp/.test(name)) { melody += 0.03; harmony += 0.07; }
  return { melody, harmony };
}

export function selectLeadTrack(notes: readonly WeightedNote[]): LeadTrackChoice | undefined {
  if (notes.length === 0) return undefined;
  const grouped = new Map<string, WeightedNote[]>();
  for (const note of notes) {
    const list = grouped.get(note.trackId);
    if (list) list.push(note);
    else grouped.set(note.trackId, [note]);
  }

  const candidates = [...grouped.entries()].map(([trackId, trackNotes]) => {
    const trackName = trackNotes[0]?.trackName ?? trackId;
    const explicit = EXPLICIT_LEAD_RE.test(trackName);
    const averageMelody = trackNotes.reduce((sum, note) => sum + note.melody, 0) / Math.max(1, trackNotes.length);
    const sorted = [...trackNotes].sort((a, b) => a.note.startMs - b.note.startMs);
    let closeOverlaps = 0;
    for (let index = 1; index < sorted.length; index += 1) {
      if (sorted[index].note.startMs - sorted[index - 1].note.startMs <= CHORD_WINDOW_MS) closeOverlaps += 1;
    }
    const monophony = 1 - Math.min(1, closeOverlaps / Math.max(1, sorted.length - 1));
    const confidence = Math.max(0, Math.min(1,
      (explicit ? 0.62 : 0) + averageMelody * 0.23 + monophony * 0.15,
    ));
    return { trackId, trackName, explicit, noteCount: trackNotes.length, confidence };
  });

  const explicit = candidates
    .filter((candidate) => candidate.explicit && candidate.noteCount >= 8)
    .sort((a, b) => b.confidence - a.confidence || b.noteCount - a.noteCount)[0];
  return explicit;
}

export function analyzeImportance(notes: readonly SourceNote[], rolePlan?: TrackRolePlan): WeightedNote[] {
  if (notes.length === 0) return [];
  const pitches = notes.map((source) => source.note.pitch);
  const minPitch = Math.min(...pitches);
  const maxPitch = Math.max(...pitches);
  const pitchSpan = Math.max(1, maxPitch - minPitch);
  const maxDuration = Math.max(1, ...notes.map((source) => source.note.durationMs));

  const onsetInfo = new Map<Note, { size: number; highest: number }>();
  for (let start = 0; start < notes.length;) {
    let end = start + 1;
    while (end < notes.length && notes[end].note.startMs - notes[start].note.startMs <= CHORD_WINDOW_MS) end += 1;
    const group = notes.slice(start, end);
    const highest = Math.max(...group.map((source) => source.note.pitch));
    for (const source of group) onsetInfo.set(source.note, { size: group.length, highest });
    start = end;
  }

  const previousByTrack = new Map<string, SourceNote>();
  return notes.map((source) => {
    const note = source.note;
    const group = onsetInfo.get(note) ?? { size: 1, highest: note.pitch };
    const register = (note.pitch - minPitch) / pitchSpan;
    const duration = Math.min(1, note.durationMs / Math.min(maxDuration, 1600));
    const velocity = note.velocity;
    const topVoice = note.pitch === group.highest ? 1 : 0;
    const previous = previousByTrack.get(source.trackId);
    const continuity = previous && Math.abs(note.pitch - previous.note.pitch) <= 7 ? 1 : 0.45;
    const role = trackRoleBias(source.trackName);
    const dynamicRole = leadPriorityAt(rolePlan, source.trackId, note.startMs);
    const melody = Math.max(0, Math.min(1,
      0.25 * register + 0.21 * duration + 0.13 * velocity + 0.29 * topVoice + 0.12 * continuity + role.melody + dynamicRole * 0.28,
    ));
    const chordSupport = group.size > 1 ? 0.74 : 0.28;
    const lowRegisterSupport = 1 - register;
    const harmonyRoleBoost = dynamicRole <= -0.18 ? 0.12 : dynamicRole >= 0.9 ? -0.10 : 0;
    const harmony = Math.max(0, Math.min(1,
      0.44 * chordSupport + 0.29 * lowRegisterSupport + 0.17 * duration + 0.10 * velocity + role.harmony + harmonyRoleBoost,
    ));
    previousByTrack.set(source.trackId, source);
    return { ...source, melody, harmony };
  });
}

export function estimateTonalContext(notes: readonly WeightedNote[], transpose: number): TonalContext {
  const histogram = Array<number>(12).fill(0);
  for (const weighted of notes) {
    const pc = pitchClass(weighted.note.pitch + transpose);
    histogram[pc] += 0.35 + weighted.melody * 0.95 + weighted.harmony * 0.45 + Math.min(1, weighted.note.durationMs / 900) * 0.25;
  }
  let best: { root: number; mode: 'major' | 'minor'; score: number } = { root: 0, mode: 'major', score: Number.NEGATIVE_INFINITY };
  for (let root = 0; root < 12; root += 1) {
    for (const [mode, profile] of [['major', MAJOR_PROFILE], ['minor', MINOR_PROFILE]] as const) {
      let score = 0;
      for (let pc = 0; pc < 12; pc += 1) score += histogram[pc] * profile[(pc - root + 12) % 12];
      if (score > best.score) best = { root, mode, score };
    }
  }
  const intervals = best.mode === 'major' ? MAJOR_SCALE : MINOR_SCALE;
  return {
    root: best.root,
    mode: best.mode,
    scalePitchClasses: new Set(intervals.map((interval) => (best.root + interval) % 12)),
  };
}

function onsetGroups(notes: readonly WeightedNote[]): WeightedNote[][] {
  const groups: WeightedNote[][] = [];
  for (const note of notes) {
    const current = groups.at(-1);
    if (!current || note.note.startMs - current[0].note.startMs > CHORD_WINDOW_MS) groups.push([note]);
    else current.push(note);
  }
  return groups;
}

/**
 * Extract one coherent lead voice across onset groups. This deliberately uses a
 * global dynamic-programming pass instead of picking the highest note at every
 * onset, because vocals/lead instruments can cross accompaniment voices.
 */
export function extractMelodyPhrases(
  notes: readonly WeightedNote[],
  preference?: string | TrackRolePlan,
): MelodyPhrase[] {
  const preferredTrackId = typeof preference === 'string' ? preference : undefined;
  const rolePlan = typeof preference === 'object' ? preference : undefined;
  const preferred = preferredTrackId ? notes.filter((note) => note.trackId === preferredTrackId) : [];
  const melodyPool = preferred.length >= 8 ? preferred : notes;
  const groups = onsetGroups(melodyPool);
  if (groups.length === 0) return [];

  const candidates = groups.map((group) => {
    if (!rolePlan) {
      return [...group]
        .sort((a, b) => b.melody - a.melody || b.note.pitch - a.note.pitch)
        .slice(0, 5);
    }
    const section = sectionAt(rolePlan, group[0].note.startMs);
    const primary = section?.primaryLeadTrackId;
    const primaryNotes = primary ? group.filter((note) => note.trackId === primary) : [];
    const counterNotes = section ? group.filter((note) => section.counterTrackIds.includes(note.trackId)) : [];
    // Preserve the active lead when it actually plays. During rests, allow a
    // counter-melody or another salient instrument to take over temporarily.
    const pool = primaryNotes.length > 0
      ? [...primaryNotes, ...counterNotes]
      : counterNotes.length > 0
        ? counterNotes
        : section?.primaryLeadTrackId
          ? []
          : group;
    return [...pool]
      .sort((a, b) =>
        (b.melody + leadPriorityAt(rolePlan, b.trackId, b.note.startMs) * 0.42)
          - (a.melody + leadPriorityAt(rolePlan, a.trackId, a.note.startMs) * 0.42)
        || b.note.pitch - a.note.pitch,
      )
      .slice(0, 5);
  }).filter((group) => group.length > 0);

  const costs: number[][] = [];
  const back: number[][] = [];
  for (let groupIndex = 0; groupIndex < candidates.length; groupIndex += 1) {
    const current = candidates[groupIndex];
    costs[groupIndex] = Array(current.length).fill(Number.POSITIVE_INFINITY);
    back[groupIndex] = Array(current.length).fill(-1);
    for (let index = 0; index < current.length; index += 1) {
      const note = current[index];
      const rolePriority = leadPriorityAt(rolePlan, note.trackId, note.note.startMs);
      const nodeCost = (1 - note.melody) * 4.2
        - Math.min(0.7, note.note.durationMs / 1600) * 0.35
        - Math.max(-0.4, rolePriority) * 1.15;
      if (groupIndex === 0) {
        costs[groupIndex][index] = nodeCost;
        continue;
      }
      const previousCandidates = candidates[groupIndex - 1];
      for (let previousIndex = 0; previousIndex < previousCandidates.length; previousIndex += 1) {
        const previous = previousCandidates[previousIndex];
        const gap = Math.max(0, note.note.startMs - (previous.note.startMs + previous.note.durationMs));
        const interval = Math.abs(note.note.pitch - previous.note.pitch);
        const continuityWeight = gap > 650 ? 0.25 : 1;
        const leapPenalty = Math.max(0, interval - 7) * 0.11 * continuityWeight;
        const hugeLeapPenalty = Math.max(0, interval - 12) * 0.18 * continuityWeight;
        const currentSection = sectionAt(rolePlan, note.note.startMs);
        const previousSection = sectionAt(rolePlan, previous.note.startMs);
        const handoffBoundary = Boolean(
          rolePlan
          && currentSection
          && previousSection
          && currentSection.id !== previousSection.id
          && leadPriorityAt(rolePlan, note.trackId, note.note.startMs) >= 0.5
          && leadPriorityAt(rolePlan, previous.trackId, previous.note.startMs) >= 0.5,
        );
        const trackSwitchPenalty = note.trackId === previous.trackId
          ? -0.32 * continuityWeight
          : handoffBoundary
            ? -0.04 * continuityWeight
            : 0.18 * continuityWeight;
        const transition = leapPenalty + hugeLeapPenalty + trackSwitchPenalty;
        const total = costs[groupIndex - 1][previousIndex] + nodeCost + transition;
        if (total < costs[groupIndex][index]) {
          costs[groupIndex][index] = total;
          back[groupIndex][index] = previousIndex;
        }
      }
    }
  }

  let cursor = costs.at(-1)!.reduce((best, value, index, list) => value < list[best] ? index : best, 0);
  const melody: WeightedNote[] = Array(candidates.length);
  for (let groupIndex = candidates.length - 1; groupIndex >= 0; groupIndex -= 1) {
    melody[groupIndex] = candidates[groupIndex][cursor];
    cursor = back[groupIndex][cursor];
    if (cursor < 0 && groupIndex > 0) cursor = 0;
  }

  const intervals = melody.slice(1).map((note, index) => note.note.startMs - melody[index].note.startMs).filter((value) => value > 0);
  const sortedIntervals = [...intervals].sort((a, b) => a - b);
  const medianInterval = sortedIntervals.length > 0 ? sortedIntervals[Math.floor(sortedIntervals.length / 2)] : 240;
  const phraseGap = Math.max(420, Math.min(900, medianInterval * 2.6));

  const phrases: MelodyPhrase[] = [];
  let current: WeightedNote[] = [];
  for (const note of melody) {
    const previous = current.at(-1);
    const gap = previous ? note.note.startMs - (previous.note.startMs + previous.note.durationMs) : 0;
    const previousSection = previous ? sectionAt(rolePlan, previous.note.startMs) : undefined;
    const currentSection = sectionAt(rolePlan, note.note.startMs);
    const sectionChanged = Boolean(previousSection && currentSection && previousSection.id !== currentSection.id);
    if (previous && (gap > phraseGap || sectionChanged)) {
      phrases.push({ id: phrases.length, notes: current });
      current = [];
    }
    current.push(note);
  }
  if (current.length > 0) phrases.push({ id: phrases.length, notes: current });
  return phrases;
}
