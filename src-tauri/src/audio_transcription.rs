use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State, async_runtime};
use tempfile::TempDir;
use uuid::Uuid;

use crate::error::{AppError, AppErrorCode};

const MAX_MIDI_BYTES: usize = 32 * 1024 * 1024;
const POLL_MS: u64 = 150;
const ALLOWED_AUDIO_EXTENSIONS: &[&str] = &["wav", "mp3", "flac", "ogg", "m4a", "aac"];

const AUDIO_TRANSCRIPTION_LOG_EVENT: &str = "audio-transcription://log";
const MUSCRIPTOR_ONLINE_ENDPOINT: &str = "https://muscriptor.kyutai.org/transcribe";
const MAX_ONLINE_AUDIO_BYTES: usize = 256 * 1024 * 1024;
/// The hosted Kyutai demo is free but capacity-limited. HTTP 503 means the shared
/// transcription worker is busy, so retry with bounded backoff instead of immediately
/// degrading a Requested Quality run to Fast. The whole wait remains cancellable.
const MUSCRIPTOR_ONLINE_MAX_ATTEMPTS: usize = 10;
const MUSCRIPTOR_ONLINE_RETRY_DELAYS_SECS: [u64; 9] = [5, 10, 20, 30, 45, 60, 60, 60, 60];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioTranscriptionLogEvent {
    job_id: String,
    label: String,
    stream: String,
    message: String,
    elapsed_ms: u64,
}

