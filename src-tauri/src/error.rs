//! AppError：IPC 命令返回给前端的错误，序列化为 `{ "code": "...", "message": "..." }`。

use std::fmt::Display;

use player_core::error::{CoreError, ErrorCode};
use serde::Serialize;

/// 后端错误码，与前端 `src/ipc/types.ts` 的 `BACKEND_ERROR_CODES` 一一对应
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AppErrorCode {
    TimelineInvalid,
    UnknownKeyCode,
    ParamsInvalid,
    NoExecution,
    PlayerBusy,
    InvalidState,
    InputSendFailed,
    InputEnvironmentUnsafe,
    PlayerPanic,
    NotSupported,
    ElevationFailed,
    InstrumentInvalid,
    InstrumentIdConflict,
    InstrumentNotFound,
    SettingsInvalid,
    HotkeyRegisterFailed,
    StorageIo,
    LibraryDb,
    LibraryNotFound,
    LibraryInvalid,
    LibraryConflict,
    LibraryFile,
}

impl AppErrorCode {
    /// 全部错误码，顺序与前端 `BACKEND_ERROR_CODES` 一致
    pub const ALL: [AppErrorCode; 22] = [
        AppErrorCode::TimelineInvalid,
        AppErrorCode::UnknownKeyCode,
        AppErrorCode::ParamsInvalid,
        AppErrorCode::NoExecution,
        AppErrorCode::PlayerBusy,
        AppErrorCode::InvalidState,
        AppErrorCode::InputSendFailed,
        AppErrorCode::InputEnvironmentUnsafe,
        AppErrorCode::PlayerPanic,
        AppErrorCode::NotSupported,
        AppErrorCode::ElevationFailed,
        AppErrorCode::InstrumentInvalid,
        AppErrorCode::InstrumentIdConflict,
        AppErrorCode::InstrumentNotFound,
        AppErrorCode::SettingsInvalid,
        AppErrorCode::HotkeyRegisterFailed,
        AppErrorCode::StorageIo,
        AppErrorCode::LibraryDb,
        AppErrorCode::LibraryNotFound,
        AppErrorCode::LibraryInvalid,
        AppErrorCode::LibraryConflict,
        AppErrorCode::LibraryFile,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            AppErrorCode::TimelineInvalid => "TIMELINE_INVALID",
            AppErrorCode::UnknownKeyCode => "UNKNOWN_KEY_CODE",
            AppErrorCode::ParamsInvalid => "PARAMS_INVALID",
            AppErrorCode::NoExecution => "NO_EXECUTION",
            AppErrorCode::PlayerBusy => "PLAYER_BUSY",
            AppErrorCode::InvalidState => "INVALID_STATE",
            AppErrorCode::InputSendFailed => "INPUT_SEND_FAILED",
            AppErrorCode::InputEnvironmentUnsafe => "INPUT_ENVIRONMENT_UNSAFE",
            AppErrorCode::PlayerPanic => "PLAYER_PANIC",
            AppErrorCode::NotSupported => "NOT_SUPPORTED",
            AppErrorCode::ElevationFailed => "ELEVATION_FAILED",
            AppErrorCode::InstrumentInvalid => "INSTRUMENT_INVALID",
            AppErrorCode::InstrumentIdConflict => "INSTRUMENT_ID_CONFLICT",
            AppErrorCode::InstrumentNotFound => "INSTRUMENT_NOT_FOUND",
            AppErrorCode::SettingsInvalid => "SETTINGS_INVALID",
            AppErrorCode::HotkeyRegisterFailed => "HOTKEY_REGISTER_FAILED",
            AppErrorCode::StorageIo => "STORAGE_IO",
            AppErrorCode::LibraryDb => "LIBRARY_DB",
            AppErrorCode::LibraryNotFound => "LIBRARY_NOT_FOUND",
            AppErrorCode::LibraryInvalid => "LIBRARY_INVALID",
            AppErrorCode::LibraryConflict => "LIBRARY_CONFLICT",
            AppErrorCode::LibraryFile => "LIBRARY_FILE",
        }
    }
}

impl From<ErrorCode> for AppErrorCode {
    fn from(code: ErrorCode) -> Self {
        match code {
            ErrorCode::TimelineInvalid => AppErrorCode::TimelineInvalid,
            ErrorCode::UnknownKeyCode => AppErrorCode::UnknownKeyCode,
            ErrorCode::ParamsInvalid => AppErrorCode::ParamsInvalid,
            ErrorCode::PlayerBusy => AppErrorCode::PlayerBusy,
            ErrorCode::InvalidState => AppErrorCode::InvalidState,
            ErrorCode::InputSendFailed => AppErrorCode::InputSendFailed,
            ErrorCode::PlayerPanic => AppErrorCode::PlayerPanic,
            ErrorCode::NotSupported => AppErrorCode::NotSupported,
            ErrorCode::ElevationFailed => AppErrorCode::ElevationFailed,
        }
    }
}

/// message 是给用户看的中文
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppError {
    pub code: AppErrorCode,
    pub message: String,
}

impl Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<CoreError> for AppError {
    fn from(error: CoreError) -> Self {
        Self::new(error.code.into(), error.message)
    }
}

impl AppError {
    pub fn new(code: AppErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn timeline_invalid(message: impl Into<String>) -> Self {
        Self::new(AppErrorCode::TimelineInvalid, message)
    }

    pub fn params_invalid(message: impl Into<String>) -> Self {
        Self::new(AppErrorCode::ParamsInvalid, message)
    }

    pub fn input_environment_unsafe(message: impl Into<String>) -> Self {
        Self::new(AppErrorCode::InputEnvironmentUnsafe, message)
    }

    pub fn no_execution() -> Self {
        Self::new(
            AppErrorCode::NoExecution,
            "No performance is ready. Import a score first",
        )
    }

    pub fn instrument_invalid(message: impl Into<String>) -> Self {
        Self::new(AppErrorCode::InstrumentInvalid, message)
    }

    pub fn instrument_id_conflict(id: &str) -> Self {
        Self::new(
            AppErrorCode::InstrumentIdConflict,
            format!("'{id}' is a built-in instrument id"),
        )
    }

    pub fn instrument_not_found(id: &str) -> Self {
        Self::new(
            AppErrorCode::InstrumentNotFound,
            format!("Custom instrument '{id}' not found"),
        )
    }

    pub fn settings_invalid(message: impl Into<String>) -> Self {
        Self::new(AppErrorCode::SettingsInvalid, message)
    }

    pub fn hotkey_register_failed(hotkey: &str) -> Self {
        Self::new(
            AppErrorCode::HotkeyRegisterFailed,
            format!("Failed to register hotkey '{hotkey}'; another program may be using it"),
        )
    }

    pub fn storage_io(detail: impl Display) -> Self {
        Self::new(
            AppErrorCode::StorageIo,
            format!("File read/write failed: {detail}"),
        )
    }
}
