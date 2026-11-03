# Audio to Genshin MIDI

The Audio-to-MIDI page is a native Genshin Music Suite feature. It no longer sends the user into the Genshin Music Nightly / Specy MIDI importer.

## Native workflow

1. Open **Audio to MIDI**.
2. Choose an audio file you have the right to process.
3. Choose the target Genshin instrument.
4. Choose the transcription quality.
5. Run **Analyze & Convert**.
6. Compare the generated **Melody**, **Balanced**, and **Rich** arrangements.
7. Save the chosen result to Library, open it directly in Player, or optionally open it in Composer for manual editing.

## Instrument support

The optimizer reads the real selected instrument profile. It does not assume one fixed lyre scale.

Current acceptance targets include:

- Windsong Lyre: 3 rows × 7 keys = 21 playable notes.
- Two-row profile: 2 rows × 7 keys = 14 playable notes.
- Future pitched custom instruments using the same profile schema.

The optimizer uses the profile's playable pitches, row layout and minimum repeat gap.

## Arrangement modes

### Melody

Prioritizes the recognizable lead line, lowers polyphony, and removes most accompaniment.

### Balanced

Targets the best compromise between melody, important harmony and Genshin playability.

### Rich

Keeps more harmony and texture while still respecting the selected instrument.

## Current transcription engine

The native host currently includes **Basic Pitch (Fast Offline)** as the first local engine. The model JSON and weight shard are bundled in the host assets and audio is processed locally.

The final quality plan adds:

- MuScriptor for strong multi-instrument transcription.
- Transkun V2 for piano-specialized transcription.
- Optional source separation.
- Multi-engine fusion.

The UI must never silently call a Basic Pitch run “Best Quality.” If the requested quality model is not installed, the app reports the actual engine used.

## Genshin optimization

For each conversion the current optimizer evaluates:

- transpose from -12 through +12 semitones;
- octave-equivalent relocation;
- unsupported-pitch substitution;
- melody importance;
- harmony importance;
- polyphony limits by mode;
- instrument minimum repeat gap;
- playability and retention metrics.

It generates 25 transpose candidates for each of Melody / Balanced / Rich, for 75 evaluated arrangements per conversion.

## Privacy

The Fast Offline path does not upload the selected audio. Large optional quality models added in later phases must also be explicitly installed and must not silently upload user audio.

## Copyright

Only process audio that you own, are licensed to use, or know to be in the public domain. Converting a recording to MIDI does not remove copyright obligations for the source material.
