//! 应用级曲库句柄：曲库打开失败（例如数据库来自更新版本）时应用仍然可以启动，
//! 只有曲库命令返回错误，演奏、乐器和设置不受影响。

use std::sync::Arc;
use std::sync::mpsc;

use super::tracker::{ActiveSong, PlayTracker, RecordPlay};
use super::{LibraryPaths, LibraryService, log_event};
use crate::error::{AppError, AppErrorCode};

pub struct LibraryHandle {
    service: Result<Arc<LibraryService>, String>,
}

impl LibraryHandle {
    pub fn open(paths: LibraryPaths) -> Self {
        match LibraryService::open(paths) {
            Ok(service) => Self::ready(Arc::new(service)),
            Err(error) => {
                log_event(&format!("failed to open the library: {error}"));
                Self::unavailable(error.to_string())
            }
        }
    }

    pub fn ready(service: Arc<LibraryService>) -> Self {
        Self {
            service: Ok(service),
        }
    }

    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            service: Err(reason.into()),
        }
    }

    pub fn service(&self) -> Result<Arc<LibraryService>, AppError> {
        self.service.as_ref().map(Arc::clone).map_err(|reason| {
            AppError::new(
                AppErrorCode::LibraryDb,
                format!("The library is unavailable: {reason}"),
            )
        })
    }

    pub fn service_opt(&self) -> Option<Arc<LibraryService>> {
        self.service.as_ref().ok().map(Arc::clone)
    }

    /// 启动警告：曲库不可用时返回一行提示
    pub fn warning(&self) -> Option<String> {
        self.service
            .as_ref()
            .err()
            .map(|reason| format!("The music library could not be opened: {reason}"))
    }
}

/// 播放历史写库线程：播放线程的回调只做一次无阻塞的 channel 发送，写库在这个独立线程里完成。
/// 所有发送端（`RecordPlay` 闭包）被丢弃后线程自行结束。
pub fn spawn_play_recorder(service: Arc<LibraryService>) -> RecordPlay {
    let (sender, receiver) = mpsc::channel::<i64>();
    let spawned = std::thread::Builder::new()
        .name("library-history".to_string())
        .spawn(move || {
            for song_id in receiver {
                if let Err(error) = service.record_play(song_id) {
                    log_event(&format!("record_play failed song_id={song_id}: {error}"));
                }
            }
        });
    if let Err(error) = spawned {
        log_event(&format!("failed to start the history thread: {error}"));
    }
    let sender = std::sync::Mutex::new(sender);
    Box::new(move |song_id| {
        let _ = sender
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .send(song_id);
    })
}

/// 构造播放跟踪器：曲库不可用时永远不记录
pub fn build_tracker(library: &LibraryHandle) -> PlayTracker {
    match library.service_opt() {
        Some(service) => {
            let active_service = Arc::clone(&service);
            let active: ActiveSong = Box::new(move || active_service.active_song());
            PlayTracker::new(active, spawn_play_recorder(service))
        }
        None => PlayTracker::new(Box::new(|| None), Box::new(|_| {})),
    }
}
