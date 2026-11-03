# Licenses and third-party source

## Desktop application

The desktop application is distributed under the repository-level `LICENSE`. The project is based in part on the MIT-licensed `LanceLRQ/genshin-music-player` project; the applicable MIT notice is preserved in `LICENSE`.

## Embedded Specy Composer

The embedded Composer / Practice / Visualizer component is based on `Specy/genshin-music` version `v7.15.0`, commit `d41f8a703955ba4ed1e1c4450407080bb3ae364f`, licensed under AGPL-3.0.

The public source package includes the pinned build-relevant source under `.upstreams/specy/`, including its original `LICENSE`. Local integration changes are applied by `scripts/build-composer.mjs`. Generated assets are stored under `bundled/composer/`.

The vendored upstream tree excludes upstream-only test suites and development-assistant metadata that are not required to build or modify the embedded component.

## Spotify Basic Pitch

The host application uses `@spotify/basic-pitch` for its local/offline transcription path. Basic Pitch is licensed under Apache License 2.0. The embedded Specy component also contains its own Basic Pitch integration and bundled model assets.

## Optional external tools

MuScriptor, Transkun, and Demucs-related workflows are optional external integrations. Their code/model licenses are controlled by their respective upstream projects; those external engines and model weights are not bundled into this repository unless explicitly stated by their own package metadata.

## Dependency licenses

Rust and JavaScript dependencies retain their own licenses. Dependency names and versions are declared in `Cargo.toml`, `package.json`, and the vendored third-party package metadata. See `THIRD-PARTY-NOTICES.md` for provenance and attribution details.