fn emit_transcription_log<R: Runtime>(
    app: &AppHandle<R>,
    job_id: &str,
    label: &str,
    stream: &str,
    message: impl Into<String>,
    started: Instant,
) {
    let message = message.into();
    if message.trim().is_empty() {
        return;
    }
    let _ = app.emit(
        AUDIO_TRANSCRIPTION_LOG_EVENT,
        AudioTranscriptionLogEvent {
            job_id: job_id.to_string(),
            label: label.to_string(),
            stream: stream.to_string(),
            message,
            elapsed_ms: started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
        },
    );
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioModelCapabilities {
    pub uvx_available: bool,
    pub nvidia_available: bool,
    pub ffmpeg_available: bool,
    pub hf_token_present: bool,
    pub hf_authenticated: bool,
    pub hf_username: Option<String>,
    pub muscriptor_requires_license_acceptance: bool,
    pub muscriptor_available: bool,
    pub muscriptor_bootstrap_available: bool,
    pub transkun_available: bool,
    pub separator_available: bool,
    pub transkun_bootstrap_available: bool,
    pub separator_bootstrap_available: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ExternalEngine {
    MuscriptorMedium,
    MuscriptorLarge,
    Transkun,
    TranskunSeparated,
}

impl ExternalEngine {
    fn label(self) -> &'static str {
        match self {
            Self::MuscriptorMedium => "MuScriptor Medium",
            Self::MuscriptorLarge => "MuScriptor Large",
            Self::Transkun => "Transkun V2",
            Self::TranskunSeparated => "Demucs 6-stem + Transkun V2",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTranscriptionResult {
    pub engine: String,
    pub engine_label: String,
    pub midi_bytes: Vec<u8>,
    pub elapsed_ms: u64,
    pub used_cuda: bool,
    pub used_source_separation: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineMuscriptorResult {
    pub midi_bytes: Vec<u8>,
    pub elapsed_ms: u64,
    pub endpoint: String,
}

#[derive(Default)]
pub struct AudioTranscriptionState {
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl AudioTranscriptionState {
    fn register(&self, job_id: &str) -> Result<Arc<AtomicBool>, AppError> {
        if job_id.is_empty() || job_id.len() > 128 {
            return Err(AppError::params_invalid("Invalid Audio-to-MIDI job id"));
        }
        let mut jobs = self.jobs.lock().map_err(|_| {
            AppError::new(AppErrorCode::StorageIo, "Audio-to-MIDI job state is unavailable")
        })?;
        if jobs.contains_key(job_id) {
            return Err(AppError::new(
                AppErrorCode::InvalidState,
                "An Audio-to-MIDI job with this id is already running",
            ));
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        jobs.insert(job_id.to_string(), Arc::clone(&cancelled));
        Ok(cancelled)
    }

    fn unregister(&self, job_id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(job_id);
        }
    }

    fn cancel(&self, job_id: &str) -> bool {
        self.jobs
            .lock()
            .ok()
            .and_then(|jobs| jobs.get(job_id).cloned())
            .map(|flag| {
                flag.store(true, Ordering::SeqCst);
                true
            })
            .unwrap_or(false)
    }
}

fn command_exists(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn nvidia_available() -> bool {
    command_exists("nvidia-smi", &["--query-gpu=name", "--format=csv,noheader"])
}


fn hf_auth_hint_present() -> bool {
    if std::env::var_os("HF_TOKEN").is_some() || std::env::var_os("HUGGING_FACE_HUB_TOKEN").is_some() {
        return true;
    }
    if let Some(home) = std::env::var_os("HF_HOME")
        && PathBuf::from(home).join("token").is_file()
    {
        return true;
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
    home.map(PathBuf::from)
        .is_some_and(|path| path.join(".cache").join("huggingface").join("token").is_file())
}

fn parse_hf_username(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let trimmed = line.trim();
        let value = trimmed
            .strip_prefix("user:")
            .or_else(|| trimmed.strip_prefix("username:"))?
            .trim();
        (!value.is_empty()).then(|| value.to_string())
    })
}

fn hf_auth_whoami(uvx_available: bool) -> (bool, Option<String>) {
    let output = if command_exists("hf", &["--help"]) {
        Command::new("hf")
            .args(["auth", "whoami"])
            .stdin(Stdio::null())
            .output()
            .ok()
    } else if uvx_available {
        Command::new("uvx")
            .args(["hf", "auth", "whoami"])
            .stdin(Stdio::null())
            .output()
            .ok()
    } else {
        None
    };

    let Some(output) = output else {
        return (false, None);
    };
    if !output.status.success() {
        return (false, None);
    }

    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    if !output.stderr.is_empty() {
        text.push('\n');
        text.push_str(&String::from_utf8_lossy(&output.stderr));
    }
    (true, parse_hf_username(&text))
}

#[tauri::command]
pub async fn audio_model_capabilities() -> AudioModelCapabilities {
    async_runtime::spawn_blocking(|| {
        let uvx_available = command_exists("uvx", &["--version"]);
        let muscriptor_direct = direct_command("muscriptor").is_some();
        let transkun_direct = direct_command("transkun").is_some();
        let separator_direct = direct_command("demucs-infer").is_some();
        let hf_token_present = hf_auth_hint_present();
        let (hf_authenticated, hf_username) = hf_auth_whoami(uvx_available);
        AudioModelCapabilities {
            uvx_available,
            nvidia_available: nvidia_available(),
            ffmpeg_available: command_exists("ffmpeg", &["-version"]),
            hf_token_present,
            hf_authenticated,
            hf_username,
            muscriptor_requires_license_acceptance: true,
            muscriptor_available: muscriptor_direct,
            muscriptor_bootstrap_available: uvx_available || muscriptor_direct,
            transkun_available: transkun_direct,
            separator_available: separator_direct,
            transkun_bootstrap_available: uvx_available || transkun_direct,
            separator_bootstrap_available: uvx_available || separator_direct,
        }
    })
    .await
    .unwrap_or(AudioModelCapabilities {
        uvx_available: false,
        nvidia_available: false,
        ffmpeg_available: false,
        hf_token_present: false,
        hf_authenticated: false,
        hf_username: None,
        muscriptor_requires_license_acceptance: true,
        muscriptor_available: false,
        muscriptor_bootstrap_available: false,
        transkun_available: false,
        separator_available: false,
        transkun_bootstrap_available: false,
        separator_bootstrap_available: false,
    })
}

fn audio_mime_type(path: &Path) -> &'static str {
    match path.extension().and_then(|value| value.to_str()).unwrap_or_default().to_ascii_lowercase().as_str() {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        _ => "application/octet-stream",
    }
}

fn multipart_audio_body(path: &Path, bytes: &[u8], boundary: &str) -> Vec<u8> {
    let filename = path.file_name().and_then(|value| value.to_str()).unwrap_or("audio.wav");
    let safe_filename: String = filename.chars().map(|ch| if matches!(ch, '\r' | '\n' | '"') { '_' } else { ch }).collect();
    let mut body = Vec::with_capacity(bytes.len() + 512);
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe_filename}\"\r\nContent-Type: {}\r\n\r\n", audio_mime_type(path)).as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"detect_tempo\"\r\n\r\nbest-effort\r\n--{boundary}--\r\n").as_bytes());
    body
}

fn decode_base64_standard(input: &str) -> Result<Vec<u8>, AppError> {
    fn value(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let clean: Vec<u8> = input.bytes().filter(|byte| !byte.is_ascii_whitespace()).collect();
    if clean.is_empty() || !clean.len().is_multiple_of(4) {
        return Err(AppError::new(AppErrorCode::LibraryInvalid, "MuScriptor Online returned malformed MIDI data"));
    }
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for block in clean.as_chunks::<4>().0 {
        let a = value(block[0]).ok_or_else(|| AppError::new(AppErrorCode::LibraryInvalid, "MuScriptor Online returned invalid base64 MIDI"))?;
        let b = value(block[1]).ok_or_else(|| AppError::new(AppErrorCode::LibraryInvalid, "MuScriptor Online returned invalid base64 MIDI"))?;
        let c_pad = block[2] == b'=';
        let d_pad = block[3] == b'=';
        if c_pad && !d_pad {
            return Err(AppError::new(AppErrorCode::LibraryInvalid, "MuScriptor Online returned invalid base64 padding"));
        }
        let c = if c_pad { 0 } else { value(block[2]).ok_or_else(|| AppError::new(AppErrorCode::LibraryInvalid, "MuScriptor Online returned invalid base64 MIDI"))? };
        let d = if d_pad { 0 } else { value(block[3]).ok_or_else(|| AppError::new(AppErrorCode::LibraryInvalid, "MuScriptor Online returned invalid base64 MIDI"))? };
        out.push((a << 2) | (b >> 4));
        if !c_pad { out.push((b << 4) | (c >> 2)); }
        if !d_pad { out.push((c << 6) | d); }
    }
    if out.is_empty() || out.len() > MAX_MIDI_BYTES {
        return Err(AppError::new(AppErrorCode::LibraryInvalid, "MuScriptor Online returned an invalid MIDI size"));
    }
    Ok(out)
}

fn take_sse_event(buffer: &mut Vec<u8>) -> Option<String> {
    let position = buffer.windows(2).position(|window| window == b"\n\n")?;
    let event = buffer.drain(..position + 2).collect::<Vec<_>>();
    Some(String::from_utf8_lossy(&event).into_owned())
}

fn sse_data(event: &str) -> Option<String> {
    let mut data = String::new();
    for line in event.lines() {
        if let Some(value) = line.strip_prefix("data:") {
            if !data.is_empty() { data.push('\n'); }
            data.push_str(value.trim_start());
        }
    }
    (!data.is_empty()).then_some(data)
}

async fn wait_for_online_retry(cancelled: Arc<AtomicBool>, seconds: u64) -> Result<(), AppError> {
    async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + Duration::from_secs(seconds);
        while Instant::now() < deadline {
            if cancelled.load(Ordering::SeqCst) {
                return Err(AppError::new(AppErrorCode::InvalidState, "Online transcription cancelled"));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            thread::sleep(remaining.min(Duration::from_millis(250)));
        }
        Ok(())
    })
    .await
    .map_err(|error| AppError::new(AppErrorCode::StorageIo, format!("MuScriptor Online retry timer failed: {error}")))?
}

fn retry_after_seconds(response: &reqwest::Response, fallback: u64) -> u64 {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(fallback)
        .clamp(2, 60)
}

#[tauri::command]
pub async fn audio_transcribe_online_muscriptor<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AudioTranscriptionState>,
    job_id: String,
    audio_path: String,
) -> Result<OnlineMuscriptorResult, AppError> {
    let input = validate_audio_path(&audio_path)?;
    let audio_bytes = fs::read(&input).map_err(AppError::storage_io)?;
    if audio_bytes.is_empty() || audio_bytes.len() > MAX_ONLINE_AUDIO_BYTES {
        return Err(AppError::new(AppErrorCode::LibraryInvalid, "Audio upload must be between 1 byte and 256 MB"));
    }
    let cancelled = state.register(&job_id)?;
    let started = Instant::now();
    let result = async {
        emit_transcription_log(&app, &job_id, "MuScriptor Online", "status", "Uploading audio securely to the hosted transcription server", started);
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(60 * 60))
            .build()
            .map_err(|error| AppError::new(AppErrorCode::StorageIo, format!("Could not initialize online transcription client: {error}")))?;
        let mut response = None;
        for attempt in 0..MUSCRIPTOR_ONLINE_MAX_ATTEMPTS {
            if cancelled.load(Ordering::SeqCst) {
                return Err(AppError::new(AppErrorCode::InvalidState, "Online transcription cancelled"));
            }
            let boundary = format!("gms-{}", Uuid::new_v4());
            let body = multipart_audio_body(&input, &audio_bytes, &boundary);
            let next = client
                .post(MUSCRIPTOR_ONLINE_ENDPOINT)
                .header(reqwest::header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
                .header(reqwest::header::ACCEPT, "text/event-stream")
                .header("x-client-id", &job_id)
                .body(body)
                .send()
                .await
                .map_err(|error| AppError::new(AppErrorCode::StorageIo, format!("MuScriptor Online request failed: {error}")))?;
            let status = next.status();
            if status.is_success() {
                response = Some(next);
                break;
            }
            if status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
                let fallback = MUSCRIPTOR_ONLINE_RETRY_DELAYS_SECS
                    .get(attempt)
                    .copied()
                    .unwrap_or(60);
                let delay = retry_after_seconds(&next, fallback);
                let detail = next.text().await.unwrap_or_default();
                if attempt + 1 >= MUSCRIPTOR_ONLINE_MAX_ATTEMPTS {
                    return Err(AppError::new(
                        AppErrorCode::StorageIo,
                        format!(
                            "MuScriptor Online public demo stayed busy after {MUSCRIPTOR_ONLINE_MAX_ATTEMPTS} attempts (HTTP 503): {}",
                            detail.trim()
                        ),
                    ));
                }
                emit_transcription_log(
                    &app,
                    &job_id,
                    "MuScriptor Online",
                    "status",
                    format!(
                        "Hosted demo busy · retry {}/{} in {}s",
                        attempt + 2,
                        MUSCRIPTOR_ONLINE_MAX_ATTEMPTS,
                        delay
                    ),
                    started,
                );
                wait_for_online_retry(Arc::clone(&cancelled), delay).await?;
                continue;
            }
            let detail = next.text().await.unwrap_or_default();
            return Err(AppError::new(AppErrorCode::StorageIo, format!("MuScriptor Online returned HTTP {status}: {}", detail.trim())));
        }
        let response = response.ok_or_else(|| AppError::new(
            AppErrorCode::StorageIo,
            "MuScriptor Online public demo did not accept the transcription job",
        ))?;
        emit_transcription_log(&app, &job_id, "MuScriptor Online", "status", "Upload complete · server transcription started", started);
        let mut stream = response.bytes_stream();
        let mut pending = Vec::<u8>::new();
        let mut midi: Option<Vec<u8>> = None;
        while let Some(chunk) = stream.next().await {
            if cancelled.load(Ordering::SeqCst) {
                return Err(AppError::new(AppErrorCode::InvalidState, "Online transcription cancelled"));
            }
            let chunk = chunk.map_err(|error| AppError::new(AppErrorCode::StorageIo, format!("MuScriptor Online stream failed: {error}")))?;
            pending.extend_from_slice(&chunk);
            while let Some(event) = take_sse_event(&mut pending) {
                let Some(data) = sse_data(&event) else { continue; };
                let value: serde_json::Value = serde_json::from_str(&data).map_err(|error| AppError::new(AppErrorCode::StorageIo, format!("MuScriptor Online sent invalid progress data: {error}")))?;
                match value.get("type").and_then(|value| value.as_str()) {
                    Some("progress") => {
                        let completed = value.get("completed").and_then(|value| value.as_u64()).unwrap_or(0);
                        let total = value.get("total").and_then(|value| value.as_u64()).unwrap_or(0);
                        let message = if total > 0 { format!("Server progress · {completed}/{total} audio chunks") } else { format!("Server progress · {completed} chunks") };
                        emit_transcription_log(&app, &job_id, "MuScriptor Online", "status", message, started);
                    }
                    Some("transcription_complete") => {
                        let encoded = value.get("data").and_then(|value| value.as_str()).ok_or_else(|| AppError::new(AppErrorCode::StorageIo, "MuScriptor Online completed without MIDI data"))?;
                        midi = Some(decode_base64_standard(encoded)?);
                    }
                    _ => {}
                }
            }
        }
        let midi_bytes = midi.ok_or_else(|| AppError::new(AppErrorCode::StorageIo, "MuScriptor Online stream ended before MIDI completion"))?;
        emit_transcription_log(&app, &job_id, "MuScriptor Online", "status", format!("Completed online transcription in {:.1}s", started.elapsed().as_secs_f64()), started);
        Ok(OnlineMuscriptorResult {
            midi_bytes,
            elapsed_ms: started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
            endpoint: MUSCRIPTOR_ONLINE_ENDPOINT.to_string(),
        })
    }.await;
    state.unregister(&job_id);
    result
}

