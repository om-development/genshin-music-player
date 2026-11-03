# Numbered notation syntax

Numbered notation (jianpu) text describes only pitch and rhythm, independent of the target instrument. After import it goes straight into the adaptation step, which maps the pitches onto the keys of a specific instrument. There is no single standard for jianpu in the community, so this project uses the syntax below.

## Scale degrees and rests

`1`–`7` are the major-scale degrees of the current key, each taking 1 beat by default. `0` is a rest, also 1 beat by default:

```jianpu
1 2 3 4 5 6 7
```

```jianpu
1 1 5 5 | 6 6 5 - | 4 4 3 3 | 2 2 1 -
```

## Accidentals and octaves

Sharp `#` and flat `b` go **before** the digit. `'` raises an octave and `,` lowers an octave; they go **after** the digit and can be stacked:

```jianpu
#4 b7 1' 1'' 1, 1,,
```

## Durations: underline, dot, dash

- `_` halves the duration. It can be stacked (`__` is 1/4 of the original duration).
- `.` is a dot; the duration becomes 1.5 times the original.
- `-` extends the previous note (or chord) by 1 beat.

```jianpu
1_ 2__ 3. 4
```

```jianpu
1 - - 2
```

## Chords

Notes inside square brackets `[]` sound together. Duration marks (`_`, `.`) go after the `]`, while the pitches themselves can still carry octave marks:

```jianpu
[135] [1 3 5']_
```

## Triplets

Notes inside curly braces `{}` each have their duration multiplied by 2/3:

```jianpu
{1 2 3} 4
```

## Directives

| Directive | Effect | Default |
|---|---|---|
| `@bpm=100` | Tempo | `90` |
| `@key=D` (also written `1=D`; accidentals such as `bB` and `F#` are supported) | Key signature: the note name that `1` stands for | `C` |
| `@octave=4` | The octave of a `1` with no octave mark | `4` (so `1` = C4) |
| `@track=RightHand` | Starts a new track whose time begins at 0. At the very start of the text it only renames the default track | Without it, all notes are on a single track |

```jianpu
@bpm=120 @key=D
1 2 3 4 5 6 7
```

```jianpu
@track=RightHand
1 2 3
@track=LeftHand
1, 2, 3,
```

## Bar lines and comments

`|` is decorative and ignored by the parser. `//` starts a comment that runs to the end of the line:

```jianpu
1 2 | 3 4 // this is a comment
5 6 7 1'
```

## Full examples

The first phrases of "Twinkle, Twinkle, Little Star" in C major at 90 beats per minute (omitting `@bpm` gives the same tempo):

```jianpu
1 1 5 5 | 6 6 5 - | 4 4 3 3 | 2 2 1 -
5 5 4 4 | 3 3 2 - | 5 5 4 4 | 3 3 2 -
```

Moved to D major, with an octave mark and a closing chord:

```jianpu
@key=D @bpm=100
1 2 3 4 | 5 6 7 1'
[1 3 5]_
```

## Error examples

An unrecognized symbol:

```jianpu-error
// expected error: Unrecognized symbol “x”
1 x
```

Triplets cannot be nested, and must be closed:

```jianpu-error
// expected error: Nested triplets are not supported
{1 {2}}
```

```jianpu-error
// expected error: Triplet is not closed
1
{1 2
```

A chord that is not closed:

```jianpu-error
// expected error: Chord is not closed
[1 3
```

Durations cannot be written inside a chord; put them after the `]`:

```jianpu-error
// expected error: Durations cannot be written inside a chord
[1_ 3]
```

A chord cannot be empty:

```jianpu-error
// expected error: A chord cannot be empty
[]
```

A chord cannot contain a rest:

```jianpu-error
// expected error: A chord cannot contain a rest
[1 0]
```

A rest cannot have accidentals or octave marks:

```jianpu-error
// expected error: A rest cannot have accidentals or octave marks
#0
```

An accidental must be followed by a digit from 1 to 7:

```jianpu-error
// expected error: An accidental must be followed by a digit from 1 to 7
#x
```

A directive with a bad format or value:

```jianpu-error
// expected error: Invalid key signature
@key=H
1
```

```jianpu-error
// expected error: @octave must be an integer from -1 to 8
@octave=9
1
```

A pitch outside the MIDI pitch range (0–127):

```jianpu-error
// expected error: Pitch is outside the MIDI range
@octave=8
7'''
```

## Import notes

Numbered notation text has no "source instrument". After pasting or importing it, you can choose a target instrument directly and go on to adaptation. When parsing fails, the import dialog shows the line and column of the error, the original line, and a `^` marker pointing at the error position.
