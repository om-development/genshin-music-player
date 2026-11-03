# Changelog

## 27.3.1

- Fixed the embedded Composer iframe opening the Home route instead of the Composer route.
- Fixed MIDI handoff from Audio-to-MIDI results and Library songs by keeping the transferred File in the live Composer page instead of reloading and losing its in-memory state.
- Release builds now rebuild the pinned Composer before packaging and fail if the generated bundle is missing the in-place MIDI import bridge or contains the stale hard-reload handoff.
- Kept the v27.3 playback scheduler, timeline, and input-environment protection unchanged.

## 27.3.0

- Final Windows input-environment protection for reliable playback.
- Blocks playback when a Vietnamese keyboard layout or known Vietnamese input tool is detected on the active target.
- Prevents the GMS window's keyboard layout from being misreported as the playback target layout.
- Keeps the validated playback scheduler and timeline behavior unchanged.
- Includes the bundled Composer, Audio-to-MIDI workflow, library, diagnostics, and supported instrument profiles in the final source package.