#[tauri::command]
pub fn audio_transcription_cancel(
    state: State<'_, AudioTranscriptionState>,
    job_id: String,
) -> bool {
    state.cancel(&job_id)
}

fn validate_audio_path(path: &str) -> Result<PathBuf, AppError> {
    let input = PathBuf::from(path);
    let canonical = input.canonicalize().map_err(|error| {
        AppError::new(
            AppErrorCode::StorageIo,
            format!("Audio file cannot be opened: {error}"),
        )
    })?;
    if !canonical.is_file() {
        return Err(AppError::new(
            AppErrorCode::LibraryInvalid,
            "Selected audio path is not a file",
        ));
    }
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !ALLOWED_AUDIO_EXTENSIONS.contains(&extension.as_str()) {
        return Err(AppError::new(
            AppErrorCode::LibraryInvalid,
            "Unsupported audio format. Use WAV, MP3, FLAC, OGG, M4A, or AAC",
        ));
    }
    Ok(canonical)
}

fn uvx_command() -> Result<Command, AppError> {
    if !command_exists("uvx", &["--version"]) {
        return Err(AppError::new(
            AppErrorCode::NotSupported,
            "Best Quality models require uv/uvx or preinstalled model CLIs. Install uv, then retry. Fast Offline remains available without it",
        ));
    }
    Ok(Command::new("uvx"))
}

