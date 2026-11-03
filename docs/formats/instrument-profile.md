# Instrument profile format

An instrument profile is a JSON file that describes which keys an instrument has, the pitch (or voice) of each key, and the key timing parameters. Built-in instruments work out of the box, and you can also create, edit, import or export your own on the Instruments page. Custom profiles are stored in the app data directory as `instruments/<id>.json`.

## Top-level fields

| Field | Type | Description |
|---|---|---|
| `schemaVersion` | `1` | Always `1` |
| `id` | string | kebab-case (lowercase letters, digits, hyphens), globally unique. A custom instrument's `id` cannot match a built-in instrument |
| `name` | string | Display name; must contain at least one non-whitespace character |
| `kind` | `"pitched"` \| `"percussion"` | Pitched or percussion |
| `category` | `"lyre"` \| `"keyboard"` \| `"drum"` \| `"horn"` \| `"vocal"` \| `"custom"` | Instrument category; defaults to `"custom"`. `"keyboard"`, `"horn"` and `"vocal"` profiles can use note-length hold in the app. The "Note-length keys" and "Hold duration" options on the Play page apply to these three built-in categories and to all custom instruments; see "Timing" below |
| `status` | `"verified"` \| `"unverified"` | Whether it has been confirmed in the game |
| `rows` | array, 1–4 items | See "Rows and keys" below |
| `timing` | object | See "Timing" below |
| `percussionMap` | object, optional | Percussion instruments only; see "Percussion map" below |

## Rows and keys

`rows` is an array. Each item is one row of keys in the UI:

```jsonc
{
  "label": "High",
  "keys": [
    { "pitch": 72, "code": "KeyQ" }
  ]
}
```

- `label`: the row name, any string (for example "High", "Mid", "Drum").
- `keys`: the keys in this row, 1–12 of them. Each key has:
  - `code`: the physical key code, which must exist in [`shared/keycodes.json`](../../shared/keycodes.json) (for example `KeyQ`, `Digit1`, `Space`);
  - for pitched instruments (`kind = "pitched"`): each key must have `pitch` (a MIDI pitch number, 0–127, 60 = C4) and must not have `voice`;
  - for percussion instruments (`kind = "percussion"`): each key must have `voice` (a voice name such as `don` or `ka`) and must not have `pitch`.

## Timing

```jsonc
{ "holdMs": 30, "minRepeatGapMs": 40, "sustain": false }
```

| Field | Description | Range |
|---|---|---|
| `holdMs` | How long each key is held (milliseconds) | 1–1000 |
| `minRepeatGapMs` | Minimum gap between two presses of the same key (milliseconds). A later press closer than this is rescheduled to the nearest safe time | 0–1000 |
| `sustain` | Whether the instrument can sustain. When `true`, "Hold keys for MIDI note length" on the Play page is on by default, and the hold time is the larger of the note duration and `holdMs` | Default `false` |

All three values should be calibrated by measuring in the game. See the "Instrument calibration" section of the [development guide](../development.md).

Only set `sustain: true` for instruments that really keep sounding while a key is held. Built-in `"keyboard"`, `"horn"` and `"vocal"` profiles can expose note-length hold; lyres and drums normally ignore holding. The Play page also offers a "Hold keys for MIDI note length" switch (defaults to `sustain`, and can be changed per piece) and "Hold duration" (the fixed hold time when the switch is off, 10–4000 ms). These controls apply to custom instruments and to built-in keyboard / horn / vocal profiles.

## Percussion map

Only needed when `kind = "percussion"`:

```jsonc
{
  "drumNotes": { "36": "don", "38": "ka" },
  "splitPitch": "auto"
}
```

- `drumNotes`: maps MIDI drum note numbers (as numeric strings) to voices. It is used to convert notes on a drum track (MIDI channel 10) into key presses. Every voice referenced in the table must exist on some key in `rows`. The built-in drum instruments cover the full GM percussion range (35–81). A custom instrument's map can be edited freely. Note numbers outside the table are dropped as "unmapped".
- `splitPitch`: the pitch at which notes on non-drum tracks are split into voices. `"auto"` uses the median pitch of all notes on the selected track. You can also give a specific MIDI pitch number.

## Validation rules

These checks run when a profile is saved or imported. Any failure reports an error pointing at the specific field:

- `code` must be unique within an instrument and must exist in [`shared/keycodes.json`](../../shared/keycodes.json).
- Pitched instruments: each key must have `pitch` and must not have `voice`; `pitch` must be unique within an instrument.
- Percussion instruments: each key must have `voice` and must not have `pitch`; `voice` must be unique within an instrument; voices referenced in `percussionMap.drumNotes` must exist on some key.
- `id` must be lowercase kebab-case (regex `^[a-z0-9]+(-[a-z0-9]+)*$`).
- `rows` has 1–4 items, and each row's `keys` has 1–12 items.

## Full example: pitched instrument

A minimal two-row instrument (real built-in instruments have more keys; see "Built-in instruments" below):

```json
{
  "schemaVersion": 1,
  "id": "my-two-row-lyre",
  "name": "My Two-Row Lyre",
  "kind": "pitched",
  "category": "custom",
  "status": "unverified",
  "rows": [
    {
      "label": "High",
      "keys": [
        { "pitch": 72, "code": "KeyQ" },
        { "pitch": 74, "code": "KeyW" },
        { "pitch": 76, "code": "KeyE" }
      ]
    },
    {
      "label": "Mid",
      "keys": [
        { "pitch": 60, "code": "KeyA" },
        { "pitch": 62, "code": "KeyS" },
        { "pitch": 64, "code": "KeyD" }
      ]
    }
  ],
  "timing": { "holdMs": 30, "minRepeatGapMs": 40, "sustain": false }
}
```

