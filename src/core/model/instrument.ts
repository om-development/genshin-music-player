import { z } from 'zod';
import { isKnownKeyCode } from './keycodes';

export const INSTRUMENT_FILE_VERSION = 1;

/** Instrument categories. Keyboard, horn and vocal profiles may use note-length hold; custom remains the compatibility default. */
export const INSTRUMENT_CATEGORIES = ['lyre', 'keyboard', 'drum', 'horn', 'vocal', 'custom'] as const;
export type InstrumentCategory = (typeof INSTRUMENT_CATEGORIES)[number];

export const INSTRUMENT_CATEGORY_LABELS: Readonly<Record<InstrumentCategory, string>> = {
  lyre: 'Lyre',
  keyboard: 'Keyboard / Piano',
  drum: 'Drum',
  horn: 'Horn',
  vocal: 'Vocal',
  custom: 'Custom',
};

export const InstrumentKeySchema = z.object(
  {
    code: z.string({ message: 'Key code must be text' }).min(1, 'Key code cannot be empty'),
    pitch: z
      .number({ message: 'Pitch must be a number' })
      .int('Pitch must be an integer')
      .min(0, 'Pitch cannot be less than 0')
      .max(127, 'Pitch cannot be greater than 127')
      .optional(),
    /** 和弦键：构成音 MIDI 音高（升序、≥2 音）；与 pitch 二选一 */
    chord: z
      .array(
        z.number({ message: 'Chord notes must be numbers' }).int('Chord notes must be integers').min(0).max(127),
        { message: 'Chord must be an array' },
      )
      .min(2, 'A chord needs at least 2 notes')
      .max(7, 'A chord can have at most 7 notes')
      .optional(),
    /** 和弦键的显示名，如 "C"、"Dm" */
    label: z.string({ message: 'Chord name must be text' }).min(1, 'Chord name cannot be empty').optional(),
    voice: z.string({ message: 'Voice must be text' }).min(1, 'Voice cannot be empty').optional(),
  },
  { message: 'Key entry must be an object' },
);

export const InstrumentRowSchema = z.object(
  {
    label: z.string({ message: 'Row name must be text' }),
    keys: z
      .array(InstrumentKeySchema, { message: 'Keys must be an array' })
      .min(1, 'Each row needs at least 1 key')
      .max(12, 'Each row can have at most 12 keys'),
  },
  { message: 'Row must be an object' },
);

export const InstrumentTimingSchema = z.object(
  {
    holdMs: z
      .number({ message: 'Hold time must be a number' })
      .int('Hold time must be an integer')
      .min(1, 'Hold time must be at least 1ms')
      .max(1000, 'Hold time cannot exceed 1000ms'),
    minRepeatGapMs: z
      .number({ message: 'Minimum repeat gap must be a number' })
      .int('Minimum repeat gap must be an integer')
      .min(0, 'Minimum repeat gap cannot be less than 0')
      .max(1000, 'Minimum repeat gap cannot exceed 1000ms'),
    sustain: z.boolean({ message: 'Sustain must be true or false' }).default(false),
  },
  { message: 'Timing must be an object' },
);

/** 规范化鼓映射键：'036' → '36'，与演奏适配时的 String(pitch) 查找保持一致；规范化后重复时后出现的覆盖先出现的 */
function canonicalizeDrumNotes(notes: Record<string, string>): Record<string, string> {
  const canonical: Record<string, string> = {};
  for (const [note, voice] of Object.entries(notes)) canonical[String(Number(note))] = voice;
  return canonical;
}

export const PercussionMapSchema = z.object(
  {
    drumNotes: z
      .record(
        z.string().regex(/^\d{1,3}$/, 'MIDI note number must be 1–3 digits'),
        z.string({ message: 'Voice must be text' }).min(1, 'Voice cannot be empty'),
      )
      .transform(canonicalizeDrumNotes),
    splitPitch: z.union(
      [
        z.literal('auto'),
        z
          .number({ message: 'Split pitch must be a number' })
          .int('Split pitch must be an integer')
          .min(0, 'Split pitch cannot be less than 0')
          .max(127, 'Split pitch cannot be greater than 127'),
      ],
      { message: 'Split pitch must be auto or an integer from 0 to 127' },
    ),
  },
  { message: 'Percussion map must be an object' },
);