fn direct_command(program: &str) -> Option<Command> {
    if command_exists(program, &["--help"]) {
        Some(Command::new(program))
    } else {
        None
    }
}

fn configure_muscriptor_command(
    input: &Path,
    output: &Path,
    model: &str,
    use_cuda: bool,
) -> Result<Command, AppError> {
    let mut command = if let Some(mut direct) = direct_command("muscriptor") {
        direct.arg("transcribe");
        direct
    } else {
        let mut uvx = uvx_command()?;
        #[cfg(windows)]
        if use_cuda {
            uvx.arg("--torch-backend=cu128");
        }
        uvx.arg("--from").arg("muscriptor==0.4.0").arg("muscriptor").arg("transcribe");
        uvx
    };
    command
        .arg(input)
        .arg("--output")
        .arg(output)
        .arg("--format")
        .arg("midi")
        .arg("--model")
        .arg(model)
        .arg("--cfg-coef")
        .arg("2");
    if use_cuda {
        command.arg("--device").arg("cuda");
    }
    command
        .arg("--detect-tempo")
        .arg("best-effort");
    Ok(command)
}

fn configure_transkun_command(
    input: &Path,
    output: &Path,
    use_cuda: bool,
) -> Result<Command, AppError> {
    if !command_exists("ffmpeg", &["-version"]) {
        return Err(AppError::new(
            AppErrorCode::NotSupported,
            "Transkun requires FFmpeg on Windows, but ffmpeg was not found in PATH. Install or bundle FFmpeg, then restart the app.",
        ));
    }
    let mut command = if let Some(direct) = direct_command("transkun") {
        direct
    } else {
        let mut uvx = uvx_command()?;
        #[cfg(windows)]
        if use_cuda {
            uvx.arg("--torch-backend=cu128");
        }
        // Transkun 2.0.1 still imports pkg_resources at runtime. Setuptools
        // removed pkg_resources in v82, so keep a compatible runtime copy in
        // the isolated uvx environment until Transkun migrates upstream.
        uvx.arg("--with")
            .arg("setuptools==80.9.0")
            .arg("--from")
            .arg("transkun==2.0.1")
            .arg("transkun");
        uvx
    };
    command.arg(input).arg(output);
    if use_cuda {
        command.arg("--device").arg("cuda");
    }
    Ok(command)
}

