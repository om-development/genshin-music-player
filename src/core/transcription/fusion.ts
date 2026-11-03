import type { Note, Score } from '@/core/model/score';

export type FusionSourceId = 'muscriptor-online' | 'muscriptor-large' | 'muscriptor-medium' | 'transkun' | 'transkun-separated' | 'basic-pitch';

export interface FusionInput {
  id: FusionSourceId;
  score: Score;
  weight: number;
  primary?: boolean;
}

export interface FusionStats {
  sourceCount: number;
  inputNotes: number;
  outputNotes: number;
  consensusNotes: number;
  primaryOnlyNotes: number;
}

export interface FusionResult {
  score: Score;
  stats: FusionStats;
}

interface Observation {
  source: FusionInput;
  note: Note & { pitch: number };
  trackId: string;
  trackName: string;
}

interface Cluster {
  pitch: number;
  observations: Observation[];
}

const ONSET_TOLERANCE_MS = 48;
const MIN_SECONDARY_SUPPORT = 1.15;

function flatten(source: FusionInput): Observation[] {
  return source.score.tracks
    .filter((track) => !track.isDrum)
    .flatMap((track) => track.notes
      .filter((note): note is Note & { pitch: number } => typeof note.pitch === 'number')
      .map((note) => ({ source, note, trackId: track.id, trackName: track.name })));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function clusterObservations(observations: readonly Observation[]): Cluster[] {
  const clusters: Cluster[] = [];
  for (const observation of [...observations].sort((a, b) => a.note.startMs - b.note.startMs || a.note.pitch - b.note.pitch)) {
    let best: Cluster | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let index = clusters.length - 1; index >= 0; index -= 1) {
      const cluster = clusters[index];
      const center = median(cluster.observations.map((item) => item.note.startMs));
      if (observation.note.startMs - center > ONSET_TOLERANCE_MS) break;
      if (cluster.pitch !== observation.note.pitch) continue;
      const distance = Math.abs(center - observation.note.startMs);
      if (distance <= ONSET_TOLERANCE_MS && distance < bestDistance) {
        best = cluster;
        bestDistance = distance;
      }
    }
    if (best) best.observations.push(observation);
    else clusters.push({ pitch: observation.note.pitch, observations: [observation] });
  }
  return clusters;
}

interface FusedNote {
  note: Note;
  trackId: string;
  trackName: string;
}

function chooseNote(cluster: Cluster): FusedNote | null {
  const sources = new Set(cluster.observations.map((item) => item.source.id));
  const support = cluster.observations.reduce((sum, item) => sum + item.source.weight, 0);
  const primary = cluster.observations.some((item) => item.source.primary);
  if (!primary && sources.size < 2 && support < MIN_SECONDARY_SUPPORT) return null;

  const representative = [...cluster.observations].sort((a, b) =>
    Number(Boolean(b.source.primary)) - Number(Boolean(a.source.primary)) ||
    b.source.weight - a.source.weight,
  )[0];
  const primaryObservation = cluster.observations
    .filter((item) => item.source.primary)
    .sort((a, b) => b.source.weight - a.source.weight)[0];

  // v20: secondary engines are confidence votes, not timing editors. When a
  // primary MuScriptor/Transkun note exists, preserve its onset, duration and
  // velocity exactly. The old weighted fusion could nudge an already-correct
  // MuScriptor note by tens of milliseconds just because Basic Pitch agreed.
  if (primaryObservation) {
    return {
      note: { ...primaryObservation.note },
      trackId: `${primaryObservation.source.id}:${primaryObservation.trackId}`,
      trackName: primaryObservation.trackName || primaryObservation.source.id,
    };
  }

  const weights = cluster.observations.map((item) => item.source.weight);
  const totalWeight = weights.reduce((sum, value) => sum + value, 0) || 1;
  const weightedStart = cluster.observations.reduce((sum, item) => sum + item.note.startMs * item.source.weight, 0) / totalWeight;
  const durations = cluster.observations.map((item) => item.note.durationMs);
  const velocities = cluster.observations.map((item) => item.note.velocity);
  return {
    note: {
      startMs: Math.max(0, weightedStart),
      durationMs: Math.max(40, median(durations)),
      pitch: cluster.pitch,
      velocity: Math.max(0.05, Math.min(1, median(velocities))),
    },
    trackId: `${representative.source.id}:${representative.trackId}`,
    trackName: representative.trackName || representative.source.id,
  };
}

export function fuseTranscriptions(inputs: readonly FusionInput[], title: string): FusionResult {
  if (inputs.length === 0) throw new Error('No transcription result is available for fusion');
  if (inputs.length === 1) {
    const inputNotes = flatten(inputs[0]).length;
    return {
      score: inputs[0].score,
      stats: { sourceCount: 1, inputNotes, outputNotes: inputNotes, consensusNotes: 0, primaryOnlyNotes: inputNotes },
    };
  }

  const observations = inputs.flatMap(flatten);
  const clusters = clusterObservations(observations);
  let consensusNotes = 0;
  let primaryOnlyNotes = 0;
  const fusedNotes: FusedNote[] = [];
  for (const cluster of clusters) {
    const sourceCount = new Set(cluster.observations.map((item) => item.source.id)).size;
    const fused = chooseNote(cluster);
    if (!fused) continue;
    if (sourceCount >= 2) consensusNotes += 1;
    else if (cluster.observations.some((item) => item.source.primary)) primaryOnlyNotes += 1;
    fusedNotes.push(fused);
  }
  const trackMap = new Map<string, { id: string; name: string; isDrum: false; notes: Note[] }>();
  for (const fused of fusedNotes) {
    let track = trackMap.get(fused.trackId);
    if (!track) {
      track = { id: `quality-fusion-${trackMap.size + 1}`, name: fused.trackName, isDrum: false, notes: [] };
      trackMap.set(fused.trackId, track);
    }
    track.notes.push(fused.note);
  }
  for (const track of trackMap.values()) {
    track.notes.sort((a, b) => a.startMs - b.startMs || (b.pitch ?? 0) - (a.pitch ?? 0));
  }
  const tracks = [...trackMap.values()];
  return {
    score: {
      meta: { ...inputs[0].score.meta, title, source: 'midi' },
      tracks,
    },
    stats: {
      sourceCount: inputs.length,
      inputNotes: observations.length,
      outputNotes: fusedNotes.length,
      consensusNotes,
      primaryOnlyNotes,
    },
  };
}
