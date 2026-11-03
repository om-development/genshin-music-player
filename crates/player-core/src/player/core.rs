//! PlayerCore：纯逻辑状态机。不读系统时钟，所有时间由调用方传入，可以确定性测试。
//! 内部时间统一用整数微秒表示，避免浮点比较误差。

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use super::state::{Command, PauseReason, PlayerSink, PlayerState, Progress};
use crate::error::CoreError;
use crate::exec_log::{ExecLog, StartInfo};
use crate::guard::WindowProbe;
use crate::input::{InputBackend, KeyboardOutput};
use crate::model::ExecutionTimeline;

pub const DEFAULT_PROGRESS_INTERVAL_MS: f64 = 33.0;
/// 倒计时每秒减一
pub const COUNTDOWN_TICK: Duration = Duration::from_secs(1);
/// 等待前台时的轮询间隔
pub const FOCUS_POLL_INTERVAL: Duration = Duration::from_millis(100);
/// 到期事件的延迟超过这个值时，认为调度线程经历了长时间停顿（睡眠唤醒、调试断点、系统卡顿），
/// 把 t0 向后平移让该事件恰好此刻到期，而不是一次补发积压的全部事件
pub const STALL_RESYNC_MS: f64 = 500.0;
/// 应用设置里"演奏启动缓冲"的默认值（毫秒）。`PlayerConfig::default()` 不使用它（见该结构体的说明），
/// 由应用设置层传入
pub const DEFAULT_STARTUP_SETTLE_MS: u32 = 150;
/// 演奏启动缓冲的上限（毫秒）；更大的值在配置和命令里都会被截断到这个值
pub const MAX_STARTUP_SETTLE_MS: u32 = 500;

#[derive(Debug, Clone, PartialEq)]
pub struct PlayerConfig {
    /// 不为空时，每次演奏结束写 `exec-<Unix 毫秒>.jsonl`
    pub log_dir: Option<PathBuf>,
    /// Playing 时的进度上报间隔
    pub progress_interval_ms: f64,
    /// 演奏启动缓冲（毫秒，0 表示关闭，上限 [`MAX_STARTUP_SETTLE_MS`]）。
    ///
    /// 全新的一次演奏在目标被确认就绪之后、建立播放时钟原点（MIDI 时间 0）之前先等这么久；
    /// 这段时间不计入 MIDI 播放时间，期间不发送任何按键。它只是对"首个事件不稳定"的缓解措施，
    /// 根因尚未确认。`PlayerConfig::default()` 里是 0（核心库本身不引入额外等待，也让时间线测试保持确定），
    /// 应用默认值 [`DEFAULT_STARTUP_SETTLE_MS`] 由设置层传入。
    pub startup_settle_ms: u32,
}

impl Default for PlayerConfig {
    fn default() -> Self {
        Self {
            log_dir: None,
            progress_interval_ms: DEFAULT_PROGRESS_INTERVAL_MS,
            startup_settle_ms: 0,
        }
    }
}

/// 读取调度线程时钟（与传给 `advance` / `handle` 的 `now` 同一个起点）。
/// 只用于给 `SendInput` 前后打时间戳；状态机的所有决策仍然只依赖传入的 `now`
pub type NowFn = Box<dyn Fn() -> Duration>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wake {
    /// 最晚在这个时间再调用一次 advance
    At(Duration),
    /// 没有定时任务，等下一条命令即可
    WaitForCommand,
}

/// 一次演奏（从 Play 到回到 Idle / Error）的运行数据
struct Session {
    execution: Arc<ExecutionTimeline>,
    /// 下一个待发送事件的下标
    cursor: usize,
    /// 执行时间 0 对应的时刻；Playing 时有效
    t0_us: i64,
    /// 暂停或等待前台时保存的位置；从头开始时为 0
    position_us: i64,
    next_countdown_us: i64,
    next_focus_poll_us: i64,
    next_progress_us: i64,
    /// 收到 Play 命令的时刻；执行日志的启动时序以它为 0
    play_us: i64,
    /// 播放时钟原点（MIDI 时间 0）是否已经建立。全新的一次演奏在原点建立之前不会发送任何事件；
    /// 建立之后的暂停、恢复、失去前台再恢复都不再重新等待启动缓冲
    origin_established: bool,
    /// 目标就绪后的启动缓冲到期时刻；只在 Playing 且原点尚未建立时有值
    settle_until_us: Option<i64>,
    /// 最近一次确认目标就绪（在前台）的时刻
    target_ready_us: i64,
    latency_offset_us: i64,
}

