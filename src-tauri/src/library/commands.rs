//! 曲库 IPC 命令：只做参数转发与线程切换，逻辑在 `LibraryService` 中。
//!
//! 全部是 async 命令，实际工作放进 `spawn_blocking`：哈希、解析、SQLite 查询都不占用主线程和 IPC 线程。
//! 前端 `invoke` 的 camelCase 参数名由 Tauri 对应到这里的 snake_case 参数，例如
//! `library_set_favorite { songId, favorite }`。不暴露原始 SQL。

use std::sync::Arc;

use serde::Serialize;
use tauri::State;
use tauri::ipc::Response;

use super::LibraryService;
use super::error::LibraryResult;
use super::handle::LibraryHandle;
use super::model::{
    DeleteReport, ImportSummary, PlaylistInfo, SongPage, SongQuery, SongSummary, TagInfo, TagRef,
    VerifyReport,
};
use crate::error::{AppError, AppErrorCode};

async fn blocking<T, F>(library: &LibraryHandle, work: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce(Arc<LibraryService>) -> LibraryResult<T> + Send + 'static,
{
    let service = library.service()?;
    tauri::async_runtime::spawn_blocking(move || work(service))
        .await
        .map_err(|error| {
            AppError::new(
                AppErrorCode::LibraryDb,
                format!("The library task failed: {error}"),
            )
        })?
        .map_err(AppError::from)
}

/// `library_status` 的返回值：曲库不可用时 `available` 为 false，其余命令会返回错误
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatus {
    pub available: bool,
    pub schema_version: Option<i64>,
    pub message: Option<String>,
}

#[tauri::command]
pub async fn library_status(library: State<'_, LibraryHandle>) -> Result<LibraryStatus, AppError> {
    let service = match library.service() {
        Ok(service) => service,
        Err(error) => {
            return Ok(LibraryStatus {
                available: false,
                schema_version: None,
                message: Some(error.message),
            });
        }
    };
    let version = tauri::async_runtime::spawn_blocking(move || service.schema_version())
        .await
        .map_err(|error| AppError::new(AppErrorCode::LibraryDb, error.to_string()))??;
    Ok(LibraryStatus {
        available: true,
        schema_version: Some(version),
        message: None,
    })
}

/// 导入路径列表（文件对话框或拖放得到）。每个文件独立返回结果
#[tauri::command]
pub async fn library_import_paths(
    library: State<'_, LibraryHandle>,
    paths: Vec<String>,
) -> Result<ImportSummary, AppError> {
    blocking(&library, move |s| Ok(s.import_paths(&paths))).await
}

#[tauri::command]
pub async fn library_query_songs(
    library: State<'_, LibraryHandle>,
    query: SongQuery,
) -> Result<SongPage, AppError> {
    blocking(&library, move |s| s.query_songs(&query)).await
}

#[tauri::command]
pub async fn library_get_song(
    library: State<'_, LibraryHandle>,
    song_id: i64,
) -> Result<SongSummary, AppError> {
    blocking(&library, move |s| s.get_song(song_id)).await
}

/// 读取受管文件的原始字节（二进制响应，不经过 JSON 数组）。文件缺失或损坏时返回 LIBRARY_FILE
#[tauri::command]
pub async fn library_read_song(
    library: State<'_, LibraryHandle>,
    song_id: i64,
) -> Result<Response, AppError> {
    let content = blocking(&library, move |s| s.read_song(song_id)).await?;
    Ok(Response::new(content.bytes))
}

/// 设置“当前从曲库打开的歌曲”。播放跟踪器在下一次演奏真正发音时据此记录历史；None 表示不是曲库歌曲
#[tauri::command]
pub fn library_set_active_song(
    library: State<'_, LibraryHandle>,
    song_id: Option<i64>,
) -> Result<(), AppError> {
    library.service()?.set_active_song(song_id);
    Ok(())
}

#[tauri::command]
pub async fn library_delete_songs(
    library: State<'_, LibraryHandle>,
    song_ids: Vec<i64>,
) -> Result<DeleteReport, AppError> {
    blocking(&library, move |s| {
        let report = s.delete_songs(&song_ids);
        if s.active_song()
            .is_some_and(|id| report.deleted.contains(&id))
        {
            s.set_active_song(None);
        }
        Ok(report)
    })
    .await
}

#[tauri::command]
pub async fn library_rename_song(
    library: State<'_, LibraryHandle>,
    song_id: i64,
    title: String,
) -> Result<(), AppError> {
    blocking(&library, move |s| s.rename_song(song_id, &title)).await
}

#[tauri::command]
pub async fn library_set_favorite(
    library: State<'_, LibraryHandle>,
    song_id: i64,
    favorite: bool,
) -> Result<bool, AppError> {
    blocking(&library, move |s| s.set_favorite(song_id, favorite)).await
}

#[tauri::command]
pub async fn library_add_tag(
    library: State<'_, LibraryHandle>,
    song_id: i64,
    name: String,
) -> Result<TagRef, AppError> {
    blocking(&library, move |s| s.add_tag(song_id, &name)).await
}

#[tauri::command]
pub async fn library_remove_tag(
    library: State<'_, LibraryHandle>,
    song_id: i64,
    tag_id: i64,
) -> Result<(), AppError> {
    blocking(&library, move |s| s.remove_tag(song_id, tag_id)).await
}

#[tauri::command]
pub async fn library_delete_tag(
    library: State<'_, LibraryHandle>,
    tag_id: i64,
) -> Result<(), AppError> {
    blocking(&library, move |s| s.delete_tag(tag_id)).await
}

#[tauri::command]
pub async fn library_list_tags(
    library: State<'_, LibraryHandle>,
) -> Result<Vec<TagInfo>, AppError> {
    blocking(&library, |s| s.list_tags()).await
}

#[tauri::command]
pub async fn library_list_playlists(
    library: State<'_, LibraryHandle>,
) -> Result<Vec<PlaylistInfo>, AppError> {
    blocking(&library, |s| s.list_playlists()).await
}

#[tauri::command]
pub async fn library_create_playlist(
    library: State<'_, LibraryHandle>,
    name: String,
) -> Result<PlaylistInfo, AppError> {
    blocking(&library, move |s| s.create_playlist(&name)).await
}

#[tauri::command]
pub async fn library_rename_playlist(
    library: State<'_, LibraryHandle>,
    playlist_id: i64,
    name: String,
) -> Result<(), AppError> {
    blocking(&library, move |s| s.rename_playlist(playlist_id, &name)).await
}

#[tauri::command]
pub async fn library_delete_playlist(
    library: State<'_, LibraryHandle>,
    playlist_id: i64,
) -> Result<(), AppError> {
    blocking(&library, move |s| s.delete_playlist(playlist_id)).await
}

/// 返回实际新增的数量（已在歌单里的歌曲被跳过）
#[tauri::command]
pub async fn library_add_to_playlist(
    library: State<'_, LibraryHandle>,
    playlist_id: i64,
    song_ids: Vec<i64>,
) -> Result<u32, AppError> {
    blocking(&library, move |s| s.add_to_playlist(playlist_id, &song_ids)).await
}

#[tauri::command]
pub async fn library_remove_from_playlist(
    library: State<'_, LibraryHandle>,
    playlist_id: i64,
    song_ids: Vec<i64>,
) -> Result<(), AppError> {
    blocking(&library, move |s| {
        s.remove_from_playlist(playlist_id, &song_ids)
    })
    .await
}

#[tauri::command]
pub async fn library_move_in_playlist(
    library: State<'_, LibraryHandle>,
    playlist_id: i64,
    song_id: i64,
    new_position: u32,
) -> Result<(), AppError> {
    blocking(&library, move |s| {
        s.move_in_playlist(playlist_id, song_id, new_position)
    })
    .await
}

#[tauri::command]
pub async fn library_recent_songs(
    library: State<'_, LibraryHandle>,
    limit: u32,
) -> Result<Vec<SongSummary>, AppError> {
    blocking(&library, move |s| s.recent_songs(limit)).await
}

/// 重新校验所有条目的状态（deep 为 true 时校验哈希与内容）
#[tauri::command]
pub async fn library_verify(
    library: State<'_, LibraryHandle>,
    deep: bool,
) -> Result<VerifyReport, AppError> {
    blocking(&library, move |s| s.verify(deep)).await
}
