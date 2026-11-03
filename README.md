# Genshin Music Player v27.3.1

A Windows desktop music player and MIDI arranger for Genshin Impact-style instruments. The app can import MIDI and text scores, adapt notes to multiple in-game instrument layouts, preview arrangements, and dispatch keyboard input to supported playback targets such as native Genshin, GeForce NOW, and Brave.

## Highlights

- MIDI import, track selection, adaptation, transposition, range handling, and polyphony control.
- Multiple instrument layouts including 21-key lyres, 14-key horn layouts, keyboard/sustain profiles, and chord-hybrid profiles.
- Native Composer integration bundled with the app.
- Audio-to-MIDI workflow with local Basic Pitch fallback and optional external quality workflows.
- Library and repository support for organizing songs and instrument profiles.
- Foreground-target guard so keyboard input is sent only to the selected target.
- Windows keyboard-input preflight to protect playback from known Vietnamese input-method conflicts.
- Execution logging and diagnostics for troubleshooting playback timing and target detection.

## Windows input requirement

For reliable keyboard delivery, use **ENG** input while playing and fully exit Vietnamese input tools such as **UniKey, EVKey, OpenKey, GoTiengViet, or VietKey**. v27.3 checks the active playback environment before starting/resuming input and blocks known unsafe configurations.

The check is intentionally outside the scheduler and does not alter MIDI timing. If the selected target is not currently foreground, the app avoids describing the GMS window's keyboard layout as if it belonged to the target; process-based input-tool detection still remains active.

## Requirements

### Running a prebuilt release

- Windows 10/11 x64.
- Microsoft Edge WebView2 Runtime (normally already present on Windows 11 and current Windows 10 installations).

### Building from source

- Node.js 24.18.0 or newer.
- pnpm 11.15 or compatible.
- Rust stable toolchain compatible with the version declared in `Cargo.toml`.
- Windows SDK / Visual Studio C++ Build Tools required by Tauri on Windows.

## Build

Install frontend dependencies:

```powershell
pnpm install
```

Build the frontend:

```powershell
pnpm build
```

Build the Windows desktop app:

```powershell
pnpm tauri build --bundles nsis
```

The installer is written under `target/release/bundle/nsis/`. The raw application executable is produced under `target/release/`, but it is not a standalone portable package because the app also uses bundled runtime resources such as `composer/`. For distribution, use the NSIS installer or the portable ZIP produced by the release script/workflow, and keep the full portable folder together.

The repository also includes `.github/workflows/release-windows.yml`. Pushing a version tag such as `v27.3.1` builds both the NSIS installer and a portable Windows ZIP and attaches them to a GitHub Release.

## Development

Run the Tauri development app:

```powershell
pnpm tauri dev
```

The embedded Composer is included under `bundled/composer`. Its pinned upstream source is kept under `.upstreams/specy` and the local integration is rebuilt by `pnpm build:composer` before both development and release builds. The release configuration runs this step before packaging and validates the in-place MIDI handoff so a stale Composer bundle cannot silently ship. The vendored upstream tree intentionally omits upstream-only test suites and development-assistant files; the application source and build-relevant Composer source remain present.

## Main project layout

- `src/` — React/TypeScript frontend and music-arrangement logic.
- `src-tauri/` — Tauri desktop backend, storage, repositories, audio services, and app commands.
- `crates/player-core/` — playback timeline, keyboard output, target guard, and scheduling core.
- `shared/instruments/` — built-in instrument definitions.
- `bundled/composer/` — generated embedded Composer web assets, refreshed by `pnpm build:composer` before Tauri dev/build.
- `.upstreams/specy/` — pinned build-relevant source for the embedded Composer component.
- `docs/` — architecture, formats, and user/developer documentation.

## Audio-to-MIDI

The app includes a local Basic Pitch path and can integrate optional quality workflows. See:

- `docs/guides/audio-to-midi.md`
- `docs/online-transcription.md`
- `docs/quality-model-setup.md`

Some external transcription services can be unavailable or rate-limited. The app labels degradation/fallback behavior instead of silently presenting a lower-quality path as the requested quality mode.

## Data and logs

Application settings, library data, and execution logs are stored in the platform application-data directory. On Windows this is under the app-specific directory inside `%APPDATA%`.

Execution logging can be disabled from Settings. Diagnostics in the app show target state, keyboard-input environment, runtime information, and related status information.

## Third-party software

This repository contains bundled third-party Composer assets and other dependencies. See `THIRD-PARTY-NOTICES.md`, `docs/licenses.md`, and the individual dependency licenses for details.

## License

The project is distributed under the license in `LICENSE`. Third-party components remain subject to their own licenses.
