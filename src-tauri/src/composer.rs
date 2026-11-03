use serde::Serialize;
use tauri::{State, async_runtime};

use crate::ComposerConfig;
use crate::error::{AppError, AppErrorCode};
use crate::library::handle::LibraryHandle;

const MAX_MIDI_BYTES: usize = 32 * 1024 * 1024;

#[tauri::command]
pub fn composer_server_url(config: State<'_, ComposerConfig>) -> String {
    format!("http://127.0.0.1:{}/genshinMusic/", config.port)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerSong {
    pub filename: String,
    pub bytes: Vec<u8>,
}

#[tauri::command]
pub async fn composer_read_song(
    library: State<'_, LibraryHandle>,
    song_id: i64,
) -> Result<ComposerSong, AppError> {
    let service = library.service()?;
    async_runtime::spawn_blocking(move || -> crate::library::LibraryResult<ComposerSong> {
        service.get_song(song_id)?;
        let content = service.read_song(song_id)?;
        Ok(ComposerSong {
            filename: content.filename,
            bytes: content.bytes,
        })
    })
    .await
    .map_err(|error| AppError::new(AppErrorCode::LibraryDb, error.to_string()))?
    .map_err(AppError::from)
}

#[tauri::command]
pub async fn composer_import_midi(
    library: State<'_, LibraryHandle>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<String, AppError> {
    if filename.is_empty()
        || filename.len() > 255
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains('\0')
    {
        return Err(AppError::new(
            AppErrorCode::LibraryInvalid,
            "Invalid MIDI filename",
        ));
    }
    if bytes.is_empty() || bytes.len() > MAX_MIDI_BYTES {
        return Err(AppError::new(
            AppErrorCode::LibraryInvalid,
            "MIDI export exceeds the allowed size",
        ));
    }
    let service = library.service()?;
    async_runtime::spawn_blocking(move || {
        let item = service.import_bytes("Composer export", &filename, &bytes);
        match item.status {
            crate::library::model::ImportStatus::Imported => Ok("imported".to_string()),
            crate::library::model::ImportStatus::Duplicate => Ok("duplicate".to_string()),
            crate::library::model::ImportStatus::Invalid => Err(AppError::new(
                AppErrorCode::LibraryInvalid,
                item.message
                    .unwrap_or_else(|| "Invalid MIDI data".to_string()),
            )),
            crate::library::model::ImportStatus::Failed => Err(AppError::new(
                AppErrorCode::LibraryFile,
                item.message
                    .unwrap_or_else(|| "Could not save MIDI export".to_string()),
            )),
        }
    })
    .await
    .map_err(|error| AppError::new(AppErrorCode::LibraryDb, error.to_string()))?
}