pub struct PlayerCore<B: InputBackend, P: WindowProbe, S: PlayerSink> {
    output: KeyboardOutput<B>,
    probe: P,
    sink: S,
    log_dir: Option<PathBuf>,
    progress_interval_us: i64,
    startup_settle_us: i64,
    clock: Option<NowFn>,
    state: PlayerState,
    session: Option<Session>,
    log: ExecLog,
}

/// 启动缓冲换算成微秒，同时截断到上限
fn settle_ms_to_us(settle_ms: u32) -> i64 {
    i64::from(settle_ms.min(MAX_STARTUP_SETTLE_MS)) * 1000
}

/// 建立播放时钟原点：MIDI 时间 0 对应 now；同时写入执行日志的启动时序
fn establish_origin(
    session: &mut Session,
    log: &mut ExecLog,
    settle_us: i64,
    ready_us: i64,
    now_us: i64,
) {
    session.t0_us = now_us - session.position_us;
    session.origin_established = true;
    session.settle_until_us = None;
    session.next_progress_us = now_us;
    let first_event_scheduled_ms = session
        .execution
        .events
        .first()
        .map(|event| micros_to_ms(session.t0_us + ms_to_micros(event.t_ms) - session.play_us));
    log.set_start(StartInfo {
        startup_settle_ms: micros_to_ms(settle_us),
        target_ready_ms: micros_to_ms(ready_us - session.play_us),
        origin_ms: micros_to_ms(now_us - session.play_us),
        first_event_scheduled_ms,
    });
}

fn to_micros(time: Duration) -> i64 {
    i64::try_from(time.as_micros()).unwrap_or(i64::MAX)
}

fn ms_to_micros(ms: f64) -> i64 {
    (ms * 1000.0).round() as i64
}

fn micros_to_ms(us: i64) -> f64 {
    us as f64 / 1000.0
}

/// 循环周期：durationMs（含区间尾部休止），至少覆盖最后一个事件，并且大于 0
fn loop_period_us(execution: &ExecutionTimeline) -> i64 {
    let last_event_us = execution
        .events
        .last()
        .map_or(0, |event| ms_to_micros(event.t_ms));
    ms_to_micros(execution.duration_ms)
        .max(last_event_us)
        .max(1)
}

fn wake_at(us: i64) -> Wake {
    Wake::At(Duration::from_micros(u64::try_from(us).unwrap_or(0)))
}

impl<B: InputBackend, P: WindowProbe, S: PlayerSink> PlayerCore<B, P, S> {
    pub fn new(output: KeyboardOutput<B>, probe: P, sink: S, config: PlayerConfig) -> Self {
        Self {
            output,
            probe,
            sink,
            log_dir: config.log_dir,
            progress_interval_us: ms_to_micros(config.progress_interval_ms).max(1),
            startup_settle_us: settle_ms_to_us(config.startup_settle_ms),
            clock: None,
            state: PlayerState::Idle,
            session: None,
            log: ExecLog::new(),
        }
    }

    pub fn state(&self) -> &PlayerState {
        &self.state
    }

    /// 设置调度线程时钟，只用来给每次发送前后打时间戳（写进执行日志的 preSendMs / sentMs）。
    /// 不设置时这两个字段为空；状态机的所有决策仍然只依赖传给 advance / handle 的 now
    pub fn set_clock(&mut self, clock: impl Fn() -> Duration + 'static) {
        self.clock = Some(Box::new(clock));
    }

    /// 此刻相对 t0 的毫秒数；没有设置时钟时为 None
    fn clock_ms(&self, t0_us: i64) -> Option<f64> {
        self.clock
            .as_ref()
            .map(|clock| micros_to_ms(to_micros(clock()) - t0_us))
    }

