//! Player：在独立线程中驱动 PlayerCore。等待命令通道时顺便计时，最后 2ms 自旋补齐。

use std::io;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::{self, JoinHandle, ThreadId};
use std::time::{Duration, Instant};

use super::core::{PlayerConfig, PlayerCore, Wake};
use super::state::{Command, PlayerSink, PlayerState};
use crate::error::CoreError;
use crate::guard::WindowProbe;
use crate::input::{InputBackend, KeyboardOutput};
use crate::platform::{HighResTimer, TimerResolutionGuard, WakeEvent, raise_thread_priority};

/// 粗等待提前结束的时间，剩下的靠自旋补齐
pub const SPIN_WINDOW: Duration = Duration::from_millis(2);

struct Request {
    command: Command,
    reply: Sender<Result<(), CoreError>>,
}

/// 调度线程驱动 [`PlayerCore`] 并在其上同步调用 sink 的回调（见 [`PlayerSink`]）。
/// `Player` 本身是 `Send + Sync`，可以直接用 `Arc` 在多处共享，不需要再包一层 `Mutex`。
pub struct Player {
    tx: Sender<Request>,
    state: Arc<Mutex<PlayerState>>,
    join: Option<JoinHandle<()>>,
    /// 唤醒正在高精度计时器上粗等待的播放线程；没有高精度计时器时为 None（走 `recv_timeout`）
    wake: Option<Arc<WakeEvent>>,
    /// 播放线程的 id，用来在 `send`/`drop` 时判断"是不是在自己等自己"
    player_thread_id: ThreadId,
}

impl Player {
    /// 创建播放线程；系统无法创建线程时返回错误，不 panic
    pub fn spawn<B, P, S>(
        output: KeyboardOutput<B>,
        probe: P,
        sink: S,
        config: PlayerConfig,
    ) -> io::Result<Player>
    where
        B: InputBackend + 'static,
        P: WindowProbe + 'static,
        S: PlayerSink + 'static,
    {
        let (tx, rx) = mpsc::channel();
        let state = Arc::new(Mutex::new(PlayerState::Idle));
        let shared = Arc::clone(&state);
        let wake = WakeEvent::new().map(Arc::new);
        let thread_wake = wake.clone();
        let join = thread::Builder::new()
            .name("gm-player".to_string())
            .spawn(move || {
                let core = PlayerCore::new(output, probe, sink, config);
                run(core, &rx, &shared, thread_wake.as_deref());
            })?;
        let player_thread_id = join.thread().id();
        Ok(Player {
            tx,
            state,
            join: Some(join),
            wake,
            player_thread_id,
        })
    }

    /// 等播放线程处理完这条命令后返回结果（Play 的忙碌检查在线程内完成）。
    ///
    /// 绝不能在 [`PlayerSink`] 回调里同步调用本方法：回调本身运行在播放线程上，
    /// 而这次调用要等的正是播放线程处理完当前命令——播放线程在等自己，会永久卡死
    /// （可能还按着没松开的键）。检测到这种情况会立即返回 `INVALID_STATE` 错误，
    /// 不会等待、也不会把命令放进队列。
    pub fn send(&self, command: Command) -> Result<(), CoreError> {
        if thread::current().id() == self.player_thread_id {
            return Err(CoreError::invalid_state(
                "send commands from inside the playback thread",
            ));
        }
        let (reply, response) = mpsc::channel();
        self.tx
            .send(Request { command, reply })
            .map_err(|_| CoreError::player_panic())?;
        self.wake_player();
        response.recv().map_err(|_| CoreError::player_panic())?
    }

    /// 命令已入队：打断播放线程在高精度计时器上的粗等待
    fn wake_player(&self) {
        if let Some(wake) = &self.wake {
            wake.signal();
        }
    }

