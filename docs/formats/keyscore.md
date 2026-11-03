# Keyboard score syntax

A keyboard score is an extension of the "letter score" notation common in the community. Each letter or digit maps to one physical key on the instrument (by QWERTY position). The parser first resolves keys to pitches or voices using the "source instrument", then adapts the result to the target instrument for playback.

## Basic notes

A letter or digit is one note and takes one "step" (1/2 beat by default, see "Directives" below). Letters are case-insensitive.

```keyscore
Q W E R T Y U
```

Several letters written together play in order, one step each:

```keyscore
QWERTYU
```

## Chords

Parentheses `()` or square brackets `[]` group several notes into a chord. The whole chord takes one step:

```keyscore
(QE) [AD]
```

Spaces inside a chord are ignored:

```keyscore
(Q E U)
```

## Sustain and rests

- `-` extends the previous note (or chord) by one step. On instruments that cannot sustain, it acts like a rest.
- `/` is a rest of one step.
- `|` is a bar line. It is decorative and ignored by the parser.

```keyscore
Q - W / E | R
```

## Explicit durations

Add `:` and a number or fraction after a note or chord to say how many steps it takes (the default is 1 step):

```keyscore
Q:2 W:1/2 E
```

```keyscore
(QE):2 W
```

## Directives

A directive is written `@name=value` and can appear anywhere in the text. It applies to everything after it (except `@instrument`):

| Directive | Effect | Default |
|---|---|---|
| `@bpm=120` | Tempo (beats per minute) | `90` |
| `@step=1/2` | How many beats each symbol takes; a fraction or decimal | `0.5` |
| `@instrument=windsong-lyre` | Source instrument id; **must come before the first note** | The instrument chosen in the import dialog, Windsong Lyre by default |

```keyscore
@bpm=100 @step=1/4
Q W E R
```

The source instrument decides what pitch (or voice) each letter plays. This score uses the Festive Drum as its source instrument, so `S` and `A` play percussion voices (Don/Ka) instead of pitches:

```keyscore
@instrument=festive-drum
S A S S A
```

## Spaces as rests

The import dialog has a "Treat spaces as rests" option. When it is off (the default), spaces are only separators and take no time. When it is on, every space takes one extra step. This is an import option, not a directive in the text, so all examples in this document assume the default (off).

## Comments

`//` starts a comment that runs to the end of the line:

```keyscore
Q W E // everything after this is a comment and does not affect parsing
R
```

## Full examples

A simple melody. The tempo and step are set at the start, with a chord and a sustained note in the middle:

```keyscore
@bpm=110 @step=1/2
Q W E (QW) - /
A S D F
```

A short melody with bar lines, played with the Windsong Lyre layout (bar lines are only for readability and do not affect timing):

```keyscore
@bpm=90 @instrument=windsong-lyre
A A D D | F F D - | S S A A | G G F -
```

## Error examples

The key does not exist on the source instrument. The source instrument defaults to the Windsong Lyre, whose keys are `QWERTYU` (high), `ASDFGHJ` (mid) and `ZXCVBNM` (low). Letters such as `K`, `I`, `O` and `P` are not included:

```keyscore-error
// expected error: has no key “K”
Q K
```

An unrecognized character (keyboard scores only understand letters, digits and the symbols listed above):

```keyscore-error
// expected error: Unrecognized character
Q %
```

A chord that is not closed with `)` or `]`:

```keyscore-error
// expected error: Chord is not closed
Q
(QE
```

A chord cannot be empty:

```keyscore-error
// expected error: A chord cannot be empty
()
```

`@instrument` must come before the first note. You cannot switch the source instrument midway:

```keyscore-error
// expected error: @instrument must come before the first note
Q @instrument=floral-zither
```

The specified source instrument cannot be found:

```keyscore-error
// expected error: not found
@instrument=no-such-instrument
Q
```

A directive with a bad format or an invalid value:

```keyscore-error
// expected error: @bpm must be a positive number
@bpm=0
Q
```

```keyscore-error
// expected error: Invalid @step
@step=x
Q
```

An invalid explicit duration (zero denominator, negative, or not a number/fraction):

```keyscore-error
// expected error: Invalid duration
Q:0
```

## Import options

These can be set in the "Open file" or "Paste keyboard score" dialog:

| Option | Description | Default |
|---|---|---|
| Source instrument | Uses `@instrument` from the text if present; otherwise uses the instrument chosen here | Windsong Lyre |
| BPM | Tempo used when there is no `@bpm` | `90` |
| Step | How many beats each symbol takes when there is no `@step`; choose 1/4, 1/2 or 1 beat | 1/2 beat |
| Treat spaces as rests | When off, spaces are only separators; when on, each space takes one step | Off |

When parsing fails, the dialog shows the line and column of the error, the original line, and a `^` marker pointing at the error position.

