import type { InstrumentProfile } from '../model/instrument';
import type { Score, Track } from '../model/score';
import { DEFAULT_RELEASE_GAP_MS, type AdaptOptions, type AdaptReport, type KeyTimeline, type Press } from '../model/timeline';
import { DEFAULT_DRUM_NOTES, applyDrumVoiceNotes, baseVoice, buildVoiceKeyGroups, median, resolveVoice } from './percussionMap';
import { buildPitchKeyMap, resolvePitch } from './pitchMap';

export interface AdaptResult {
  timeline: KeyTimeline;
  report: AdaptReport;
}

interface Candidate {
  startMs: number;
  code: string;
  /** 组内排序依据：音高类为变换后的音高，敲击类为原始音高 */
  order: number;
  durationMs: number;
  folded: boolean;
  /** Optimizer-generated melody tracks must stay on single-note keys; support tracks may use a physical chord/accompaniment key. */
  chordEligible: boolean;
}

const DEFAULT_SPLIT_PITCH = 60;
/** Distinct musical onsets must not disappear merely because a UI chord window is wide. */
const PHYSICAL_ONSET_EPSILON_MS = 0.25;
/** Overflow voices are rolled by a few milliseconds instead of being deleted. */
const POLYPHONY_ROLL_MS = 8;

export function emptyReport(): AdaptReport {
  return {
    total: 0,
    played: 0,
    folded: 0,
    merged: 0,
    dropped: { blackKey: 0, outOfRange: 0, polyphony: 0, tooDense: 0, unmappedDrum: 0 },
    chordHits: 0,
    chordFallbacks: 0,
  };
}

/** 命中率：被弹出（含同键合并）的音占全部音的比例 */
export function hitRate(report: AdaptReport): number {
  return report.total === 0 ? 0 : (report.played + report.merged) / report.total;
}

export function adapt(score: Score, profile: InstrumentProfile, options: AdaptOptions): AdaptResult {
  const report = emptyReport();
  const tracks = score.tracks.filter((track) => options.tracks.includes(track.id));
  const candidates =
    profile.kind === 'pitched'
      ? collectPitched(tracks, profile, options, report)
      : collectPercussion(tracks, profile, options, report);
  // 未指定时按乐器配置决定是否按音长；音长按键才需要 releaseGapMs 避免同键连续按下被游戏漏读
  const sustain = options.useNoteDuration ?? profile.timing.sustain;
  const presses = buildPresses(candidates, profile, options, sustain, report);
  const durationMs = presses.reduce((max, press) => Math.max(max, press.tMs + Math.max(press.holdMs, press.sustainMs ?? 0)), 0);
  return {
    timeline: {
      instrumentId: profile.id,
      durationMs,
      minRepeatGapMs: profile.timing.minRepeatGapMs,
      presses,
      ...(sustain ? { releaseGapMs: options.releaseGapMs ?? DEFAULT_RELEASE_GAP_MS } : {}),
    },
    report,
  };
}

function collectPitched(
  tracks: Track[],
  profile: InstrumentProfile,
  options: AdaptOptions,
  report: AdaptReport,
): Candidate[] {
  const map = buildPitchKeyMap(profile);
  const shift = options.transpose + 12 * options.octaveShift;
  const candidates: Candidate[] = [];
  for (const track of tracks) {
    if (track.isDrum) continue;
    for (const note of track.notes) {
      report.total += 1;
      if (note.pitch === undefined) {
        report.dropped.unmappedDrum += 1;
        continue;
      }
      const pitch = note.pitch + shift;
      const resolution = resolvePitch(map, pitch, options.blackKeyPolicy, options.outOfRangePolicy);
      if (resolution.kind === 'drop') {
        report.dropped[resolution.reason] += 1;
        continue;
      }
      candidates.push({
        startMs: note.startMs,
        code: resolution.code,
        order: pitch,
        durationMs: note.durationMs,
        folded: resolution.folded,
        chordEligible: !track.id.startsWith('optimized-melody-'),
      });
    }
  }
  return candidates;
}

