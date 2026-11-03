use serde::Serialize;
use thiserror::Error;

/// 执行核心的错误码，序列化为 `TIMELINE_INVALID` 这样的大写蛇形字符串
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    TimelineInvalid,
    UnknownKeyCode,
    ParamsInvalid,
    PlayerBusy,
    InvalidState,
    InputSendFailed,
    PlayerPanic,
    NotSupported,
    ElevationFailed,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::TimelineInvalid => "TIMELINE_INVALID",
            ErrorCode::UnknownKeyCode => "UNKNOWN_KEY_CODE",
            ErrorCode::ParamsInvalid => "PARAMS_INVALID",
            ErrorCode::PlayerBusy => "PLAYER_BUSY",
            ErrorCode::InvalidState => "INVALID_STATE",
            ErrorCode::InputSendFailed => "INPUT_SEND_FAILED",
            ErrorCode::PlayerPanic => "PLAYER_PANIC",
            ErrorCode::NotSupported => "NOT_SUPPORTED",
            ErrorCode::ElevationFailed => "ELEVATION_FAILED",
        }
    }
}

/// 序列化为 `{ "code": "...", "message": "..." }`，message 是给用户看的中文
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Error)]
#[error("{message}")]
pub struct CoreError {
    pub code: ErrorCode,
    pub message: String,
}

impl CoreError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn timeline_invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::TimelineInvalid, message)
    }

    pub fn unknown_key_code(code: &str) -> Self {
        Self::new(
            ErrorCode::UnknownKeyCode,
            format!("Unknown key code '{code}'"),
        )
    }

    pub fn params_invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ParamsInvalid, message)
    }

    pub fn player_busy() -> Self {
        Self::new(
            ErrorCode::PlayerBusy,
            "Playback is in progress. Stop it first",
        )
    }

    /// action 是动作名称，例如「暂停」「继续」
    pub fn invalid_state(action: &str) -> Self {
        Self::new(
            ErrorCode::InvalidState,
            format!("Cannot {action} in the current state"),
        )
    }

    pub fn input_send_failed(os_error: u32) -> Self {
        Self::new(
            ErrorCode::InputSendFailed,
            format!("Key send failed (system error {os_error})"),
        )
    }

    /// 系统只接收了一部分按键事件（含 0 个）。`os_error` 为 0 表示系统没有给出错误码。
    /// Windows 文档说明 SendInput 的返回值和 GetLastError 都不会指出失败是否由 UIPI 造成，
    /// 所以这里只陈述事实（接收了几个、错误码是什么），不推测原因。
    pub fn input_send_incomplete(sent: usize, requested: usize, os_error: u32) -> Self {
        let detail = if os_error == 0 {
            "The system returned no error code; cause unknown".to_string()
        } else {
            format!("system error {os_error}")
        };
        Self::new(
            ErrorCode::InputSendFailed,
            format!(
                "Key send failed: the system accepted only {sent}/{requested} key events ({detail})"
            ),
        )
    }

    /// macOS：未授予辅助功能权限时 CGEventPost 会被静默丢弃，这里显式报错
    pub fn input_access_denied() -> Self {
        Self::new(
            ErrorCode::InputSendFailed,
            "Accessibility permission has not been granted, so keys cannot be sent (System Settings → Privacy & Security → Accessibility)",
        )
    }

    pub fn input_backend_failed(reason: &str) -> Self {
        Self::new(
            ErrorCode::InputSendFailed,
            format!("Key send failed ({reason})"),
        )
    }

    pub fn player_panic() -> Self {
        Self::new(
            ErrorCode::PlayerPanic,
            "The playback thread exited unexpectedly; all keys were released",
        )
    }

    pub fn not_supported() -> Self {
        Self::new(
            ErrorCode::NotSupported,
            "This operation is not supported on the current platform",
        )
    }

    pub fn elevation_failed() -> Self {
        Self::new(
            ErrorCode::ElevationFailed,
            "Could not restart as administrator (the authorization may have been cancelled)",
        )
    }
}