## Full example: percussion instrument

```json
{
  "schemaVersion": 1,
  "id": "my-hand-drum",
  "name": "My Hand Drum",
  "kind": "percussion",
  "category": "custom",
  "status": "unverified",
  "rows": [
    {
      "label": "Drum",
      "keys": [
        { "voice": "don", "code": "KeyF" },
        { "voice": "ka", "code": "KeyJ" }
      ]
    }
  ],
  "timing": { "holdMs": 30, "minRepeatGapMs": 40, "sustain": false },
  "percussionMap": {
    "drumNotes": { "36": "don", "38": "ka" },
    "splitPitch": "auto"
  }
}
```

## Error example

A duplicate pitch within one instrument:

<!-- expected error: Duplicate pitch 60 -->
```json-error
{
  "schemaVersion": 1,
  "id": "broken-lyre",
  "name": "Broken profile example",
  "kind": "pitched",
  "status": "unverified",
  "rows": [
    {
      "label": "Row",
      "keys": [
        { "pitch": 60, "code": "KeyA" },
        { "pitch": 60, "code": "KeyS" }
      ]
    }
  ],
  "timing": { "holdMs": 30, "minRepeatGapMs": 40 }
}
```

## Built-in instruments

| id | Name | Kind | Category | Status | Keys and pitches |
|---|---|---|---|---|---|
| `windsong-lyre` | Windsong Lyre | Pitched | Lyre | Verified | High `Q W E R T Y U` = 72 74 76 77 79 81 83; Mid `A S D F G H J` = 60 62 64 65 67 69 71; Low `Z X C V B N M` = 48 50 52 53 55 57 59 |
| `floral-zither` | Floral Zither | Pitched | Lyre | Verified | Same keys and pitches as the Windsong Lyre |
| `vintage-lyre` | Vintage Lyre | Pitched | Lyre | Verified | Asymmetric 21-note grid: High `Q W E R T Y U` = 72 73 75 77 79 80 82; Mid `A S D F G H J` = 60 62 63 65 67 69 70; Low `Z X C V B N M` = 48 50 51 53 55 57 58. Tune against these exact sounding pitches, not one repeated pitch-class set |
| `vodyanitsa` | Vodyanitsa | Pitched | Vocal | Verified | Upper 14 keys: High `Q W E R T Y U` = 72 74 76 77 79 81 83; Mid `A S D F G H J` = 60 62 64 65 67 69 71. Sustains while held and is arranged as a sparse monophonic vocal line |
| `evening-horn` | Evening Horn | Pitched | Horn | Verified | Lower 14 keys: Mid `A S D F G H J` = 60 62 64 65 67 69 71; Low `Z X C V B N M` = 48 50 52 53 55 57 59. Sustains while held |
| `yuco-lyre` | Yuco Lyre | Pitched | Lyre | Verified | Chord guitar: the first row `Q W E R T Y U` are chord keys C, Dm, Em, F, G, Am, Bdim; the mid and low rows are single notes laid out like the lyre (checked in the game) |
| `lingering-echo` | Lingering Echo | Pitched | Lyre | Verified | Chord guitar, same layout as the Yuco Lyre (checked in the game) |
| `harmony-clavier` | Harmony Clavier | Pitched | Keyboard / Piano | Verified | Three rows, 21 keys, same layout as the Windsong Lyre (checked in the game) |
| `sprightly-lyre` | Sprightly Lyre | Pitched | Lyre | Verified | Three rows, 21 keys, same layout as the Windsong Lyre (checked in the game) |
| `festive-drum` | Festive Drum | Percussion | Drum | Verified | 2 keys: Don = `S`, Ka = `A` |
| `banquet-drum` | Banquet Drum | Percussion | Drum | Verified | 4 keys `A S K L` = Ka, Don, Don-2, Ka-2 |
| `juju-drum` | Juju Drum | Percussion | Drum | Verified | 8 keys, four voices (top row `Q W I O`, bottom row `A S K L`, keycaps B/T/S/R): bass drum `bass`, snare `snare`, hi-hat `hi-hat`, triplet `triplet`. Mirrored keys play the same voice in turn. GM mapping: bass drums → bass, snare / toms → snare, closed hi-hats → hi-hat, ride / crash cymbals → triplet (corrected after a retest on 2026-09-20; originally inferred from the keycap letters as Bass/Tom/Snare/Ride) |

All 12 built-in instruments have had their keys and sounds checked one by one in the game (including a retest after three on-the-spot key layout fixes). Recorded calibration of exact pitches is still to do; see "Calibration" below. Copied profiles and user-created instruments are marked "Unverified" by default. They work normally, but the keys or pitches may not match the game exactly. You can edit and calibrate them yourself without waiting for a software update.

`timing` uses the v23 real-input reliability floor: ordinary pitched/chord instruments use at least 60ms key holds (percussion remains 30ms), Vodyanitsa uses a 100ms attack floor, and Evening Horn uses 200ms. `minRepeatGapMs` remains profile-driven (80ms for the standard lyre family, 96ms for chord guitars/drums, 120ms for Vodyanitsa, and 220ms for Evening Horn). The Windows backend never sleeps. Pure chords are sent atomically; close same-key trigger repeats get their released window from the execution timeline before the next source onset. Requested musical downs are never silently filtered. Harmony Clavier, Vodyanitsa, and Evening Horn use MIDI note length by default because they sustain while held; lyres/chord guitars and drums use fixed pulses. If a target/device still misses presses, use the execution log and calibration workflow in the [development guide](../development.md).

## Calibration
