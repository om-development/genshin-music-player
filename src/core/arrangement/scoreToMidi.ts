import { Midi } from '@tonejs/midi';
import type { Score } from '@/core/model/score';

export function scoreToMidiBytes(score: Score): Uint8Array {
  const midi = new Midi();
  if (score.meta.bpm && Number.isFinite(score.meta.bpm)) midi.header.setTempo(score.meta.bpm);
  for (const sourceTrack of score.tracks) {
    const track = midi.addTrack();
    track.name = sourceTrack.name;
    for (const note of sourceTrack.notes) {
      if (note.pitch === undefined) continue;
      track.addNote({
        midi: note.pitch,
        time: note.startMs / 1000,
        duration: Math.max(0.001, note.durationMs / 1000),
        velocity: note.velocity,
      });
    }
  }
  return new Uint8Array(midi.toArray());
}
