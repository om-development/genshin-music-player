//! AppState：IPC 命令与全局热键共用的应用状态。所有方法都不依赖 AppHandle，可以在测试中用 Mock 播放器驱动。
//!
//! 锁的约定：`current`、`settings`、`target`（选择） 只在命令线程和热键回调中短暂持有，持有期间不调用
//! `Player::send`；播放线程（PlayerSink 回调）不访问 AppState，避免与等待 `send` 返回的线程互相等待。

use std::sync::{Arc, Mutex, PoisonError, RwLock};

use player_core::error::CoreError;
use player_core::guard::WindowInfo;
use player_core::model::{ExecutionParams, ExecutionTimeline, KeyTimeline};
use player_core::platform;
use player_core::player::{Command, Player, PlayerConfig, PlayerState};
use player_core::target::{
    Detection, SupportStatus, TargetKind, TargetMonitor, TargetResolution, TargetSelection,
    TitleBinding, WindowMatchRule, profile,
};
use player_core::timeline::build_execution;
use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppErrorCode};
use crate::hotkeys::{HotkeyAction, HotkeyRegistrar, register_missing_hotkeys, replace_hotkeys};
use crate::input_environment::{self, InputEnvironmentStatus};
use crate::settings::{MAX_COUNTDOWN_SEC, Settings, save_settings_file, validate_settings};
use crate::storage::{self, AppPaths, CustomInstrumentList};

/// `get_env` 的返回值
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvInfo {
    /// `windows` / `macos` / `linux`
    pub platform: &'static str,
    /// `windows` / `macos` / `mock`
    pub backend: &'static str,
    /// 只有 Windows 上有值
    pub elevated: Option<bool>,
    /// 只有 macOS 上有值：是否已授予辅助功能权限（CGEvent 发键的前提）
    pub trusted: Option<bool>,
    pub app_version: String,
    pub data_dir: String,
    pub logs_dir: String,
    pub startup_warnings: Vec<String>,
}

pub fn current_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

/// 写执行日志时日志目录为 logs_dir，否则不写
pub fn log_dir_for(settings: &Settings, paths: &AppPaths) -> Option<std::path::PathBuf> {
    settings.write_execution_log.then(|| paths.logs_dir.clone())
}

pub fn player_config(settings: &Settings, paths: &AppPaths) -> PlayerConfig {
    PlayerConfig {
        log_dir: log_dir_for(settings, paths),
        startup_settle_ms: settings.startup_settle_ms,
        ..PlayerConfig::default()
    }
}

pub struct AppState {
    /// `Player` 本身是 `Send + Sync`，不需要再包 `Mutex`
    pub player: Player,
    /// 输入后端名称：`windows` / `macos` / `mock`
    pub backend: &'static str,
    /// 最近一次 build_execution 的结果，play 与热键使用
    pub current: Mutex<Option<Arc<ExecutionTimeline>>>,
    pub settings: RwLock<Settings>,
    /// 与播放线程里的 TargetProbe 共享当前目标选择，保存设置后立即生效
    pub target: TargetMonitor,
    pub paths: AppPaths,
    pub startup_warnings: Vec<String>,
}

/// `get_target_status` 的返回值：当前选择、支持状态、前台判定和可见窗口里的检测结果
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetStatus {
    pub selection: TargetSelection,
    /// 当前选择的支持状态（没有真机验证证据就是 notTested）
    pub support: SupportStatus,
    /// 此刻前台窗口是否是目标
    pub foreground: TargetResolution,
    /// 在所有可见窗口里找到的目标
    pub detection: Detection,
}

impl AppState {
    pub fn new(
        player: Player,
        backend: &'static str,
        settings: Settings,
        target: TargetMonitor,
        paths: AppPaths,
        startup_warnings: Vec<String>,
    ) -> Self {
        Self {
            player,
            backend,
            current: Mutex::new(None),
            settings: RwLock::new(settings),
            target,
            paths,
            startup_warnings,
        }
    }

    /// 目标状态：只读，不影响播放线程里的会话锁
    pub fn target_status(&self) -> TargetStatus {
        let selection = self.target.selection();
        TargetStatus {
            support: profile::support_status(selection.kind),
            foreground: self.target.foreground_now(),
            detection: self.target.detect(),
            selection,
        }
    }

    /// 自定义窗口选择器的数据源：当前可见窗口
    pub fn list_windows(&self) -> Vec<WindowInfo> {
        self.target.visible_windows()
    }