    /// 最近一次状态的快照
    pub fn state(&self) -> PlayerState {
        self.state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        // 同样要考虑在播放线程上被 drop 的情况（例如 sink 持有了最后一份引用）：
        // 只能异步通知关闭，不能等回复，更不能 join 自己所在的线程。
        if thread::current().id() == self.player_thread_id {
            let (reply, _response) = mpsc::channel();
            let _ = self.tx.send(Request {
                command: Command::Shutdown,
                reply,
            });
            self.wake_player();
            return;
        }
        let _ = self.send(Command::Shutdown);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

enum Waited {
    Request(Request),
    Deadline,
    Disconnected,
}

fn run<B, P, S>(
    mut core: PlayerCore<B, P, S>,
    requests: &Receiver<Request>,
    shared: &Mutex<PlayerState>,
    wake_event: Option<&WakeEvent>,
) where
    B: InputBackend,
    P: WindowProbe,
    S: PlayerSink,
{
    raise_thread_priority();
    let clock = Instant::now();
    core.set_clock(move || clock.elapsed());
    let mut timer: Option<TimerResolutionGuard> = None;
    // 计时器和唤醒事件必须成对可用：只有计时器没有事件就退回 recv_timeout，保证命令能及时打断等待
    let hr_timer = wake_event.and_then(|_| HighResTimer::new());
    loop {
        let wake = guarded(&mut core, |core| core.advance(clock.elapsed()))
            .unwrap_or(Wake::WaitForCommand);
        publish(&core, shared, &mut timer);
        let request = match wait(requests, wake, clock, hr_timer.as_ref().zip(wake_event)) {
            Waited::Request(request) => request,
            Waited::Deadline => continue,
            Waited::Disconnected => break,
        };
        let shutdown = matches!(request.command, Command::Shutdown);
        let result = guarded(&mut core, |core| {
            core.handle(request.command, clock.elapsed())
        })
        .unwrap_or_else(|| Err(CoreError::player_panic()));
        publish(&core, shared, &mut timer);
        let _ = request.reply.send(result);
        if shutdown {
            break;
        }
    }
}

/// 在 catch_unwind 中执行；panic 时让 PlayerCore 进入 Error{PLAYER_PANIC} 并返回 None
fn guarded<B, P, S, T>(
    core: &mut PlayerCore<B, P, S>,
    action: impl FnOnce(&mut PlayerCore<B, P, S>) -> T,
) -> Option<T>
where
    B: InputBackend,
    P: WindowProbe,
    S: PlayerSink,
{
    match catch_unwind(AssertUnwindSafe(|| action(core))) {
        Ok(value) => Some(value),
        Err(_) => {
            let _ = catch_unwind(AssertUnwindSafe(|| core.handle_panic()));
            None
        }
    }
}

/// 更新状态快照；倒计时、等待前台、演奏中持有计时器精度守卫
fn publish<B, P, S>(
    core: &PlayerCore<B, P, S>,
    shared: &Mutex<PlayerState>,
    timer: &mut Option<TimerResolutionGuard>,
) where
    B: InputBackend,
    P: WindowProbe,
    S: PlayerSink,
{
    let state = core.state();
    let needs_precision = matches!(
        state,
        PlayerState::Countdown { .. } | PlayerState::WaitingFocus | PlayerState::Playing
    );
    if needs_precision {
        timer.get_or_insert_with(TimerResolutionGuard::acquire);
    } else {
        *timer = None;
    }
    *shared.lock().unwrap_or_else(PoisonError::into_inner) = state.clone();
}

/// 粗等待：等命令，最多等到 deadline 前 2ms；超时后自旋到 deadline。
///
/// 有高精度计时器时用它做粗等待（`recv_timeout` 的唤醒精度取决于系统计时器精度，
/// 回落到 15.6ms 时平均晚醒 8ms，超过自旋窗口，事件整体偏晚）。命令入队后
/// [`Player::send`] 会触发唤醒事件，所以命令照样立刻打断等待。
fn wait(
    requests: &Receiver<Request>,
    wake: Wake,
    clock: Instant,
    hr_timer: Option<(&HighResTimer, &WakeEvent)>,
) -> Waited {
    let deadline = match wake {
        Wake::WaitForCommand => {
            return match requests.recv() {
                Ok(request) => Waited::Request(request),
                Err(_) => Waited::Disconnected,
            };
        }
        Wake::At(deadline) => deadline,
    };
    let coarse_deadline = deadline.saturating_sub(SPIN_WINDOW);
    let now = clock.elapsed();
    if let Some((timer, wake_event)) = hr_timer {
        loop {
            match requests.try_recv() {
                Ok(request) => return Waited::Request(request),
                Err(TryRecvError::Disconnected) => return Waited::Disconnected,
                Err(TryRecvError::Empty) => {}
            }
            let now = clock.elapsed();
            if now >= coarse_deadline {
                break;
            }
            timer.sleep_or_wake(coarse_deadline - now, wake_event);
        }
    } else if coarse_deadline > now {
        match requests.recv_timeout(coarse_deadline - now) {
            Ok(request) => return Waited::Request(request),
            Err(RecvTimeoutError::Disconnected) => return Waited::Disconnected,
            Err(RecvTimeoutError::Timeout) => {}
        }
    } else {
        match requests.try_recv() {
            Ok(request) => return Waited::Request(request),
            Err(TryRecvError::Disconnected) => return Waited::Disconnected,
            Err(TryRecvError::Empty) => {}
        }
    }
    while clock.elapsed() < deadline {
        std::hint::spin_loop();
    }
    Waited::Deadline
}
