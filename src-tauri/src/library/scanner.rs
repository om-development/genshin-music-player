//! 导入时的轻量检查：确认文件格式受支持，并保守地提取元数据。
//! 不复刻前端的完整乐谱解析（那是 `src/core/parsers`，打开歌曲时仍由它解析）：
//! MIDI 用 midly 做结构检查与统计，JSON 做结构检查，文本只检查是合法 UTF-8 且非空。

use std::path::Path;

use midly::{MetaMessage, MidiMessage, Smf, Timing, TrackEventKind};
use serde_json::Value;

use super::model::SongFormat;
use super::norm::display_name;

/// 单个文件的大小上限（MIDI 通常远小于 1 MiB）
pub const MAX_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_TITLE_CHARS: usize = 200;

/// 导入时提取的元数据。没有可靠来源的字段保持 None，不编造
#[derive(Debug, Clone, PartialEq)]
pub struct ScanInfo {
    pub format: SongFormat,
    pub title: String,
    pub duration_ms: Option<i64>,
    pub track_count: Option<i64>,
    pub note_count: Option<i64>,
    pub bpm: Option<f64>,
}

/// 文件被拒绝的原因（用于 Invalid 结果的提示）
pub type ScanError = String;

/// 按文件名扩展名识别格式
pub fn detect_format(filename: &str) -> Result<SongFormat, ScanError> {
    let ext = Path::new(filename)
        .extension()
        .map(|ext| ext.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    SongFormat::from_extension(&ext).ok_or_else(|| {
        format!(
            "Unsupported file type “{}”. Use .mid / .midi / .txt / .json",
            if ext.is_empty() { filename } else { &ext }
        )
    })
}

/// 去掉扩展名后的文件名，作为没有内嵌标题时的显示标题
pub fn title_from_filename(filename: &str) -> String {
    let stem = Path::new(filename)
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let title = display_name(&stem);
    let title = if title.is_empty() {
        "Untitled".to_string()
    } else {
        title
    };
    title.chars().take(MAX_TITLE_CHARS).collect()
}

/// 检查并提取元数据。返回 Err 表示文件不是可用的乐谱（调用方记为 Invalid，不进入曲库）
pub fn scan(filename: &str, bytes: &[u8]) -> Result<ScanInfo, ScanError> {
    if bytes.is_empty() {
        return Err("The file is empty".to_string());
    }
    let format = detect_format(filename)?;
    let fallback_title = title_from_filename(filename);
    match format {
        SongFormat::Midi => scan_midi(bytes, fallback_title),
        SongFormat::Json => scan_json(bytes, fallback_title),
        SongFormat::Text => scan_text(bytes, fallback_title),
    }
}

fn scan_midi(bytes: &[u8], title: String) -> Result<ScanInfo, ScanError> {
    let smf = Smf::parse(bytes).map_err(|error| format!("Unable to parse MIDI file: {error}"))?;
    // (绝对 tick, 微秒/四分音符)
    let mut tempos: Vec<(u64, u32)> = Vec::new();
    let mut note_count = 0i64;
    let mut end_tick = 0u64;
    let mut tracks_with_notes = 0i64;
    for track in &smf.tracks {
        let mut tick = 0u64;
        let mut has_notes = false;
        for event in track {
            tick += u64::from(event.delta.as_int());
            match event.kind {
                TrackEventKind::Meta(MetaMessage::Tempo(tempo)) => {
                    tempos.push((tick, tempo.as_int()));
                }
                TrackEventKind::Midi {
                    message: MidiMessage::NoteOn { vel, .. },
                    ..
                } if vel.as_int() > 0 => {
                    note_count += 1;
                    has_notes = true;
                    end_tick = end_tick.max(tick);
                }
                TrackEventKind::Midi {
                    message: MidiMessage::NoteOn { .. } | MidiMessage::NoteOff { .. },
                    ..
                } => end_tick = end_tick.max(tick),
                _ => {}
            }
        }
        if has_notes {
            tracks_with_notes += 1;
        }
    }
    if note_count == 0 {
        return Err("The MIDI file contains no notes".to_string());
    }
    tempos.sort_by_key(|(tick, _)| *tick);
    let duration_ms = ticks_to_ms(smf.header.timing, &tempos, end_tick);
    let bpm = tempos
        .first()
        .map(|(_, micros)| 60_000_000.0 / f64::from((*micros).max(1)))
        .or(Some(120.0))
        .filter(|bpm| bpm.is_finite());
    Ok(ScanInfo {
        format: SongFormat::Midi,
        title,
        duration_ms,
        track_count: Some(tracks_with_notes),
        note_count: Some(note_count),
        bpm,
    })
}

/// tick 转毫秒：Metrical 按速度表分段累加，Timecode 按固定帧率
fn ticks_to_ms(timing: Timing, tempos: &[(u64, u32)], end_tick: u64) -> Option<i64> {
    match timing {
        Timing::Metrical(per_beat) => {
            let per_beat = u64::from(per_beat.as_int());
            if per_beat == 0 {
                return None;
            }
            let mut micros = 0f64;
            let mut last_tick = 0u64;
            let mut tempo = 500_000u32;
            for &(tick, next_tempo) in tempos {
                if tick >= end_tick {
                    break;
                }
                micros += (tick - last_tick) as f64 * f64::from(tempo) / per_beat as f64;
                last_tick = tick;
                tempo = next_tempo;
            }
            micros += (end_tick - last_tick) as f64 * f64::from(tempo) / per_beat as f64;
            Some((micros / 1000.0).round() as i64)
        }
        Timing::Timecode(fps, subframe) => {
            let ticks_per_second = f64::from(fps.as_f32()) * f64::from(subframe);
            (ticks_per_second > 0.0)
                .then(|| (end_tick as f64 / ticks_per_second * 1000.0).round() as i64)
        }
    }
}

fn scan_json(bytes: &[u8], fallback_title: String) -> Result<ScanInfo, ScanError> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|error| format!("Not valid JSON: {error}"))?;
    if value.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err("Unsupported score file: schemaVersion must be 1".to_string());
    }
    let tracks = value
        .get("tracks")
        .and_then(Value::as_array)
        .ok_or("Score file is missing the tracks list")?;
    if !value.get("meta").is_some_and(Value::is_object) {
        return Err("Score file is missing meta".to_string());
    }
    let title = value
        .pointer("/meta/title")
        .and_then(Value::as_str)
        .map(display_name)
        .filter(|title| !title.is_empty())
        .map_or(fallback_title, |title| {
            title.chars().take(MAX_TITLE_CHARS).collect()
        });
    let mut note_count = 0i64;
    let mut end_ms = 0f64;
    for note in tracks
        .iter()
        .filter_map(|track| track.get("notes").and_then(Value::as_array))
        .flatten()
    {
        note_count += 1;
        let start = note.get("startMs").and_then(Value::as_f64).unwrap_or(0.0);
        let length = note
            .get("durationMs")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        end_ms = end_ms.max(start + length);
    }
    if note_count == 0 {
        return Err("The score contains no notes".to_string());
    }
    Ok(ScanInfo {
        format: SongFormat::Json,
        title,
        duration_ms: end_ms.is_finite().then(|| end_ms.round() as i64),
        track_count: Some(tracks.len() as i64),
        note_count: Some(note_count),
        bpm: value.pointer("/meta/bpm").and_then(Value::as_f64),
    })
}

fn scan_text(bytes: &[u8], title: String) -> Result<ScanInfo, ScanError> {
    let text = std::str::from_utf8(bytes).map_err(|_| "The text file is not valid UTF-8")?;
    if text.trim().is_empty() {
        return Err("The text file is empty".to_string());
    }
    Ok(ScanInfo {
        format: SongFormat::Text,
        title,
        duration_ms: None,
        track_count: None,
        note_count: None,
        bpm: None,
    })
}
