use serde::Serialize;
use tauri::{State, async_runtime};

use crate::error::{AppError, AppErrorCode};
use crate::library::handle::LibraryHandle;

const MAX_MIDI_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioMidiImportResult {
    pub status: String,
    pub song_id: i64,
}

#[tauri::command]
pub async fn audio_midi_import(
    library: State<'_, LibraryHandle>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<AudioMidiImportResult, AppError> {
    if filename.is_empty()
        || filename.len() > 255
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains('\0')
    {
        return Err(AppError::new(
            AppErrorCode::LibraryInvalid,
            "Invalid Audio-to-MIDI filename",
        ));
    }
    if bytes.is_empty() || bytes.len() > MAX_MIDI_BYTES {
        return Err(AppError::new(
            AppErrorCode::LibraryInvalid,
            "Audio-to-MIDI export exceeds the allowed size",
        ));
    }

    let service = library.service()?;
    async_runtime::spawn_blocking(move || {
        let item = service.import_bytes("Audio-to-MIDI", &filename, &bytes);
        let song_id = item.song_id.ok_or_else(|| {
            AppError::new(
                AppErrorCode::LibraryFile,
                item.message.clone().unwrap_or_else(|| "Library did not return the imported song id".to_string()),
            )
        })?;
        match item.status {
            crate::library::model::ImportStatus::Imported => Ok(AudioMidiImportResult {
                status: "imported".to_string(),
                song_id,
            }),
            crate::library::model::ImportStatus::Duplicate => Ok(AudioMidiImportResult {
                status: "duplicate".to_string(),
                song_id,
            }),
            crate::library::model::ImportStatus::Invalid => Err(AppError::new(
                AppErrorCode::LibraryInvalid,
                item.message.unwrap_or_else(|| "Invalid MIDI data".to_string()),
            )),
            crate::library::model::ImportStatus::Failed => Err(AppError::new(
                AppErrorCode::LibraryFile,
                item.message.unwrap_or_else(|| "Could not save Audio-to-MIDI result".to_string()),
            )),
        }
    })
    .await
    .map_err(|error| AppError::new(AppErrorCode::LibraryDb, error.to_string()))?
}