function collectPercussion(
  tracks: Track[],
  profile: InstrumentProfile,
  options: AdaptOptions,
  report: AdaptReport,
): Candidate[] {
  const voiceGroups = buildVoiceKeyGroups(profile);
  const drumNotes = applyDrumVoiceNotes(profile.percussionMap?.drumNotes ?? DEFAULT_DRUM_NOTES, options.drumVoiceNotes);
  const splitPitch = options.percussionSplitPitch ?? resolveSplitPitch(tracks, profile);

  // 先解析出每个音落在哪个声音上，再按时间排序：轮流击打必须沿时间轴推进，
  // 否则多轨合并时会按「先走完一条轨再走下一条」分配键位，同一侧连着响两下
  interface Hit {
    startMs: number;
    group: string;
    codes: string[];
    durationMs: number;
    pitch: number;
  }
  const hits: Hit[] = [];
  for (const track of tracks) {
    for (const note of track.notes) {
      report.total += 1;
      const voice = resolveVoice(note, { isDrum: track.isDrum, drumNotes, splitPitch, voiceNotePitches: options.drumVoiceNotes });
      if (voice === undefined) {
        report.dropped.unmappedDrum += 1;
        continue;
      }
      const group = baseVoice(voice);
      const codes = voiceGroups.get(group);
      if (codes === undefined || codes.length === 0) {
        report.dropped.unmappedDrum += 1;
        continue;
      }
      hits.push({ startMs: note.startMs, group, codes, durationMs: note.durationMs, pitch: note.pitch ?? 0 });
    }
  }
  hits.sort((a, b) => a.startMs - b.startMs);

  /** 每个声音已击打的次数：对称键组内轮流（第 n 次用第 n mod 组长 的键），左右交替 */
  const strikes = new Map<string, number>();
  /** 每个声音上一次击打的时刻，用于合并同一次击打的重音 */
  const lastHitAt = new Map<string, number>();
  const candidates: Candidate[] = [];
  for (const hit of hits) {
    // 同一声音在和弦窗口内的重音（MIDI 力度叠层、多轨同拍）算同一次击打。必须在分配
    // 轮流键位之前合并：否则重音会占掉一个轮流位，把后续击打的左右相位错开；而且分到
    // 左右两个键后不再撞码，buildPresses 的同键去重也拦不住，变成双键齐击
    const last = lastHitAt.get(hit.group);
    if (last !== undefined && hit.startMs - last <= options.chordWindowMs) {
      report.merged += 1;
      continue;
    }
    lastHitAt.set(hit.group, hit.startMs);
    const count = strikes.get(hit.group) ?? 0;
    strikes.set(hit.group, count + 1);
    candidates.push({
      startMs: hit.startMs,
      code: hit.codes[count % hit.codes.length],
      order: hit.pitch,
      durationMs: hit.durationMs,
      folded: false,
      chordEligible: false,
    });
  }
  return candidates;
}

function resolveSplitPitch(tracks: Track[], profile: InstrumentProfile): number {
  const configured = profile.percussionMap?.splitPitch;
  if (typeof configured === 'number') return configured;
  const pitches = tracks
    .filter((track) => !track.isDrum)
    .flatMap((track) => track.notes)
    .flatMap((note) => (note.pitch === undefined ? [] : [note.pitch]));
  return pitches.length > 0 ? median(pitches) : DEFAULT_SPLIT_PITCH;
}

/** 和弦簇匹配（M6）：同时发声的音簇与乐器和弦键做音级集合（pitch class）Jaccard 匹配 */
function matchChord(pcs: Set<number>, chordKeys: { code: string; pcs: Set<number> }[]): string | undefined {
  if (pcs.size < 3) return undefined;
  let best: { code: string; score: number } | undefined;
  for (const key of chordKeys) {
    let inter = 0;
    for (const pc of key.pcs) if (pcs.has(pc)) inter += 1;
    const score = inter / (key.pcs.size + pcs.size - inter);
    if (score >= 0.75 && (!best || score > best.score)) best = { code: key.code, score };
  }
  return best?.code;
}

