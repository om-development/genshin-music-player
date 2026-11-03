# Online-first Audio-to-Genshin transcription

## Recommended: MuScriptor Online

The Audio to MIDI page now defaults to the hosted MuScriptor service at `https://muscriptor.kyutai.org/transcribe`. The desktop backend uploads the selected audio as multipart form data, consumes the server's SSE progress stream, receives the final MIDI from the `transcription_complete` event, and sends that MIDI through the existing cleanup, fusion, and Genshin optimizer pipeline.

The UI requires per-session upload consent. If the online request fails, the result is visibly downgraded to Fast Offline rather than being mislabeled.

## Piano Web: Transkun

`https://transkun-web.vercel.app/` is a client-side piano transcription application. It does not expose a public server transcription API: the browser downloads ONNX model data and runs inference locally. For that reason Genshin Music Suite treats it as a companion workflow:

1. Select the same piano audio in Transkun Web.
2. Transcribe and download the MIDI.
3. Click **Import Transkun MIDI** in Audio to MIDI.
4. Genshin Music Suite cleans and optimizes that MIDI for the selected instrument profile.

## Fast Offline

Basic Pitch remains available without network access.

## Advanced Local

The previous MuScriptor + Transkun + Demucs Python stack remains available under **Advanced Local** for users with suitable GPU/runtime support. It is no longer the default path.
