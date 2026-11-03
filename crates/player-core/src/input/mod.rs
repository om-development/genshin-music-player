//! 键盘输出：InputBackend 抽象、记录按下状态的 KeyboardOutput、平台无关的按键动作组装。

use std::collections::BTreeSet;

use crate::error::CoreError;
use crate::keymap::{KeyInfo, resolve_key};

#[cfg(target_os = "macos")]
pub mod macos;
pub mod mock;
#[cfg(windows)]
pub mod windows;

/// 与 Win32 `KEYEVENTF_EXTENDEDKEY` 取值相同
pub const FLAG_EXTENDED_KEY: u32 = 0x0001;
/// 与 Win32 `KEYEVENTF_KEYUP` 取值相同
pub const FLAG_KEY_UP: u32 = 0x0002;
/// 与 Win32 `KEYEVENTF_SCANCODE` 取值相同
pub const FLAG_SCANCODE: u32 = 0x0008;

pub trait InputBackend: Send {
    /// 同一次调用中先发 up 再发 down；实现必须保持顺序。Windows 后端会为真实输入可靠性分开发送并微量间隔。
    fn send_raw(&mut self, up: &[KeyInfo], down: &[KeyInfo]) -> Result<(), CoreError>;
    /// "windows" / "mock"
    fn name(&self) -> &'static str;
    /// 这个后端是什么、会不会真的向系统发键。只描述后端本身，不代表在某个目标（原神、云游戏、浏览器）
    /// 上验证过：真机验证结果由人工记录，代码里没有"已验证"这个状态。
    fn capabilities(&self) -> InputCapabilities;
}

/// 后端种类。诊断界面要靠它区分"真的发键"和"只记录"，否则 Mock 后端在非 Windows 平台上看起来像能用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputBackendKind {
    /// Windows `SendInput`，只用扫描码（wVk = 0）
    WindowsSendInputScanCode,
    /// macOS CGEvent，用 ANSI 虚拟键码
    MacCgEvent,
    /// 只记录，不发键
    Mock,
}

impl InputBackendKind {
    /// 给诊断界面显示的名称
    pub fn label(self) -> &'static str {
        match self {
            InputBackendKind::WindowsSendInputScanCode => "Windows SendInput ScanCode",
            InputBackendKind::MacCgEvent => "macOS CGEvent",
            InputBackendKind::Mock => "Mock (no real input)",
        }
    }
}

/// 后端能力的最小描述
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputCapabilities {
    pub kind: InputBackendKind,
    /// 是否按扫描码发键（Windows 为 true；macOS 按虚拟键码，为 false）
    pub uses_scancodes: bool,
    /// 是否会向操作系统发出真实键盘事件（Mock 为 false）
    pub sends_real_input: bool,
}

/// 判断一次系统级发键调用的结果：`requested` 个事件里系统接收了 `sent` 个。
///
/// 平台无关的纯函数，Windows 后端用它解释 `SendInput` 的返回值，测试不需要真的发键。
/// `os_error` 只在 `sent < requested` 时有意义；0 表示系统没有给出错误码。
/// 不在这里推测失败原因（例如 UIPI 拦截）：系统没有提供这方面的证据。
pub fn check_dispatch(requested: usize, sent: usize, os_error: u32) -> Result<(), CoreError> {
    if sent >= requested {
        Ok(())
    } else {
        Err(CoreError::input_send_incomplete(sent, requested, os_error))
    }
}

/// 单个键的一次按下或松开，与平台无关；Windows 后端把它转换成 INPUT 结构
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyStroke {
    pub scan: u16,
    pub extended: bool,
    pub key_up: bool,
}

impl KeyStroke {
    /// 始终带扫描码标志；扩展键加扩展标志；松开时加松开标志
    pub fn flags(&self) -> u32 {
        let mut flags = FLAG_SCANCODE;
        if self.extended {
            flags |= FLAG_EXTENDED_KEY;
        }
        if self.key_up {
            flags |= FLAG_KEY_UP;
        }
        flags
    }
}

/// 先排 up 再排 down，保持各自的顺序
pub fn key_strokes(up: &[KeyInfo], down: &[KeyInfo]) -> Vec<KeyStroke> {
    let stroke = |key: &KeyInfo, key_up: bool| KeyStroke {
        scan: key.scan,
        extended: key.extended,
        key_up,
    };
    up.iter()
        .map(|key| stroke(key, true))
        .chain(down.iter().map(|key| stroke(key, false)))
        .collect()
}

/// 包装后端，记录当前按下的键
pub struct KeyboardOutput<B: InputBackend> {
    backend: B,
    pressed: BTreeSet<String>,
}

impl<B: InputBackend> KeyboardOutput<B> {
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            pressed: BTreeSet::new(),
        }
    }

    pub fn backend_name(&self) -> &'static str {
        self.backend.name()
    }

    pub fn capabilities(&self) -> InputCapabilities {
        self.backend.capabilities()
    }

    /// 当前按下的键，按键码排序
    pub fn pressed(&self) -> Vec<String> {
        self.pressed.iter().cloned().collect()
    }

    /// 过滤掉没有按下的 up；但绝不静默丢弃一个音乐上的 down。
    ///
    /// 如果时间线要求再次按下一个仍被本地状态标记为 held 的键，就把它转换成
    /// up -> down retrigger。旧行为会直接忽略这个 down，而执行日志仍记录原始事件，
    /// 因而 UI 看起来像已经弹了但真实目标没有收到新的 note-on。
    ///
    /// 后端报错时可能只发出了一部分，按下集合取调用前与调用后的并集，保证之后的
    /// release_all 会尝试松开所有可能按下的键（多发一次 up 无害）。
    pub fn send(&mut self, up: &[String], down: &[String]) -> Result<(), CoreError> {
        let mut next = self.pressed.clone();
        let mut up_keys = Vec::new();
        let mut scheduled_up: BTreeSet<String> = BTreeSet::new();
        for code in up {
            if next.remove(code) {
                up_keys.push(resolve_key(code)?);
                scheduled_up.insert(code.clone());
            }
        }
        let mut down_keys = Vec::new();
        let mut scheduled_down: BTreeSet<String> = BTreeSet::new();
        for code in down {
            if !scheduled_down.insert(code.clone()) {
                continue;
            }
            if next.contains(code) {
                // A requested musical down must never disappear only because our local
                // key-state cache still says the key is held. Force a retrigger instead.
                if scheduled_up.insert(code.clone()) {
                    up_keys.push(resolve_key(code)?);
                }
                next.remove(code);
            }
            down_keys.push(resolve_key(code)?);
            next.insert(code.clone());
        }
        if up_keys.is_empty() && down_keys.is_empty() {
            return Ok(());
        }
        let result = self.backend.send_raw(&up_keys, &down_keys);
        if result.is_err() {
            next.extend(self.pressed.iter().cloned());
        }
        self.pressed = next;
        result
    }

    /// 对所有按下的键发 up，成功后清空集合；集合为空时不调用后端。
    /// 后端报错时保留集合，下一次 release_all 会再尝试松开。
    pub fn release_all(&mut self) -> Result<(), CoreError> {
        if self.pressed.is_empty() {
            return Ok(());
        }
        let keys = self
            .pressed
            .iter()
            .map(|code| resolve_key(code))
            .collect::<Result<Vec<_>, _>>()?;
        self.backend.send_raw(&keys, &[])?;
        self.pressed.clear();
        Ok(())
    }
}