function buildPresses(
  candidates: Candidate[],
  profile: InstrumentProfile,
  options: AdaptOptions,
  sustain: boolean,
  report: AdaptReport,
): Press[] {
  const chordKeys = profile.rows
    .flatMap((row) => row.keys)
    .filter((key) => key.chord !== undefined)
    .map((key) => ({ code: key.code, pcs: new Set(key.chord!.map((p) => p % 12)) }));
  const chordEnabled = chordKeys.length > 0 && options.useChordKeys !== false;
  // 按音长时乐器 holdMs 只作最短按住兜底，holdMsOverride 只用于固定时长模式
  const baseHold = sustain ? profile.timing.holdMs : (options.holdMsOverride ?? profile.timing.holdMs);
  const sorted = [...candidates].sort((a, b) => a.startMs - b.startMs || b.order - a.order);
  const presses: Press[] = [];

  let index = 0;
  while (index < sorted.length) {
    const groupStart = sorted[index].startMs;
    let end = index;
    const physicalWindowMs = Math.min(Math.max(0, options.chordWindowMs), PHYSICAL_ONSET_EPSILON_MS);
    while (end < sorted.length && sorted[end].startMs - groupStart <= physicalWindowMs) end += 1;
    const group = sorted.slice(index, end).sort((a, b) => b.order - a.order);
    index = end;

    // Hybrid guitar/ukulele layouts have seven dedicated accompaniment keys on the
    // top row and fourteen ordinary melody notes below. Optimizer-generated melody
    // tracks are marked ineligible for chord collapse, so a C-E-G accompaniment can
    // become the physical C chord key without swallowing a simultaneous melody note.
    const chordGroup = group.filter((candidate) => candidate.chordEligible);
    const protectedSingles = group.filter((candidate) => !candidate.chordEligible);
    if (chordEnabled && chordGroup.length >= 3) {
      const pcs = new Set(chordGroup.map((candidate) => ((candidate.order % 12) + 12) % 12));
      if (pcs.size >= 3) {
        const chordCode = matchChord(pcs, chordKeys);
        if (chordCode !== undefined) {
          const selectedSingles: Candidate[] = [];
          for (const candidate of protectedSingles) {
            if (selectedSingles.some((item) => item.code === candidate.code)) {
              report.merged += 1;
              continue;
            }
            selectedSingles.push(candidate);
          }
          for (const candidate of [...chordGroup, ...selectedSingles]) {
            if (candidate.folded) report.folded += 1;
          }
          // One physical chord key represents the support notes; count the other
          // support notes as merged so hitRate remains bounded at 100%.
          report.played += 1 + selectedSingles.length;
          report.merged += chordGroup.length - 1;
          report.chordHits += 1;
          // Physical chord/accompaniment keys are trigger-like strums, not sustained
          // melodic keys. Keep this combined press as a short pulse even when the user
          // enables note-duration mode, otherwise the top-row accompaniment key can be
          // held for the full MIDI duration and interfere with following chord hits.
          const firstCapacity = Math.max(0, Math.max(1, options.maxPolyphony) - 1);
          const firstSingles = selectedSingles.slice(0, firstCapacity);
          presses.push({
            tMs: groupStart,
            codes: [chordCode, ...firstSingles.map((candidate) => candidate.code)],
            holdMs: baseHold,
          });
          const overflow = selectedSingles.slice(firstCapacity);
          const capacity = Math.max(1, options.maxPolyphony);
          for (let offset = 0, batch = 1; offset < overflow.length; offset += capacity, batch += 1) {
            const chunk = overflow.slice(offset, offset + capacity);
            presses.push({
              tMs: groupStart + batch * POLYPHONY_ROLL_MS,
              codes: chunk.map((candidate) => candidate.code),
              holdMs: baseHold,
            });
          }
          continue;
        }
        report.chordFallbacks += 1;
      }
    }

    const selected: Candidate[] = [];
    for (const candidate of group) {
      if (selected.some((s) => s.code === candidate.code)) {
        report.merged += 1;
        continue;
      }
      selected.push(candidate);
    }

    // Preserve dense same-key repeats in the adaptation timeline. Repeat safety belongs to
    // player-core, which can reschedule the later press without losing the musical event.
    // Dropping here made the note unrecoverable before any input backend was involved.
    const kept = selected;

    for (const candidate of kept) {
      if (candidate.folded) report.folded += 1;
    }
    report.played += kept.length;
    const capacity = Math.max(1, options.maxPolyphony);
    for (let offset = 0, batch = 0; offset < kept.length; offset += capacity, batch += 1) {
      const chunk = kept.slice(offset, offset + capacity);
      const longest = Math.max(...chunk.map((candidate) => candidate.durationMs));
      presses.push({
        tMs: groupStart + batch * POLYPHONY_ROLL_MS,
        codes: chunk.map((candidate) => candidate.code),
        holdMs: baseHold,
        ...(sustain && longest > baseHold ? { sustainMs: longest } : {}),
      });
    }
  }
  presses.sort((a, b) => a.tMs - b.tMs);
  return presses;
}