fn configure_separator_command(input: &Path, output: &Path) -> Result<Command, AppError> {
    let mut command = if let Some(direct) = direct_command("demucs-infer") {
        direct
    } else {
        let mut uvx = uvx_command()?;
        #[cfg(windows)]
        if nvidia_available() {
            uvx.arg("--torch-backend=cu128");
        }
        uvx.arg("--from")
            .arg("demucs-infer==4.4.0")
            .arg("demucs-infer");
        uvx
    };
    command
        .arg("-n")
        .arg("htdemucs_6s")
        .arg("-o")
        .arg(output)
        .arg(input);
    Ok(command)
}

fn output_tail_text(text: String) -> String {
    const MAX_CHARS: usize = 6000;
    let text = text.replace('\r', "");
    let mut chars: Vec<char> = text.chars().collect();
    if chars.len() > MAX_CHARS {
        chars.drain(..chars.len() - MAX_CHARS);
    }
    chars.into_iter().collect::<String>().trim().to_string()
}

fn read_child_stream<RD, R>(
    stream: RD,
    app: AppHandle<R>,
    job_id: String,
    label: String,
    stream_name: &'static str,
    started: Instant,
) -> thread::JoinHandle<String>
where
    RD: Read + Send + 'static,
    R: Runtime,
{
    thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        let mut captured = String::new();
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) => break,
                Ok(_) => {
                    // Windows Python subprocesses can emit their active code-page
                    // bytes instead of UTF-8 when stdout/stderr are redirected.
                    // Never drop the pipe on an invalid UTF-8 byte: doing so can
                    // make Python fail while flushing and turn the real model error
                    // into exit status 120 with no diagnostics.
                    let decoded = String::from_utf8_lossy(&line);
                    captured.push_str(&decoded);
                    let clean = decoded.trim_matches(['\r', '\n']);
                    if !clean.is_empty() {
                        let visible: String = clean.chars().take(700).collect();
                        emit_transcription_log(
                            &app,
                            &job_id,
                            &label,
                            stream_name,
                            visible,
                            started,
                        );
                    }
                }
                Err(error) => {
                    emit_transcription_log(
                        &app,
                        &job_id,
                        &label,
                        "status",
                        format!("Could not read {stream_name}: {error}"),
                        started,
                    );
                    break;
                }
            }
        }
        output_tail_text(captured)
    })
}

