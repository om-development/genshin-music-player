//! 播放历史的触发点：只在一次演奏“真正开始发音”时记录一次。
//!
//! 约定：
//! - 离开 `Idle` / `Error`（倒计时、等待前台或直接进入 Playing）时“上膛”，并在此刻固定当前从曲库打开的歌曲；
//! - 上膛后第一次收到进度事件（进度只在时钟原点建立、即将发出第一批按键之后才有），或收到 Summary
//!   （发送过按键才会有，覆盖只有一两个事件、来不及发进度就结束的短曲），记录一次并解除；
//! - 暂停后继续、失去前台后恢复不会重复记录；倒计时期间停止、等不到前台就停止则从未记录；
//! - 试听（模拟发声）不经过后端播放器，因此也不会记录。
//!
//! 回调运行在播放线程上，所以这里不碰数据库：只通过 `record` 回调把歌曲 ID 交出去（生产环境中它是
//! 一个无阻塞的 channel 发送，由独立线程写库）。

use std::sync::Mutex;

use player_core::player::{PlayerSink, PlayerState, Progress, Summary};

pub type ActiveSong = Box<dyn Fn() -> Option<i64> + Send + Sync>;
pub type RecordPlay = Box<dyn Fn(i64) + Send + Sync>;

pub struct PlayTracker {
    active: ActiveSong,
    record: RecordPlay,
    /// `Some(song_id)`：本次演奏已上膛，尚未记录
    armed: Mutex<Option<i64>>,
    /// 是否处于一次演奏会话中（Idle / Error 之外）
    in_session: Mutex<bool>,
}

impl PlayTracker {
    pub fn new(active: ActiveSong, record: RecordPlay) -> Self {
        Self {
            active,
            record,
            armed: Mutex::new(None),
            in_session: Mutex::new(false),
        }
    }

    pub fn on_state(&self, state: &PlayerState) {
        let idle = matches!(state, PlayerState::Idle | PlayerState::Error { .. });
        let mut in_session = self.in_session.lock().unwrap_or_else(|e| e.into_inner());
        let mut armed = self.armed.lock().unwrap_or_else(|e| e.into_inner());
        if idle {
            *in_session = false;
            *armed = None;
        } else if !*in_session {
            *in_session = true;
            *armed = (self.active)();
        }
    }

    pub fn on_progress(&self) {
        self.fire();
    }

    pub fn on_summary(&self) {
        self.fire();
    }

    fn fire(&self) {
        let song = self.armed.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(song_id) = song {
            (self.record)(song_id);
        }
    }
}

/// 包装另一个 `PlayerSink`：先转发给内层（界面事件），再喂给跟踪器
pub struct TrackingSink<S: PlayerSink> {
    inner: S,
    tracker: PlayTracker,
}

impl<S: PlayerSink> TrackingSink<S> {
    pub fn new(inner: S, tracker: PlayTracker) -> Self {
        Self { inner, tracker }
    }
}

impl<S: PlayerSink> PlayerSink for TrackingSink<S> {
    fn on_state(&self, state: &PlayerState) {
        self.inner.on_state(state);
        self.tracker.on_state(state);
    }

    fn on_progress(&self, progress: &Progress) {
        self.inner.on_progress(progress);
        self.tracker.on_progress();
    }

    fn on_summary(&self, summary: &Summary) {
        self.inner.on_summary(summary);
        self.tracker.on_summary();
    }
}
