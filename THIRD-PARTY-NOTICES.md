# Third-party notices

Genshin Music Player includes or depends on third-party software. Their original licenses and copyright terms continue to apply.

## LanceLRQ/genshin-music-player

- Repository: https://github.com/LanceLRQ/genshin-music-player
- License: MIT
- Role: architectural/source base for the desktop player.

The repository-level `LICENSE` preserves the applicable MIT notice for the base project.

## Specy/genshin-music

- Repository: https://github.com/Specy/genshin-music
- Version: `v7.15.0`
- Commit: `d41f8a703955ba4ed1e1c4450407080bb3ae364f`
- License: GNU Affero General Public License v3.0
- Role: embedded local Composer / Practice / Visualizer component.

The pinned build-relevant upstream source is included under `.upstreams/specy/`, including its `LICENSE`. Local integration changes are applied by `scripts/build-composer.mjs`; the generated local web assets are stored under `bundled/composer/`.

The public source package intentionally omits upstream-only test suites and development-assistant metadata that are not required to build or modify the embedded component.

## Spotify Basic Pitch

- Package: `@spotify/basic-pitch`
- License: Apache License 2.0
- Role: local/offline pitch transcription path used by Audio-to-MIDI.

## MuScriptor

- Repository: https://github.com/muscriptor/muscriptor
- Code license: MIT
- Model weights: CC BY-NC 4.0
- Role: optional external transcription workflow. MuScriptor code and model weights are not bundled in this repository.

## Transkun

- Repository: https://github.com/thevoidmain/transkun
- License: MIT
- Role: optional external piano transcription workflow. It is not bundled into the application.

## Demucs / demucs-infer

- Role: optional external source-separation workflow.
- The application does not bundle the separation model weights.

## Package dependencies

Rust and JavaScript dependencies retain their own licenses. See `Cargo.toml`, `package.json`, and `docs/licenses.md` for the declared dependency set and additional notes.