fn spawn_and_wait<R: Runtime>(
    mut command: Command,
    cancelled: &AtomicBool,
    label: &str,
    app: &AppHandle<R>,
    job_id: &str,
) -> Result<(), AppError> {
    // Keep Python model logs deterministic and immediately visible through
    // the Tauri live-log pipe. The byte reader below remains tolerant even if
    // a third-party executable ignores these environment variables.
    command
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let started = Instant::now();
    emit_transcription_log(
        app,
        job_id,
        label,
        "status",
        "Starting model process…",
        started,
    );
    let mut child = command.spawn().map_err(|error| {
        AppError::new(
            AppErrorCode::NotSupported,
            format!("Could not start {label}: {error}"),
        )
    })?;
    let stdout_reader = child.stdout.take().map(|stream| {
        read_child_stream(
            stream,
            app.clone(),
            job_id.to_string(),
            label.to_string(),
            "stdout",
            started,
        )
    });
    let stderr_reader = child.stderr.take().map(|stream| {
        read_child_stream(
            stream,
            app.clone(),
            job_id.to_string(),
            label.to_string(),
            "stderr",
            started,
        )
    });
    let mut last_heartbeat = Instant::now();

    loop {
        if cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(reader) = stdout_reader {
                let _ = reader.join();
            }
            if let Some(reader) = stderr_reader {
                let _ = reader.join();
            }
            emit_transcription_log(app, job_id, label, "status", "Cancelled", started);
            return Err(AppError::new(
                AppErrorCode::InvalidState,
                format!("{label} transcription was cancelled"),
            ));
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let stdout = stdout_reader
                    .and_then(|reader| reader.join().ok())
                    .unwrap_or_default();
                let stderr = stderr_reader
                    .and_then(|reader| reader.join().ok())
                    .unwrap_or_default();
                if status.success() {
                    emit_transcription_log(
                        app,
                        job_id,
                        label,
                        "status",
                        format!("Completed in {:.1}s", started.elapsed().as_secs_f64()),
                        started,
                    );
                    return Ok(());
                }
                let detail = if !stderr.is_empty() {
                    stderr
                } else if !stdout.is_empty() {
                    stdout
                } else {
                    "The model process returned no diagnostic output.".to_string()
                };
                return Err(AppError::new(
                    AppErrorCode::StorageIo,
                    format!("{label} exited with {status}. Model output:\n{detail}"),
                ));
            }
            Ok(None) => {
                if last_heartbeat.elapsed() >= Duration::from_secs(1) {
                    emit_transcription_log(
                        app,
                        job_id,
                        label,
                        "status",
                        format!("Still running · {:.0}s", started.elapsed().as_secs_f64()),
                        started,
                    );
                    last_heartbeat = Instant::now();
                }
                thread::sleep(Duration::from_millis(POLL_MS));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(reader) = stdout_reader {
                    let _ = reader.join();
                }
                if let Some(reader) = stderr_reader {
                    let _ = reader.join();
                }
                return Err(AppError::new(
                    AppErrorCode::StorageIo,
                    format!("Could not monitor {label}: {error}"),
                ));
            }
        }
    }
}

