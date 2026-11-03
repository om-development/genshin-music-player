//! 设置：数据结构与默认值、快捷键与设置校验、settings.json 读写。

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

use player_core::guard::WindowRule;
use player_core::model::CloudTuning;
use player_core::target::{TargetKind, TargetSelection};
use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::storage::write_atomic;

pub const MAX_COUNTDOWN_SEC: u32 = 10;
pub const MAX_HUMANIZE_MS: f64 = 30.0;
pub use player_core::player::{DEFAULT_STARTUP_SETTLE_MS, MAX_STARTUP_SETTLE_MS};

/// 全局热键，由 Rust 注册
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hotkeys {
    pub toggle: String,
    pub stop: String,
}

impl Default for Hotkeys {
    fn default() -> Self {
        Self {
            toggle: "F9".to_string(),
            stop: "F10".to_string(),
        }
    }
}

/// 窗口内快捷键，由前端监听
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortcuts {
    pub open_file: String,
    pub preview_toggle: String,
    pub preview_stop: String,
}

impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            open_file: "CmdOrCtrl+O".to_string(),
            preview_toggle: "Space".to_string(),
            preview_stop: "Escape".to_string(),
        }
    }
}

/// 与前端 `src/ipc/types.ts` 的 `Settings` / `DEFAULT_SETTINGS` 逐字段一致
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "RawSettings")]
pub struct Settings {
    pub hotkeys: Hotkeys,
    /// 旧版 settings.json 没有这个字段时用默认值补齐
    #[serde(default)]
    pub shortcuts: Shortcuts,
    /// 0..=10
    pub countdown_sec: u32,
    /// 演奏目标（Phase 3）。旧版 settings.json 的 `targetWindow` 在读取时迁移到这里，保存后不再写出 `targetWindow`
    pub target: TargetSelection,
    /// Per-built-in-target cloud offsets; missing entries default to zero.
    #[serde(default)]
    pub cloud_latency_offsets: BTreeMap<TargetKind, i16>,
    /// Per-built-in-target cloud-safe playback tuning; missing entries default to disabled.
    #[serde(default)]
    pub cloud_tuning: BTreeMap<TargetKind, CloudTuning>,
    /// 0..=30
    pub default_humanize_ms: f64,
    pub write_execution_log: bool,
    /// 模拟发声：开启后"演奏"不向游戏发键，改由前端用合成音色播放；旧版 settings.json 没有该字段时补默认值
    #[serde(default)]
    pub simulate_sound: bool,
    /// 和弦键匹配（M6）：关闭后和弦乐器不再使用和弦键，全部逐音按下；旧版 settings.json 没有该字段时补默认值 true
    #[serde(default = "default_use_chord_keys")]
    pub use_chord_keys: bool,
    /// 演奏启动缓冲（毫秒，0..=500，0 关闭）：全新开始一次演奏时，目标就绪后先等这么久再开始播放时钟。
    /// 这是对部分 Windows/浏览器环境下首个事件不稳定的缓解措施，不是已证实的延迟修复。
    /// 旧版 settings.json 没有该字段时补默认值 150
    #[serde(default = "default_startup_settle_ms")]
    pub startup_settle_ms: u32,
    /// Composer loopback port. None means select once on first launch, then persist the selected port.
    #[serde(default)]
    pub composer_port: Option<u16>,
}

fn default_use_chord_keys() -> bool {
    true
}

fn default_startup_settle_ms() -> u32 {
    DEFAULT_STARTUP_SETTLE_MS
}

/// settings.json 的读取形状：同时接受新字段 `target` 和旧字段 `targetWindow`。
/// 两者都有时以 `target` 为准；都没有时用默认目标（原神本地）。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSettings {
    hotkeys: Hotkeys,
    #[serde(default)]
    shortcuts: Shortcuts,
    countdown_sec: u32,
    #[serde(default)]
    target: Option<TargetSelection>,
    #[serde(default)]
    target_window: Option<WindowRule>,
    #[serde(default)]
    cloud_latency_offsets: BTreeMap<TargetKind, i16>,
    #[serde(default)]
    cloud_tuning: BTreeMap<TargetKind, CloudTuning>,
    default_humanize_ms: f64,
    write_execution_log: bool,
    #[serde(default)]
    simulate_sound: bool,
    #[serde(default = "default_use_chord_keys")]
    use_chord_keys: bool,
    #[serde(default = "default_startup_settle_ms")]
    startup_settle_ms: u32,
    #[serde(default)]
    composer_port: Option<u16>,
}

