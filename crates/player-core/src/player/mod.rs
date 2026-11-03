//! 播放器：纯逻辑状态机 PlayerCore + 调度线程 Player。

pub mod core;
pub mod driver;
pub mod state;

pub use self::core::{
    DEFAULT_STARTUP_SETTLE_MS, MAX_STARTUP_SETTLE_MS, PlayerConfig, PlayerCore, Wake,
};
pub use self::driver::Player;
pub use self::state::{Command, PauseReason, PlayerSink, PlayerState, Progress, Summary};