fn find_named_file(root: &Path, name: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_named_file(&path, name) {
                return Some(found);
            }
        } else if path
            .file_name()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case(name))
        {
            return Some(path);
        }
    }
    None
}

fn read_midi(path: &Path, label: &str) -> Result<Vec<u8>, AppError> {
    let bytes = fs::read(path).map_err(|error| {
        AppError::new(
            AppErrorCode::StorageIo,
            format!("{label} did not produce readable MIDI: {error}"),
        )
    })?;
    if bytes.is_empty() || bytes.len() > MAX_MIDI_BYTES {
        return Err(AppError::new(
            AppErrorCode::LibraryInvalid,
            format!("{label} produced invalid MIDI output size"),
        ));
    }
    Ok(bytes)
}

fn transcribe_in_temp<R: Runtime>(
    input: &Path,
    engine: ExternalEngine,
    cancelled: &AtomicBool,
    app: &AppHandle<R>,
    job_id: &str,
) -> Result<(Vec<u8>, bool, bool), AppError> {
    let temp = TempDir::new().map_err(AppError::storage_io)?;
    let output = temp.path().join(format!("{}.mid", Uuid::new_v4()));
    let use_cuda = nvidia_available();

    match engine {
        ExternalEngine::MuscriptorMedium => {
            let command = configure_muscriptor_command(input, &output, "medium", use_cuda)?;
            spawn_and_wait(command, cancelled, engine.label(), app, job_id)?;
            Ok((read_midi(&output, engine.label())?, use_cuda, false))
        }
        ExternalEngine::MuscriptorLarge => {
            let command = configure_muscriptor_command(input, &output, "large", use_cuda)?;
            spawn_and_wait(command, cancelled, engine.label(), app, job_id)?;
            Ok((read_midi(&output, engine.label())?, use_cuda, false))
        }
        ExternalEngine::Transkun => {
            let command = configure_transkun_command(input, &output, use_cuda)?;
            spawn_and_wait(command, cancelled, engine.label(), app, job_id)?;
            Ok((read_midi(&output, engine.label())?, use_cuda, false))
        }
        ExternalEngine::TranskunSeparated => {
            let stems = temp.path().join("stems");
            fs::create_dir_all(&stems).map_err(AppError::storage_io)?;
            let command = configure_separator_command(input, &stems)?;
            spawn_and_wait(command, cancelled, "Demucs 6-stem separation", app, job_id)?;
            let piano = find_named_file(&stems, "piano.wav").ok_or_else(|| {
                AppError::new(
                    AppErrorCode::StorageIo,
                    "Source separation completed but did not produce piano.wav",
                )
            })?;
            let command = configure_transkun_command(&piano, &output, use_cuda)?;
            spawn_and_wait(command, cancelled, engine.label(), app, job_id)?;
            Ok((read_midi(&output, engine.label())?, use_cuda, true))
        }
    }
}

