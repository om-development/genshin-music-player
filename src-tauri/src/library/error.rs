//! 曲库内部错误：与 IPC 层的 `AppError` 之间一一映射，命令层不接触 rusqlite 的错误类型。

use std::fmt::Display;

use crate::error::{AppError, AppErrorCode};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LibraryError {
    /// 数据库层错误（SQL 失败、迁移失败、数据库来自更新版本等）
    Database(String),
    /// 文件系统错误（暂存、改名、删除）
    Io(String),
    /// 请求的歌曲 / 标签 / 歌单不存在
    NotFound(String),
    /// 参数不合法（空名称、过长、未知排序键……）
    Invalid(String),
    /// 名称冲突（歌单重名）
    Conflict(String),
    /// 受管文件缺失、为空或内容已损坏
    File(String),
}

impl Display for LibraryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Database(m)
            | Self::Io(m)
            | Self::NotFound(m)
            | Self::Invalid(m)
            | Self::Conflict(m)
            | Self::File(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for LibraryError {}

impl From<rusqlite::Error> for LibraryError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error.to_string())
    }
}

impl From<std::io::Error> for LibraryError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error.to_string())
    }
}

impl LibraryError {
    pub fn not_found(what: impl Display) -> Self {
        Self::NotFound(format!("{what} not found"))
    }
}

impl From<LibraryError> for AppError {
    fn from(error: LibraryError) -> Self {
        let code = match &error {
            LibraryError::Database(_) => AppErrorCode::LibraryDb,
            LibraryError::Io(_) => AppErrorCode::StorageIo,
            LibraryError::NotFound(_) => AppErrorCode::LibraryNotFound,
            LibraryError::Invalid(_) => AppErrorCode::LibraryInvalid,
            LibraryError::Conflict(_) => AppErrorCode::LibraryConflict,
            LibraryError::File(_) => AppErrorCode::LibraryFile,
        };
        AppError::new(code, error.to_string())
    }
}

pub type LibraryResult<T> = Result<T, LibraryError>;