    /// 由所选窗口生成自定义目标（只生成，不保存；由前端放进设置草稿，保存时才生效）。
    /// 窗口信息来自 `list_windows`，其中没有窗口句柄。
    pub fn build_custom_target(
        &self,
        name: &str,
        window: &WindowInfo,
        binding: &TitleBinding,
        cloud_latency_offset_ms: Option<i16>,
    ) -> Result<TargetSelection, AppError> {
        let rule = WindowMatchRule::from_window(window, binding).map_err(|reason| {
            AppError::settings_invalid(format!("Invalid custom window: {reason}"))
        })?;
        let mut selection = TargetSelection::custom(name.trim(), rule);
        if let Some(custom) = selection.custom.as_mut() {
            custom.cloud_latency_offset_ms = cloud_latency_offset_ms.unwrap_or(0);
        }
        selection.validate().map_err(|reason| {
            AppError::settings_invalid(format!("Invalid custom window: {reason}"))
        })?;
        Ok(selection)
    }

    pub fn env_info(&self, app_version: &str, elevated: Option<bool>) -> EnvInfo {
        EnvInfo {
            platform: current_platform(),
            backend: self.backend,
            elevated,
            trusted: platform::is_trusted(),
            app_version: app_version.to_string(),
            data_dir: self.paths.data_dir.to_string_lossy().into_owned(),
            logs_dir: self.paths.logs_dir.to_string_lossy().into_owned(),
            startup_warnings: self.startup_warnings.clone(),
        }
    }

    pub fn input_environment(&self) -> InputEnvironmentStatus {
        input_environment::detect(self.target.foreground_now().is_matched())
    }

    fn require_safe_input_environment(&self) -> Result<(), AppError> {
        // Mock/non-Windows backends are not blocked. On Windows, the preflight is
        // intentionally fresh for every start/toggle so exiting an input tool or
        // changing ENG/VIE takes effect immediately without restarting GMS.
        if self.backend != "windows" {
            return Ok(());
        }
        let status = self.input_environment();
        if status.blocks_playback() {
            return Err(AppError::input_environment_unsafe(status.message));
        }
        Ok(())
    }