#[tauri::command]
pub async fn audio_transcribe_external<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AudioTranscriptionState>,
    job_id: String,
    audio_path: String,
    engine: ExternalEngine,
) -> Result<ExternalTranscriptionResult, AppError> {
    let input = validate_audio_path(&audio_path)?;
    let cancelled = state.register(&job_id)?;
    let label = engine.label().to_string();
    let job_id_for_cleanup = job_id.clone();
    let started = Instant::now();
    let app_for_job = app.clone();
    let job_id_for_worker = job_id.clone();
    let joined = async_runtime::spawn_blocking(move || {
        transcribe_in_temp(&input, engine, &cancelled, &app_for_job, &job_id_for_worker)
    })
    .await;
    state.unregister(&job_id_for_cleanup);
    let result = joined.map_err(|error| AppError::new(AppErrorCode::StorageIo, error.to_string()))?;
    let (midi_bytes, used_cuda, used_source_separation) = result?;
    Ok(ExternalTranscriptionResult {
        engine: match engine {
            ExternalEngine::MuscriptorMedium => "muscriptor-medium",
            ExternalEngine::MuscriptorLarge => "muscriptor-large",
            ExternalEngine::Transkun => "transkun",
            ExternalEngine::TranskunSeparated => "transkun-separated",
        }
        .to_string(),
        engine_label: label,
        midi_bytes,
        elapsed_ms: started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
        used_cuda,
        used_source_separation,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_engine_labels_are_stable() {
        assert_eq!(ExternalEngine::MuscriptorLarge.label(), "MuScriptor Large");
        assert_eq!(ExternalEngine::TranskunSeparated.label(), "Demucs 6-stem + Transkun V2");
    }

    #[test]
    fn recursive_find_finds_nested_piano_stem() {
        let temp = tempfile::tempdir().unwrap();
        let nested = temp.path().join("htdemucs_6s").join("song");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("piano.wav"), b"wave").unwrap();
        assert_eq!(find_named_file(temp.path(), "piano.wav").unwrap(), nested.join("piano.wav"));
    }

    #[test]
    fn parses_hugging_face_whoami_username() {
        let output = "✓ Logged in\n  user: Achilles2007\n";
        assert_eq!(parse_hf_username(output).as_deref(), Some("Achilles2007"));
    }

    #[test]
    fn decodes_online_muscriptor_base64_midi_header() {
        assert_eq!(decode_base64_standard("TVRoZA==").unwrap(), b"MThd");
    }

    #[test]
    fn online_multipart_body_contains_file_and_tempo_fields() {
        let path = Path::new("song.wav");
        let body = multipart_audio_body(path, b"RIFF", "boundary");
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("name=\"file\"; filename=\"song.wav\""));
        assert!(text.contains("name=\"detect_tempo\""));
        assert!(text.contains("best-effort"));
    }
}
