# Phase 13 Quality Model Setup

The host app keeps **Fast Offline** self-contained with Spotify Basic Pitch. The stronger engines are intentionally external so large weights are not hidden inside the installer and their licenses stay explicit.

## Best Quality stack

- **MuScriptor Large**: primary full-mix multi-instrument transcription.
- **Transkun V2**: direct piano-specialist vote.
- **Demucs `htdemucs_6s` -> piano stem -> Transkun V2**: separated piano-specialist vote.
- **Basic Pitch**: independent lightweight vote/fallback.
- The host fuses results, cleans notes, then runs the Genshin-specific 300-candidate optimizer.

## Required one-time setup for MuScriptor

### Easiest Windows path

Double-click `HUGGINGFACE-LOGIN.cmd` in the project root. The helper:

1. prefers a future bundled `tools\uv\uvx.exe`, otherwise uses `uvx` from `PATH`;
2. checks `uvx hf auth whoami` first and exits immediately when login already works;
3. opens the MuScriptor Large model page and Hugging Face token page only when login is missing;
4. runs `uvx hf auth login`;
5. verifies the account with `uvx hf auth whoami`.

The app now also verifies `whoami` rather than trusting only a token-file path, so Diagnostics can show the actual logged-in username when available.

### Manual equivalent

1. Install `uv`/`uvx` if it is not already available.
2. On Hugging Face, accept the MuScriptor model license for the model size you intend to use.
3. Run `uvx hf auth login`.
4. Verify with `uvx hf auth whoami`.

MuScriptor source code is MIT. Its model weights are CC BY-NC 4.0 and therefore non-commercial. They are not bundled by this project.

On Windows, the runner automatically requests the CUDA PyTorch backend when NVIDIA is detected. If CUDA cannot start, the failure is shown and the result is never falsely labelled Best Quality.

## Explicit download consent

Quality, Best Quality, and Piano modes require the in-app checkbox:

> Allow external quality-model bootstrap/downloads for this session.

Nothing from the external quality stack is launched until the user checks it. First use can be large because Python packages and model weights may need to be downloaded and cached.

## Source separation

The uvx fallback is pinned to `demucs-infer==4.4.0` and uses the six-source `htdemucs_6s` model. MuScriptor and Transkun uvx fallbacks are likewise pinned to the verified `muscriptor==0.4.0` and `transkun==2.0.1` packages. Transkun 2.0.1 still imports the legacy `pkg_resources` module, which was removed from Setuptools 82+, so its uvx runtime also pins `setuptools==80.9.0` until Transkun migrates upstream. A user-installed direct CLI remains usable when present. The separated piano stem is only a secondary vote; it never blindly replaces the full-mix MuScriptor result.

## Degradation behavior

If a requested external engine cannot run:

- conversion can continue with the strongest engines that did complete;
- the UI reports the actual quality level and warnings;
- missing models are never reported as Best Quality.

Fast Offline remains available without Python, uvx, Hugging Face, Transkun, or Demucs.