    pub fn settings(&self) -> Settings {
        self.settings
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn current(&self) -> Option<Arc<ExecutionTimeline>> {
        self.current
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// 生成执行时间线并缓存为"当前演奏"。空时间线在这里拦截：
    /// 否则 range.endMs 取 durationMs = 0 时会因为 endMs > startMs 不成立报 PARAMS_INVALID，提示不直观。
    pub fn build_execution(
        &self,
        timeline: &KeyTimeline,
        params: &ExecutionParams,
    ) -> Result<ExecutionTimeline, AppError> {
        if timeline.presses.is_empty()
            || timeline.duration_ms.is_nan()
            || timeline.duration_ms <= 0.0
        {
            return Err(AppError::timeline_invalid(
                "The score has no playable keys. Import a score and select a track first",
            ));
        }
        let execution = build_execution(timeline, params)?;
        *self.current.lock().unwrap_or_else(PoisonError::into_inner) =
            Some(Arc::new(execution.clone()));
        Ok(execution)
    }

    /// 演奏"当前演奏"；不传倒计时时用设置里的值；显式传入的倒计时超过 MAX_COUNTDOWN_SEC 时返回参数错误
    fn cloud_latency_offset_ms(&self) -> i16 {
        let settings = self.settings();
        match settings.target.kind {
            TargetKind::BraveAnyTab => settings
                .cloud_latency_offsets
                .get(&TargetKind::BraveAnyTab)
                .copied()
                .unwrap_or(0),
            TargetKind::GeForceNow => settings
                .cloud_latency_offsets
                .get(&TargetKind::GeForceNow)
                .copied()
                .unwrap_or(0),
            TargetKind::GenshinCloudDesktop => settings
                .cloud_latency_offsets
                .get(&TargetKind::GenshinCloudDesktop)
                .copied()
                .unwrap_or(0),
            TargetKind::BrowserCloud => settings
                .cloud_latency_offsets
                .get(&TargetKind::BrowserCloud)
                .copied()
                .unwrap_or(0),
            TargetKind::CustomWindow => settings
                .target
                .custom
                .as_ref()
                .map_or(0, |custom| custom.cloud_latency_offset_ms),
            TargetKind::NativeGenshin | TargetKind::AutoDetect => 0,
        }
    }

    pub fn play(&self, countdown_sec: Option<u32>) -> Result<(), AppError> {
        let execution = self.current().ok_or_else(AppError::no_execution)?;
        self.require_safe_input_environment()?;
        let countdown_sec = match countdown_sec {
            Some(seconds) if seconds > MAX_COUNTDOWN_SEC => {
                return Err(AppError::params_invalid(format!(
                    "Countdown cannot exceed {MAX_COUNTDOWN_SEC} seconds"
                )));
            }
            Some(seconds) => seconds,
            None => self.settings().countdown_sec,
        };
        self.send(Command::Play {
            execution,
            countdown_sec,
            latency_offset_ms: self.cloud_latency_offset_ms(),
        })
    }

    pub fn pause(&self) -> Result<(), AppError> {
        self.send(Command::Pause)
    }

    pub fn resume(&self) -> Result<(), AppError> {
        self.require_safe_input_environment()?;
        self.send(Command::Resume)
    }

    pub fn stop(&self) -> Result<(), AppError> {
        self.send(Command::Stop)
    }

    /// 退出流程里的 stop：不阻塞退出、不弹窗，松键失败时只写一行 stderr，而不是静默丢弃。
    /// `INVALID_STATE`（例如在播放线程内调用）是退出流程里的常规情况，不记录。
    pub fn stop_for_exit(&self) {
        if let Err(error) = self.stop()
            && error.code != AppErrorCode::InvalidState
        {
            eprintln!(
                "Failed to stop playback on exit; some keys may still be held: {} ({})",
                error.message,
                error.code.as_str()
            );
        }
    }

    pub fn player_state(&self) -> PlayerState {
        self.player.state()
    }

    /// 全局热键：toggle 发送 Toggle（带当前演奏与设置里的倒计时），stop 发送 Stop
    pub fn handle_hotkey(&self, action: HotkeyAction) -> Result<(), AppError> {
        match action {
            HotkeyAction::Toggle => {
                // Toggle while actively playing is a pause and must remain available even
                // if the input environment changed. Only guard states that can start/resume
                // dispatching keys.
                if !matches!(self.player_state(), PlayerState::Playing) {
                    self.require_safe_input_environment()?;
                }
                self.send(Command::Toggle {
                    execution: self.current(),
                    countdown_sec: self.settings().countdown_sec,
                    latency_offset_ms: self.cloud_latency_offset_ms(),
                })
            }
            HotkeyAction::Stop => self.stop(),
        }
    }

    /// 校验 → 处理热键 → 写文件 → 更新窗口规则、内存设置和执行日志目录。返回实际保存的设置。
    ///
    /// 磁盘是事实来源：只有设置文件写成功之后，内存设置、窗口规则和播放器的日志目录才会改变。
    /// 写文件失败时（磁盘满、目录被占用、权限不足……）这些都保持旧值，已经换成新热键的也会换回旧热键，
    /// 因此运行中的行为不会与下次启动时从磁盘读到的设置不一致。
    ///
    /// 热键处理分两种情况：热键有变化时重新注册（失败时恢复旧热键并报错，见 `replace_hotkeys`）；
    /// 热键没变化时只尽力补注册当前未注册的键（见 `register_missing_hotkeys`），不因为某个热键仍被
    /// 占用（例如启动时就注册失败、此刻仍未释放）就拒绝保存其他跟热键无关的设置改动。
    pub fn save_settings(
        &self,
        settings: Settings,
        registrar: &impl HotkeyRegistrar,
    ) -> Result<Settings, AppError> {
        validate_settings(&settings)?;
        let old = self.settings();
        // 演奏中（含倒计时、等待前台、暂停）不换目标：换目标意味着换了"允许发键的窗口"，必须从空闲状态开始
        if old.target != settings.target
            && !matches!(
                self.player_state(),
                PlayerState::Idle | PlayerState::Error { .. }
            )
        {
            return Err(AppError::from(CoreError::player_busy()));
        }
        let hotkeys_changed = old.hotkeys != settings.hotkeys;
        if hotkeys_changed {
            replace_hotkeys(registrar, &old.hotkeys, &settings.hotkeys)?;
        } else {
            register_missing_hotkeys(registrar, &settings.hotkeys);
        }
        if let Err(error) = save_settings_file(&self.paths.settings_file, &settings) {
            if hotkeys_changed
                && let Err(restore) = replace_hotkeys(registrar, &settings.hotkeys, &old.hotkeys)
            {
                // 热键换回旧值本身也失败（旧热键此刻被占用）：两个原因都要让用户看到
                return Err(AppError::new(
                    error.code,
                    format!("{}；{}", error.message, restore.message),
                ));
            }
            return Err(error);
        }
        self.target.set_selection(settings.target.clone());
        *self
            .settings
            .write()
            .unwrap_or_else(PoisonError::into_inner) = settings.clone();
        self.send(Command::SetLogDir {
            log_dir: log_dir_for(&settings, &self.paths),
        })?;
        self.send(Command::SetStartupSettle {
            startup_settle_ms: settings.startup_settle_ms,
        })?;
        Ok(settings)
    }

    pub fn list_custom_instruments(&self) -> CustomInstrumentList {
        storage::list_custom_instruments(&self.paths.instruments_dir)
    }

    pub fn save_custom_instrument(&self, profile: &Value) -> Result<(), AppError> {
        storage::save_custom_instrument(&self.paths.instruments_dir, profile)
    }

    pub fn delete_custom_instrument(&self, id: &str) -> Result<(), AppError> {
        storage::delete_custom_instrument(&self.paths.instruments_dir, id)
    }

    fn send(&self, command: Command) -> Result<(), AppError> {
        self.player.send(command).map_err(AppError::from)
    }
}
