//! IPC 命令：只做参数转发，逻辑在 AppState 中。
//!
//! 前端 `invoke` 的 camelCase 参数名由 Tauri 对应到这里的 snake_case 参数：
//! `save_custom_instrument { profile }`、`delete_custom_instrument { id }`、`save_settings { settings }`、
//! `build_execution { timeline, params }`、`play { countdownSec? }`，其余命令没有参数。

use player_core::guard::WindowInfo;
use player_core::model::{ExecutionParams, ExecutionTimeline, KeyTimeline};
use player_core::platform;
use player_core::player::PlayerState;
use player_core::target::{TargetSelection, TitleBinding};
use serde_json::Value;
use tauri::ipc::Invoke;
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::error::AppError;
use crate::hotkeys::with_hotkeys_released;
use crate::input_environment::InputEnvironmentStatus;
use crate::settings::Settings;
use crate::state::{AppState, EnvInfo, TargetStatus};
use crate::storage::CustomInstrumentList;

#[tauri::command]
pub fn get_env<R: Runtime>(app: AppHandle<R>, state: State<'_, AppState>) -> EnvInfo {
    state.env_info(
        &app.package_info().version.to_string(),
        platform::is_elevated(),
    )
}

/// Live Windows keyboard/input-method preflight. Diagnostics and playback use the
/// same detector so the UI reports exactly what the playback guard sees.
#[tauri::command]
pub fn get_input_environment(state: State<'_, AppState>) -> InputEnvironmentStatus {
    state.input_environment()
}

/// macOS：打开系统设置的辅助功能面板（CGEvent 发键需要该权限）。其他平台返回 NOT_SUPPORTED。
#[tauri::command]
pub fn open_accessibility_settings() -> Result<(), AppError> {
    platform::open_accessibility_settings().map_err(AppError::from)
}

/// 提权前先注销当前热键，避免新旧进程同时占着 F9 / F10 导致新进程 setup 时注册失败：
/// 提权失败时尽力恢复热键（`with_hotkeys_released`）后把错误返回给前端；
/// 提权成功时热键保持注销（新进程的 setup 会重新注册），先停止演奏（松开所有按键），再退出当前进程。
#[tauri::command]
pub fn restart_as_admin<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    let hotkeys = state.settings().hotkeys;
    with_hotkeys_released(app.global_shortcut(), &hotkeys, || {
        platform::restart_as_admin().map_err(AppError::from)
    })?;
    // 即将退出进程：stop 失败不阻塞退出，只记录一行日志
    state.stop_for_exit();
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn list_custom_instruments(state: State<'_, AppState>) -> CustomInstrumentList {
    state.list_custom_instruments()
}

#[tauri::command]
pub fn save_custom_instrument(state: State<'_, AppState>, profile: Value) -> Result<(), AppError> {
    state.save_custom_instrument(&profile)
}

#[tauri::command]
pub fn delete_custom_instrument(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    state.delete_custom_instrument(&id)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings()
}

#[tauri::command]
pub fn save_settings<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, AppError> {
    state.save_settings(settings, app.global_shortcut())
}

#[tauri::command]
pub fn build_execution(
    state: State<'_, AppState>,
    timeline: KeyTimeline,
    params: ExecutionParams,
) -> Result<ExecutionTimeline, AppError> {
    state.build_execution(&timeline, &params)
}

#[tauri::command]
pub fn play(state: State<'_, AppState>, countdown_sec: Option<u32>) -> Result<(), AppError> {
    state.play(countdown_sec)
}

#[tauri::command]
pub fn pause(state: State<'_, AppState>) -> Result<(), AppError> {
    state.pause()
}

#[tauri::command]
pub fn resume(state: State<'_, AppState>) -> Result<(), AppError> {
    state.resume()
}

#[tauri::command]
pub fn stop(state: State<'_, AppState>) -> Result<(), AppError> {
    state.stop()
}

#[tauri::command]
pub fn get_player_state(state: State<'_, AppState>) -> PlayerState {
    state.player_state()
}

/// 演奏目标的当前状态：选择、支持状态、前台判定、可见窗口里的检测结果。只读。
#[tauri::command]
pub fn get_target_status(state: State<'_, AppState>) -> TargetStatus {
    state.target_status()
}

/// 当前可见的顶层窗口（标题非空），供「自定义窗口」选择器使用。只读，不含窗口句柄。
#[tauri::command]
pub fn list_windows(state: State<'_, AppState>) -> Vec<WindowInfo> {
    state.list_windows()
}

/// 由所选窗口生成自定义目标（只生成，不保存；保存设置时才生效）。
#[tauri::command]
pub fn build_custom_target(
    state: State<'_, AppState>,
    name: String,
    window: WindowInfo,
    binding: TitleBinding,
    cloud_latency_offset_ms: Option<i16>,
) -> Result<TargetSelection, AppError> {
    state.build_custom_target(&name, &window, &binding, cloud_latency_offset_ms)
}

/// 全部命令（演奏 / 乐器 / 设置 / 目标 17 个，曲库 22 个）；应用和测试（MockRuntime）共用
pub fn invoke_handler<R: Runtime>() -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        get_env,
        get_input_environment,
        crate::audio_midi::audio_midi_import,
        crate::audio_transcription::audio_model_capabilities,
        crate::audio_transcription::audio_transcribe_external,
        crate::audio_transcription::audio_transcribe_online_muscriptor,
        crate::audio_transcription::audio_transcription_cancel,
        crate::composer::composer_read_song,
        crate::composer::composer_import_midi,
        crate::composer::composer_server_url,
        open_accessibility_settings,
        restart_as_admin,
        list_custom_instruments,
        save_custom_instrument,
        delete_custom_instrument,
        get_settings,
        save_settings,
        build_execution,
        play,
        pause,
        resume,
        stop,
        get_player_state,
        get_target_status,
        list_windows,
        build_custom_target,
        crate::library::commands::library_status,
        crate::library::commands::library_import_paths,
        crate::library::commands::library_query_songs,
        crate::library::commands::library_get_song,
        crate::library::commands::library_read_song,
        crate::library::commands::library_set_active_song,
        crate::library::commands::library_delete_songs,
        crate::library::commands::library_rename_song,
        crate::library::commands::library_set_favorite,
        crate::library::commands::library_add_tag,
        crate::library::commands::library_remove_tag,
        crate::library::commands::library_delete_tag,
        crate::library::commands::library_list_tags,
        crate::library::commands::library_list_playlists,
        crate::library::commands::library_create_playlist,
        crate::library::commands::library_rename_playlist,
        crate::library::commands::library_delete_playlist,
        crate::library::commands::library_add_to_playlist,
        crate::library::commands::library_remove_from_playlist,
        crate::library::commands::library_move_in_playlist,
        crate::library::commands::library_recent_songs,
        crate::library::commands::library_verify,
        crate::repositories::repository_fetch_manifest,
        crate::repositories::repository_import,
        crate::repositories::repository_list,
    ]
}