export const InstrumentProfileSchema = z
  .object(
    {
      schemaVersion: z.literal(INSTRUMENT_FILE_VERSION, { message: `Instrument profile version must be ${INSTRUMENT_FILE_VERSION}` }),
      id: z.string({ message: 'ID must be text' }).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'id may only contain lowercase letters, digits and hyphens'),
      name: z
        .string({ message: 'Name must be text' })
        .refine((name) => name.trim().length > 0, 'Name cannot be empty'),
      kind: z.enum(['pitched', 'percussion'], { message: 'Kind must be pitched or percussion' }),
      category: z
        .enum(INSTRUMENT_CATEGORIES, {
          message: 'Category must be one of lyre, keyboard, drum, horn, vocal or custom',
        })
        .default('custom'),
      status: z.enum(['verified', 'unverified'], { message: 'Status must be verified or unverified' }),
      rows: z
        .array(InstrumentRowSchema, { message: 'Rows must be an array' })
        .min(1, 'At least 1 row is required')
        .max(4, 'At most 4 rows are allowed'),
      timing: InstrumentTimingSchema,
      percussionMap: PercussionMapSchema.optional(),
    },
    { message: 'Instrument profile must be a JSON object' },
  )
  .superRefine((profile, ctx) => {
    const codes = new Set<string>();
    const pitches = new Set<number>();
    const voices = new Set<string>();
    const report = (path: PropertyKey[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message, input: profile });

    profile.rows.forEach((row, r) => {
      row.keys.forEach((key, k) => {
        const at = ['rows', r, 'keys', k];
        if (!isKnownKeyCode(key.code)) report([...at, 'code'], `Unknown key code “${key.code}”`);
        if (codes.has(key.code)) report([...at, 'code'], `Duplicate key code “${key.code}”`);
        codes.add(key.code);

        if (profile.kind === 'pitched') {
          if (key.voice !== undefined) report([...at, 'voice'], 'Keys on a pitched instrument cannot have a voice');
          const hasPitch = key.pitch !== undefined;
          const hasChord = key.chord !== undefined;
          if (hasPitch && hasChord) report([...at, 'chord'], 'A key can have either pitch or chord, not both');
          else if (!hasPitch && !hasChord) report([...at, 'pitch'], 'Keys on a pitched instrument need a pitch or a chord');
          else if (hasPitch) {
            if (pitches.has(key.pitch!)) report([...at, 'pitch'], `Duplicate pitch ${key.pitch}`);
            else pitches.add(key.pitch!);
          } else {
            if (key.label === undefined) report([...at, 'label'], 'Chord keys need a label (chord name)');
            const notes = key.chord!;
            for (let i = 1; i < notes.length; i++) {
              if (notes[i] <= notes[i - 1]) {
                report([...at, 'chord'], 'Chord notes must be strictly ascending with no duplicates');
                break;
              }
            }
          }
        } else {
          if (key.pitch !== undefined) report([...at, 'pitch'], 'Keys on a percussion instrument cannot have a pitch');
          if (key.chord !== undefined) report([...at, 'chord'], 'Keys on a percussion instrument cannot have a chord');
          if (key.voice === undefined) report([...at, 'voice'], 'Keys on a percussion instrument need a voice');
          else if (voices.has(key.voice)) report([...at, 'voice'], `Duplicate voice “${key.voice}”`);
          else voices.add(key.voice);
        }
      });
    });

    // 只有和弦键的音高类乐器无法建立音高→键位映射，适配时会抛错，必须在校验阶段拦下
    if (profile.kind === 'pitched' && pitches.size === 0) {
      report(['rows'], 'A pitched instrument needs at least 1 single-pitch key');
    }

    if (profile.kind === 'percussion' && profile.percussionMap) {
      for (const [note, voice] of Object.entries(profile.percussionMap.drumNotes)) {
        // record 的键校验失败时 zod 只给出笼统的 "Invalid key in record"，所以范围检查放在这里以便给出明确提示
        if (Number(note) > 127) report(['percussionMap', 'drumNotes', note], 'MIDI note number cannot be greater than 127');
        if (!voices.has(voice)) report(['percussionMap', 'drumNotes', note], `Voice “${voice}” does not exist in the key layout`);
      }
    }
  });

export type InstrumentKey = z.infer<typeof InstrumentKeySchema>;
export type InstrumentProfile = z.infer<typeof InstrumentProfileSchema>;

/** 多音色鼓的标准音色中文名（键帽字母 B/T/S/R 来自游戏界面，声音语义为实测结论） */
const DRUM_VOICE_LABELS: Readonly<Record<string, string>> = {
  bass: 'Bass drum',
  snare: 'Snare',
  'hi-hat': 'Hi-hat',
  triplet: 'Triplet',
};

/** 敲击音色的显示名：don → 咚、ka → 咔、标准鼓音色 → 中文名（含 -2 等带序号的变体），其余原样 */
export function voiceLabel(voice: string): string {
  const match = /^(don|ka)(?:-(\d+))?$/.exec(voice);
  if (match) {
    const base = match[1] === 'don' ? 'Don' : 'Ka';
    return match[2] ? `${base}-${match[2]}` : base;
  }
  const suffix = /-\d+$/.exec(voice);
  const base = suffix ? voice.slice(0, suffix.index) : voice;
  const label = DRUM_VOICE_LABELS[base];
  if (label === undefined) return voice;
  return suffix ? `${label}-${suffix[0].slice(1)}` : label;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

/** 校验乐器配置；错误格式为「字段路径：说明」（schema 层与业务层都已是中文） */
export function validateInstrumentProfile(data: unknown): ValidationResult<InstrumentProfile> {
  const result = InstrumentProfileSchema.safeParse(data);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
      return `${path}: ${issue.message}`;
    }),
  };
}