    pub fn backend_name(&self) -> &'static str {
        self.output.backend_name()
    }

    pub fn handle(&mut self, command: Command, now: Duration) -> Result<(), CoreError> {
        let now_us = to_micros(now);
        match command {
            Command::Play {
                execution,
                countdown_sec,
                latency_offset_ms,
            } => {
                if !matches!(self.state, PlayerState::Idle | PlayerState::Error { .. }) {
                    return Err(CoreError::player_busy());
                }
                self.start(execution, countdown_sec, latency_offset_ms, now_us)?;
            }
            Command::Toggle {
                execution,
                countdown_sec,
                latency_offset_ms,
            } => match self.state {
                PlayerState::Idle | PlayerState::Error { .. } => {
                    if let Some(execution) = execution {
                        self.start(execution, countdown_sec, latency_offset_ms, now_us)?;
                    }
                }
                PlayerState::Playing => self.pause(PauseReason::User, now_us),
                PlayerState::Paused { .. } => self.check_focus(now_us),
                PlayerState::Countdown { .. } | PlayerState::WaitingFocus => {}
            },
            Command::Pause => match self.state {
                PlayerState::Playing => self.pause(PauseReason::User, now_us),
                PlayerState::Countdown { .. } | PlayerState::WaitingFocus => self.stop()?,
                _ => return Err(CoreError::invalid_state("pause")),
            },
            Command::Resume => match self.state {
                PlayerState::Paused { .. } => self.check_focus(now_us),
                _ => return Err(CoreError::invalid_state("resume")),
            },
            Command::Stop | Command::Shutdown => self.stop()?,
            Command::SetLogDir { log_dir } => self.log_dir = log_dir,
            Command::SetStartupSettle { startup_settle_ms } => {
                self.startup_settle_us = settle_ms_to_us(startup_settle_ms);
            }
        }
        Ok(())
    }

    /// 执行 now 之前到期的所有动作，返回下一次需要被唤醒的时间
    pub fn advance(&mut self, now: Duration) -> Wake {
        let now_us = to_micros(now);
        loop {
            match self.state {
                PlayerState::Countdown { remaining_sec } => {
                    let Some(session) = self.session.as_mut() else {
                        return Wake::WaitForCommand;
                    };
                    if now_us < session.next_countdown_us {
                        return wake_at(session.next_countdown_us);
                    }
                    session.next_countdown_us += to_micros(COUNTDOWN_TICK);
                    let remaining_sec = remaining_sec.saturating_sub(1);
                    if remaining_sec == 0 {
                        self.check_focus(now_us);
                    } else {
                        self.set_state(PlayerState::Countdown { remaining_sec });
                    }
                }
                PlayerState::WaitingFocus => {
                    let Some(session) = self.session.as_ref() else {
                        return Wake::WaitForCommand;
                    };
                    if now_us < session.next_focus_poll_us {
                        return wake_at(session.next_focus_poll_us);
                    }
                    self.check_focus(now_us);
                    if let (PlayerState::WaitingFocus, Some(session)) = (&self.state, &self.session)
                    {
                        return wake_at(session.next_focus_poll_us);
                    }
                }
                PlayerState::Playing => return self.advance_playing(now_us),
                PlayerState::Idle | PlayerState::Paused { .. } | PlayerState::Error { .. } => {
                    return Wake::WaitForCommand;
                }
            }
        }
    }

    /// 播放线程 panic 后由调度线程调用：尽力松开所有键，进入 Error{PLAYER_PANIC}
    pub fn handle_panic(&mut self) {
        self.fail(CoreError::player_panic());
    }

    /// 开始一次新的演奏；残留按键补发松开失败时返回 `Err`（此时已进入 `Error` 状态，
    /// 调用方必须把错误往外传，不能当成开始成功处理）。
    fn start(
        &mut self,
        execution: Arc<ExecutionTimeline>,
        countdown_sec: u32,
        latency_offset_ms: i16,
        now_us: i64,
    ) -> Result<(), CoreError> {
        // 上一次演奏可能因 Stop 时 release_all 失败而残留按下的键：
        // 若不先补发松开，这些键的 down 会被 KeyboardOutput 当成"已按下"过滤掉，导致吞音。
        if !self.output.pressed().is_empty()
            && let Err(error) = self.output.release_all()
        {
            self.fail(error.clone());
            return Err(error);
        }
        self.log.reset();
        self.probe.session_started();
        self.session = Some(Session {
            execution,
            cursor: 0,
            t0_us: now_us,
            position_us: 0,
            next_countdown_us: now_us + to_micros(COUNTDOWN_TICK),
            next_focus_poll_us: now_us,
            next_progress_us: now_us,
            play_us: now_us,
            origin_established: false,
            settle_until_us: None,
            target_ready_us: now_us,
            latency_offset_us: i64::from(latency_offset_ms.clamp(-200, 500)) * 1000,
        });
        if countdown_sec > 0 {
            self.set_state(PlayerState::Countdown {
                remaining_sec: countdown_sec,
            });
        } else {
            self.check_focus(now_us);
        }
        Ok(())
    }

    /// 前台判断：在前台就从保存的位置开始演奏，否则进入 WaitingFocus 并在 100ms 后再判断
    fn check_focus(&mut self, now_us: i64) {
        let foreground = self.probe.is_target_foreground();
        let Some(session) = self.session.as_mut() else {
            return;
        };
        if foreground {
            if session.origin_established {
                // 暂停或失去前台后的恢复：从保存的位置继续，不再等待启动缓冲
                session.t0_us = now_us - session.position_us;
                session.next_progress_us = now_us;
            } else if self.startup_settle_us == 0 {
                establish_origin(session, &mut self.log, 0, now_us, now_us);
            } else {
                // 全新的一次演奏：目标已就绪，先等启动缓冲，到期后才建立时钟原点
                session.target_ready_us = now_us;
                session.settle_until_us = Some(now_us + self.startup_settle_us);
            }
            self.set_state(PlayerState::Playing);
        } else {
            session.next_focus_poll_us = now_us + to_micros(FOCUS_POLL_INTERVAL);
            self.set_state(PlayerState::WaitingFocus);
        }
    }

    fn pause(&mut self, reason: PauseReason, now_us: i64) {
        let Some(session) = self.session.as_mut() else {
            return;
        };
        // 原点尚未建立（启动缓冲期间）时还没有播放过任何内容：位置为 0，恢复后仍按全新演奏处理
        let position_us = if session.origin_established {
            (now_us - session.t0_us).max(0)
        } else {
            session.settle_until_us = None;
            0
        };
        session.position_us = position_us;
        if let Err(error) = self.output.release_all() {
            self.fail(error);
            return;
        }
        self.set_state(PlayerState::Paused {
            reason,
            position_ms: micros_to_ms(position_us),
        });
    }

    /// 松开所有键并回到 Idle；发送过按键时输出 Summary（completed = false）。
    ///
    /// 松开失败时**不**报告成功：保留 `KeyboardOutput` 里的按下集合，丢弃会话，进入
    /// `Error{ code, message }`（状态事件会推送给前端），并把错误返回给调用方。这里不做隐式重试：
    /// 失败原样暴露，由调用方显式重试——再发一次 `Stop`（Error 状态下 `Stop` 会再次尝试松开，
    /// 成功后进入 Idle），或者直接 `Play`（`start()` 会先补发残留键的松开）。
    /// 失败时不输出 Summary，与其他进入 Error 的路径一致。
    fn stop(&mut self) -> Result<(), CoreError> {
        if matches!(self.state, PlayerState::Idle) {
            return Ok(());
        }
        if let Err(error) = self.output.release_all() {
            self.enter_error(&error);
            return Err(error);
        }
        if self.session.is_some() && self.log.events_sent() > 0 {
            self.emit_summary(false);
        }
        self.session = None;
        self.set_state(PlayerState::Idle);
        Ok(())
    }

    /// 失败路径：先尽力松开所有键，再进入 Error。尽力松开自身失败时按下集合同样保留，
    /// 之后可通过 `Stop` 或 `Play` 重试。
    fn fail(&mut self, error: CoreError) {
        let _ = self.output.release_all();
        self.enter_error(&error);
    }

    /// 丢弃会话并进入 Error；不碰按下集合。
    fn enter_error(&mut self, error: &CoreError) {
        self.session = None;
        self.set_state(PlayerState::Error {
            code: error.code.as_str().to_string(),
            message: error.message.clone(),
        });
    }

    fn advance_playing(&mut self, now_us: i64) -> Wake {
        let mut target_verified = false;
        if let Some(session) = self.session.as_ref()
            && !session.origin_established
        {
            let until_us = session.settle_until_us.unwrap_or(now_us);
            let latency_offset_us = session.latency_offset_us;
            if now_us < until_us {
                if latency_offset_us != 0 && !self.probe.is_target_foreground() {
                    let Some(session) = self.session.as_mut() else {
                        return Wake::WaitForCommand;
                    };
                    session.settle_until_us = None;
                    session.next_focus_poll_us = now_us + to_micros(FOCUS_POLL_INTERVAL);
                    let poll_us = session.next_focus_poll_us;
                    self.set_state(PlayerState::WaitingFocus);
                    return wake_at(poll_us);
                }
                if latency_offset_us == 0 {
                    return wake_at(until_us);
                }
                return wake_at(until_us.min(now_us + to_micros(FOCUS_POLL_INTERVAL)));
            }
            let ready_us = session.target_ready_us;
            if !self.probe.is_target_foreground() {
                // 缓冲期间目标丢失：什么都没有发送，回到等待前台；目标重新就绪后再等一次缓冲
                let Some(session) = self.session.as_mut() else {
                    return Wake::WaitForCommand;
                };
                session.settle_until_us = None;
                session.next_focus_poll_us = now_us + to_micros(FOCUS_POLL_INTERVAL);
                let poll_us = session.next_focus_poll_us;
                self.set_state(PlayerState::WaitingFocus);
                return wake_at(poll_us);
            }
            let settle_us = self.startup_settle_us;
            if let Some(session) = self.session.as_mut() {
                establish_origin(session, &mut self.log, settle_us, ready_us, now_us);
            }
            // 刚刚确认过前台：第一批事件不再重复检查，避免把检查成本算进第一个音
            target_verified = true;
        }
        let Some(session) = self.session.as_ref() else {
            return Wake::WaitForCommand;
        };
        let execution = Arc::clone(&session.execution);
        let events = &execution.events;
        let latency_offset_us = session.latency_offset_us;
        let mut t0_us = session.t0_us;
        let cursor_before = session.cursor;
        let mut cursor = cursor_before;

        // 长时间停顿后不补发积压：把 t0 平移到"最早到期的事件恰好此刻到期"，
        // 之后的事件保持原有间隔；进度和 positionMs 随 t0 平移保持连续。
        // 平移后的日志 lateness 都接近 0，计数进 Summary 才能看出发生过停顿
        if let Some(event) = events.get(cursor) {
            let lateness_us =
                now_us - (t0_us + ms_to_micros(event.t_ms) + session.latency_offset_us);
            if lateness_us > ms_to_micros(STALL_RESYNC_MS) {
                t0_us += lateness_us;
                self.log.mark_resync();
                if let Some(session) = self.session.as_mut() {
                    session.t0_us = t0_us;
                }
            }
        }
        let mut elapsed_us = now_us - t0_us;

        let is_due = |index: usize, elapsed_us: i64| {
            index < events.len()
                && ms_to_micros(events[index].t_ms) + latency_offset_us <= elapsed_us
        };

        // Do not catch up multiple overdue physical key transitions in one CPU burst. The
        // old loop could wake 30-80 ms late and send a note's key-down and key-up almost
        // back-to-back: the execution/UI showed the note, SendInput accepted both events,
        // but a native game or cloud/browser input poll could observe neither held state.
        // When at least two events are already overdue, shift the playback origin so only
        // the oldest event is due now and preserve the original spacing of everything after
        // it. Negative manual latency offsets intentionally pre-dispatch events and keep the
        // legacy semantics; the guard is for scheduler lateness, not calibration.
        if latency_offset_us >= 0
            && is_due(cursor, elapsed_us)
            && is_due(cursor + 1, elapsed_us)
            && let Some(event) = events.get(cursor)
        {
            let target_us = ms_to_micros(event.t_ms) + latency_offset_us;
            let catch_up_us = (elapsed_us - target_us).max(0);
            if catch_up_us > 0 {
                t0_us += catch_up_us;
                elapsed_us = now_us - t0_us;
                self.log.mark_resync();
                if let Some(session) = self.session.as_mut() {
                    session.t0_us = t0_us;
                }
            }
        }

        let due = |index: usize| is_due(index, elapsed_us);
        if (due(cursor) || latency_offset_us != 0)
            && !target_verified
            && !self.probe.is_target_foreground()
        {
            self.pause(PauseReason::FocusLost, now_us);
            return Wake::WaitForCommand;
        }
        if due(cursor) {
            // 每批事件发送前检查一次前台
            while due(cursor) {
                let event = &events[cursor];
                let pre_send_ms = self.clock_ms(t0_us);
                if let Err(error) = self.output.send(&event.up, &event.down) {
                    self.fail(error);
                    return Wake::WaitForCommand;
                }
                let sent_ms = self.clock_ms(t0_us);
                self.log.record_timed(
                    event.t_ms,
                    micros_to_ms(elapsed_us),
                    pre_send_ms,
                    sent_ms,
                    &event.up,
                    &event.down,
                );
                cursor += 1;
            }
        }

        let looping = execution.looped && !events.is_empty();
        let round_end_us = t0_us + loop_period_us(&execution);
        if cursor >= events.len() {
            // 本轮最后一个事件刚发完（或时间线为空）：松开所有键；不循环时立即结束
            if cursor_before < events.len() || events.is_empty() {
                if let Err(error) = self.output.release_all() {
                    self.fail(error);
                    return Wake::WaitForCommand;
                }
                if !looping {
                    if self.log.events_sent() > 0 {
                        self.emit_summary(true);
                    }
                    self.session = None;
                    self.set_state(PlayerState::Idle);
                    return Wake::WaitForCommand;
                }
            }
            // 循环：尾部休止结束后开始下一轮，t0 按周期累加，不受本轮延迟影响；
            // 停顿跨过多个周期时直接对齐到当前周期，只开始一轮，不连播积压的轮次
            // （该对齐属循环轮次语义，已有 { "loop": n } 标记，不计入 resync_count）
            if now_us >= round_end_us {
                let period_us = loop_period_us(&execution);
                let next_t0_us = round_end_us + (now_us - round_end_us) / period_us * period_us;
                self.log.mark_loop();
                if let Some(session) = self.session.as_mut() {
                    session.t0_us = next_t0_us;
                    session.cursor = 0;
                }
                return wake_at(next_t0_us + ms_to_micros(events[0].t_ms) + latency_offset_us);
            }
        }

        let progress_interval_us = self.progress_interval_us;
        let Some(session) = self.session.as_mut() else {
            return Wake::WaitForCommand;
        };
        session.cursor = cursor;
        if latency_offset_us != 0 {
            session.next_focus_poll_us = now_us + to_micros(FOCUS_POLL_INTERVAL);
        }
        let mut progress = None;
        if now_us >= session.next_progress_us {
            session.next_progress_us = now_us + progress_interval_us;
            let position_ms = micros_to_ms(elapsed_us);
            progress = Some(Progress {
                position_ms,
                source_position_ms: execution.source_start_ms + position_ms * execution.speed,
            });
        }
        let next_us = match events.get(cursor) {
            Some(event) => t0_us + ms_to_micros(event.t_ms) + latency_offset_us,
            None => round_end_us,
        };
        let next_focus_poll_us = if latency_offset_us != 0 {
            session.next_focus_poll_us
        } else {
            i64::MAX
        };
        let wake = wake_at(
            next_us
                .min(session.next_progress_us)
                .min(next_focus_poll_us),
        );
        if let Some(progress) = progress {
            self.sink.on_progress(&progress);
        }
        wake
    }

    fn emit_summary(&mut self, completed: bool) {
        let dropped = self
            .session
            .as_ref()
            .map_or(0, |session| session.execution.dropped);
        let summary = self.log.finish(completed, dropped, self.log_dir.as_deref());
        self.sink.on_summary(&summary);
    }

    /// 状态没有变化时不重复通知
    fn set_state(&mut self, state: PlayerState) {
        if self.state != state {
            self.state = state;
            self.sink.on_state(&self.state);
        }
    }
}

impl<B: InputBackend, P: WindowProbe, S: PlayerSink> Drop for PlayerCore<B, P, S> {
    fn drop(&mut self) {
        let _ = self.output.release_all();
    }
}
