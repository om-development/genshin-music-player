import type { Score, ScoreSource, Track } from '@/core/model/score';
import type { DropCounts } from '@/core/model/timeline';

/** 音轨的展示信息：音符数、音域、首音时间 */
export interface TrackStats {
  count: number;
  minPitch: number;
  maxPitch: number;
  hasPitch: boolean;
  firstMs: number;
}

/** 没有音符的音轨返回 null；音域只统计有音高的音（敲击音符的 voice 没有 pitch） */
export function trackStats(track: Track): TrackStats | null {
  const notes = track.notes;
  if (notes.length === 0) return null;
  let minPitch = 127;
  let maxPitch = 0;
  for (const note of notes) {
    if (note.pitch === undefined) continue;
    minPitch = Math.min(minPitch, note.pitch);
    maxPitch = Math.max(maxPitch, note.pitch);
  }
  return { count: notes.length, minPitch, maxPitch, hasPitch: maxPitch >= minPitch, firstMs: notes[0].startMs };
}

/** 乐谱总时长：所有音符结束时间的最大值；空乐谱为 0 */
export function scoreDurationMs(score: Score): number {
  return score.tracks.reduce(
    (max, track) => track.notes.reduce((trackMax, note) => Math.max(trackMax, note.startMs + note.durationMs), max),
    0,
  );
}

/** m:ss（乐谱头部、音轨首音时间用） */
export function formatTimeShort(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

const SOURCE_LABELS: Record<ScoreSource, string> = {
  midi: 'MIDI',
  keyscore: 'Keyboard score',
  jianpu: 'Numbered notation',
  json: 'JSON scores',
};

export function sourceLabel(source: ScoreSource): string {
  return SOURCE_LABELS[source];
}

/** 敲击音色的显示名（设计 01 第 4.7 节）：don 显示"咚"、ka 显示"咔"，含带序号变体，其他原样 */
export { voiceLabel } from '@/core/model/instrument';

export type TextFormat = 'keyscore' | 'jianpu';

/** 文本乐谱的格式猜测（设计 01 第 4.2 节）：去掉注释、指令和语法符号后，数字 0–7 占一半以上猜为简谱 */
export function guessTextFormat(text: string): TextFormat {
  const cleaned = text
    .replace(/@[\w]+=[^\s]+/g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/[\s|\-()[\]{}.:#b',_]/g, '');
  if (cleaned.length === 0) return 'keyscore';
  let digits = 0;
  for (const ch of cleaned) if (ch >= '0' && ch <= '7') digits += 1;
  return digits >= cleaned.length / 2 ? 'jianpu' : 'keyscore';
}

/** "1:23.4" 或 "90"（按秒）→ 毫秒，四舍五入并夹到 [0, maxMs]；无法解析时返回 null */
export function parseTimeInput(text: string, maxMs: number): number | null {
  const trimmed = text.trim();
  const match = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(trimmed);
  const asSeconds = /^\d+(\.\d+)?$/.exec(trimmed);
  if (!match && !asSeconds) return null;
  const seconds = match ? Number(match[1]) * 60 + Number(match[2]) : Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(Math.round(seconds * 1000), maxMs);
}

/** 命中率的文字颜色，≥ 95% 绿色、≥ 80% 琥珀色、其余红色（设计 01 第 4.4 节） */
export function rateTextClass(rate: number): string {
  if (rate >= 0.95) return 'text-emerald-600 dark:text-emerald-500';
  if (rate >= 0.8) return 'text-amber-600 dark:text-amber-500';
  return 'text-red-600 dark:text-red-500';
}

/** 命中率进度条的填充颜色，规则同 rateTextClass */
export function rateBgClass(rate: number): string {
  if (rate >= 0.95) return 'bg-emerald-500';
  if (rate >= 0.8) return 'bg-amber-500';
  return 'bg-red-500';
}

/** 适配结果里丢弃明细的说明与建议（设计 01 第 4.6 节的表） */
export interface DroppedItemInfo {
  key: keyof DropCounts;
  label: string;
  tooltip: string;
}

export const DROPPED_ITEMS: readonly DroppedItemInfo[] = [
  {
    key: 'blackKey',
    label: 'Black keys',
    tooltip: 'The instrument does not have this note. Try “Restore auto recommendation”, adjust the transpose, or switch to “Nearest note”.',
  },
  { key: 'outOfRange', label: 'Out of range', tooltip: 'Outside the instrument’s range. Adjust the octave or switch to “Fold by octave”.' },
  { key: 'polyphony', label: 'Polyphony exceeded', tooltip: 'More notes at the same moment than the polyphony limit. Raise the limit under “Advanced”.' },
  {
    key: 'tooDense',
    label: 'Too dense',
    tooltip: 'The same key is pressed again too quickly. Lower the speed or check the minimum repeat gap in the instrument profile.',
  },
  {
    key: 'unmappedDrum',
    label: 'Unmapped',
    tooltip: 'A percussion voice has no matching key, or a pitched instrument received percussion notes. Use a percussion instrument or edit the percussion map in the instrument profile.',
  },
];

export interface PitchCount {
  pitch: number;
  count: number;
}

/** 勾选音轨的源音高直方图：按音高升序返回，数量为 0 的音高天然不出现 */
export function pitchHistogram(score: Score, checkedIds: readonly string[]): PitchCount[] {
  const counts = new Map<number, number>();
  for (const track of score.tracks) {
    if (!checkedIds.includes(track.id)) continue;
    for (const note of track.notes) {
      if (note.pitch === undefined) continue;
      counts.set(note.pitch, (counts.get(note.pitch) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([pitch, count]) => ({ pitch, count }))
    .sort((a, b) => a.pitch - b.pitch);
}