impl From<RawSettings> for Settings {
    fn from(raw: RawSettings) -> Self {
        let target = raw
            .target
            .or_else(|| raw.target_window.as_ref().map(TargetSelection::from_legacy))
            .unwrap_or_default();
        Self {
            hotkeys: raw.hotkeys,
            shortcuts: raw.shortcuts,
            countdown_sec: raw.countdown_sec,
            target,
            cloud_latency_offsets: raw.cloud_latency_offsets,
            cloud_tuning: raw.cloud_tuning,
            default_humanize_ms: raw.default_humanize_ms,
            write_execution_log: raw.write_execution_log,
            simulate_sound: raw.simulate_sound,
            use_chord_keys: raw.use_chord_keys,
            startup_settle_ms: raw.startup_settle_ms,
            composer_port: raw.composer_port,
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            hotkeys: Hotkeys::default(),
            shortcuts: Shortcuts::default(),
            countdown_sec: 3,
            target: TargetSelection::default(),
            cloud_latency_offsets: BTreeMap::new(),
            cloud_tuning: BTreeMap::new(),
            default_humanize_ms: 0.0,
            write_execution_log: true,
            simulate_sound: false,
            use_chord_keys: true,
            startup_settle_ms: DEFAULT_STARTUP_SETTLE_MS,
            composer_port: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShortcutScope {
    /// 全局热键
    Global,
    /// 窗口内快捷键
    Window,
}

/// 修饰键只能按这个顺序书写
pub const SHORTCUT_MODIFIERS: [&str; 4] = ["CmdOrCtrl", "Ctrl", "Alt", "Shift"];
const STANDALONE_KEYS: [&str; 3] = ["Space", "Escape", "Enter"];

fn is_function_key(key: &str) -> bool {
    (1..=12).any(|number| key == format!("F{number}"))
}

/// 快捷键字符串 `[修饰键+]*主键` 的校验，规则、判断顺序与中文原因与前端 `src/lib/shortcuts.ts` 的
/// `validateShortcut` 逐字一致：空值 → 空段 → 修饰键（不支持、重复、顺序）→ CmdOrCtrl 与 Ctrl 同时出现
/// → 主键不支持 → 全局热键使用 Space / Escape / Enter → 这三个键带修饰键 → 字母数字不带修饰键。
pub fn validate_shortcut(value: &str, scope: ShortcutScope) -> Result<(), String> {
    if value.is_empty() {
        return Err("Shortcut cannot be empty".to_string());
    }
    let parts: Vec<&str> = value.split('+').collect();
    if parts.iter().any(|part| part.is_empty()) {
        return Err(format!("Invalid shortcut format '{value}'"));
    }
    let (key, modifiers) = parts
        .split_last()
        .expect("split always returns at least one segment");

    let mut previous: Option<usize> = None;
    for modifier in modifiers {
        let Some(index) = SHORTCUT_MODIFIERS.iter().position(|m| m == modifier) else {
            return Err(format!("Unsupported modifier '{modifier}'"));
        };
        if previous == Some(index) {
            return Err(format!("Duplicate modifier '{modifier}'"));
        }
        if previous.is_some_and(|previous| index < previous) {
            return Err("Modifiers must be ordered CmdOrCtrl, Ctrl, Alt, Shift".to_string());
        }
        previous = Some(index);
    }
    if modifiers.contains(&"CmdOrCtrl") && modifiers.contains(&"Ctrl") {
        return Err("CmdOrCtrl and Ctrl cannot be used together".to_string());
    }

    let is_letter_or_digit = key.len() == 1
        && key
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    let is_standalone = STANDALONE_KEYS.contains(key);
    if !is_letter_or_digit && !is_standalone && !is_function_key(key) {
        return Err(format!(
            "Unsupported key '{key}'; use only A–Z, 0–9, F1–F12, Space, Escape, Enter"
        ));
    }
    if is_standalone && scope == ShortcutScope::Global {
        return Err(format!("{key} cannot be used as a global hotkey"));
    }
    if is_standalone && !modifiers.is_empty() {
        return Err(format!("{key} cannot be combined with modifiers"));
    }
    if is_letter_or_digit && modifiers.is_empty() {
        return Err("Letter and digit keys require a modifier".to_string());
    }
    Ok(())
}

/// 5 个快捷键：(名称，取值，范围)，名称与前端 SHORTCUT_FIELDS 的 label 一致
pub fn shortcut_fields(settings: &Settings) -> [(&'static str, &str, ShortcutScope); 5] {
    [
        (
            "Start / Pause / Resume",
            &settings.hotkeys.toggle,
            ShortcutScope::Global,
        ),
        ("Stop", &settings.hotkeys.stop, ShortcutScope::Global),
        (
            "Open file",
            &settings.shortcuts.open_file,
            ShortcutScope::Window,
        ),
        (
            "Start / stop preview",
            &settings.shortcuts.preview_toggle,
            ShortcutScope::Window,
        ),
        (
            "Stop preview",
            &settings.shortcuts.preview_stop,
            ShortcutScope::Window,
        ),
    ]
}

/// save_settings 与读取 settings.json 时的完整校验，失败时返回 SETTINGS_INVALID
pub fn validate_settings(settings: &Settings) -> Result<(), AppError> {
    if settings.countdown_sec > MAX_COUNTDOWN_SEC {
        return Err(AppError::settings_invalid(
            "Countdown must be between 0 and 10 seconds",
        ));
    }
    if settings.startup_settle_ms > MAX_STARTUP_SETTLE_MS {
        return Err(AppError::settings_invalid(format!(
            "Playback startup settle must be between 0 and {MAX_STARTUP_SETTLE_MS} ms"
        )));
    }
    if !(settings.default_humanize_ms.is_finite()
        && (0.0..=MAX_HUMANIZE_MS).contains(&settings.default_humanize_ms))
    {
        return Err(AppError::settings_invalid(
            "Default humanization must be between 0 and 30 ms",
        ));
    }
    settings.target.validate().map_err(|reason| {
        AppError::settings_invalid(format!("Invalid playback target: {reason}"))
    })?;
    if settings
        .cloud_latency_offsets
        .iter()
        .any(|(_, offset)| !(-200..=500).contains(offset))
    {
        return Err(AppError::settings_invalid(
            "Cloud latency offsets must be between -200 and 500 ms",
        ));
    }
    if settings
        .cloud_latency_offsets
        .contains_key(&TargetKind::NativeGenshin)
        || settings
            .cloud_tuning
            .contains_key(&TargetKind::NativeGenshin)
        || settings.cloud_tuning.contains_key(&TargetKind::AutoDetect)
        || settings
            .cloud_latency_offsets
            .contains_key(&TargetKind::AutoDetect)
    {
        return Err(AppError::settings_invalid(
            "Cloud settings cannot be configured for Native Genshin or Auto Detect",
        ));
    }
    if settings.cloud_tuning.values().any(|tuning| {
        tuning.minimum_key_duration_ms > player_core::timeline::MAX_CLOUD_MIN_KEY_DURATION_MS
            || tuning.chord_spread_ms > player_core::timeline::MAX_CLOUD_CHORD_SPREAD_MS
            || tuning.rapid_repeat_gap_ms > player_core::timeline::MAX_CLOUD_RAPID_REPEAT_GAP_MS
    }) {
        return Err(AppError::settings_invalid(
            "Cloud tuning must be within the supported bounds: 0-200 ms minimum duration, 0-100 ms chord spread, and 0-200 ms rapid-repeat gap",
        ));
    }
    let fields = shortcut_fields(settings);
    for (label, value, scope) in fields {
        validate_shortcut(value, scope).map_err(|reason| {
            AppError::settings_invalid(format!("Invalid shortcut for '{label}': {reason}"))
        })?;
    }
    for (index, (first_label, first_value, _)) in fields.iter().enumerate() {
        for (second_label, second_value, _) in &fields[index + 1..] {
            if first_value == second_value {
                return Err(AppError::settings_invalid(format!(
                    "'{first_label}' and '{second_label}' use the same shortcut ({first_value})"
                )));
            }
        }
    }
    Ok(())
}

/// 读取结果；warning 不为空时要写入 startupWarnings
#[derive(Debug, Clone, PartialEq)]
pub struct LoadedSettings {
    pub settings: Settings,
    pub warning: Option<String>,
}

/// Read settings.json. Missing files use defaults; unreadable files stay untouched; malformed files are backed up before defaults are used.
pub fn load_settings(path: &Path) -> LoadedSettings {
    let defaults = |warning: Option<String>| LoadedSettings {
        settings: Settings::default(),
        warning,
    };
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return defaults(None),
        Err(error) => {
            return defaults(Some(format!(
                "Could not read the settings file ({error}); using default settings for this session"
            )));
        }
    };
    let reason = match serde_json::from_str::<Settings>(&text) {
        Ok(settings) => match validate_settings(&settings) {
            Ok(()) => {
                return LoadedSettings {
                    settings,
                    warning: None,
                };
            }
            Err(error) => error.message,
        },
        Err(error) => error.to_string(),
    };
    let backup = path.with_file_name("settings.json.bak");
    let warning = if backup.exists() {
        format!(
            "The settings file is corrupted ({reason}); preserved the original and an existing settings.json.bak, using defaults for this session"
        )
    } else {
        match fs::copy(path, &backup) {
            Ok(_) => format!(
                "The settings file is corrupted ({reason}); preserved a copy at settings.json.bak and restored defaults for this session"
            ),
            Err(error) => format!(
                "The settings file is corrupted ({reason}); using defaults for this session. Backup failed: {error}"
            ),
        }
    };
    defaults(Some(warning))
}

/// 先写临时文件再重命名
pub fn save_settings_file(path: &Path, settings: &Settings) -> Result<(), AppError> {
    let mut json = serde_json::to_string_pretty(settings).map_err(AppError::storage_io)?;
    json.push('\n');
    write_atomic(path, json.as_bytes()).map_err(AppError::storage_io)
}
