//! 前台窗口探测。
//!
//! 分层（Phase 3）：
//! - 本模块只负责"读取窗口信息"：[`ForegroundSource`] 返回前台窗口的类名、标题，必要时再读进程可执行文件名；
//! - 哪个窗口算"目标"由 `crate::target` 的目标模型和匹配规则决定；
//! - 播放调度只依赖 [`WindowProbe`] 这一个布尔问题，不认识任何具体应用。
//!
//! 安全约束：窗口句柄（HWND）只在单次读取内使用，不会出现在 [`WindowInfo`] 里，也不会被持久化。
//! 类名为 [`DEFAULT_CLASS_NAME`]（原神本地客户端的窗口类）的窗口永远不读取进程名，也不打开其进程句柄。

use std::sync::Arc;

use serde::{Deserialize, Serialize};

#[cfg(target_os = "macos")]
pub mod macos;
pub mod mock;
#[cfg(windows)]
pub mod windows;

pub const DEFAULT_CLASS_NAME: &str = "UnityWndClass";
pub const DEFAULT_TITLES: [&str; 2] = ["原神", "Genshin Impact"];

/// 旧版（Phase 3 之前）的窗口规则：类名完全相等，并且标题与 titles 中的某一项完全相等。
/// 运行时不再使用它，只保留给旧版 settings.json 的迁移（见 `target::TargetSelection::from_legacy`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowRule {
    pub class_name: String,
    pub titles: Vec<String>,
}

impl Default for WindowRule {
    fn default() -> Self {
        Self {
            class_name: DEFAULT_CLASS_NAME.to_string(),
            titles: DEFAULT_TITLES
                .iter()
                .map(|title| title.to_string())
                .collect(),
        }
    }
}

impl WindowRule {
    /// 类名完全相等，并且标题与 titles 中的某一项完全相等
    pub fn matches(&self, class_name: &str, title: &str) -> bool {
        self.class_name == class_name && self.titles.iter().any(|candidate| candidate == title)
    }
}

/// 一次读取到的窗口信息快照。不含窗口句柄：句柄随窗口关闭或重建失效，不能作为持久身份。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    /// 进程可执行文件名（不含路径）。macOS 上是应用名。未读取或读取失败时为 None。
    pub process_name: Option<String>,
    /// 窗口类名。平台不提供窗口类（macOS）时为 None，此时类名条件不参与匹配。
    pub class_name: Option<String>,
    pub title: String,
}

/// 是否允许读取该窗口所属进程的名称。原神本地客户端的窗口类永远不读，
/// 这样"原神本地"模式和自动检测都不会对游戏进程打开句柄。
pub fn may_resolve_process(class_name: Option<&str>) -> bool {
    class_name != Some(DEFAULT_CLASS_NAME)
}

/// 取窗口信息的平台抽象。实现必须是只读的：不发送输入、不修改窗口、不读写其他进程内存。
pub trait ForegroundSource: Send + Sync {
    /// 当前前台窗口；没有前台窗口或系统不给读取时返回 None。
    ///
    /// 实现先读取类名和标题（此时 `process_name` 为 None），再用它调用 `want_process`；
    /// 只有 `want_process` 返回 true 并且 [`may_resolve_process`] 允许时才读取进程名。
    /// 这样不依赖进程名的目标（原神本地）每次检测都不会打开任何进程句柄。
    fn foreground(&self, want_process: &dyn Fn(&WindowInfo) -> bool) -> Option<WindowInfo>;

    /// 可见的顶层窗口（标题非空），供"自定义窗口"选择器使用。进程名在允许时全部解析。
    fn visible_windows(&self) -> Vec<WindowInfo>;
}

/// 当前平台的前台窗口来源：Windows、macOS 用真实实现，其余平台恒为空（没有前台窗口）。
pub fn default_source() -> Arc<dyn ForegroundSource> {
    #[cfg(windows)]
    {
        Arc::new(windows::WindowsSource)
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(macos::MacSource)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Arc::new(mock::MockForeground::new())
    }
}

/// 播放调度使用的唯一接口：所选目标现在是否在前台。
pub trait WindowProbe: Send {
    fn is_target_foreground(&self) -> bool;

    /// 一次新的演奏开始时由播放器调用（暂停后继续不算）。自动检测借此清除上一次演奏锁定的目标。
    fn session_started(&self) {}
}

impl<P: WindowProbe + ?Sized> WindowProbe for Box<P> {
    fn is_target_foreground(&self) -> bool {
        (**self).is_target_foreground()
    }

    fn session_started(&self) {
        (**self).session_started();
    }
}

/// 关闭前台检测时使用。
#[derive(Debug, Clone, Copy, Default)]
pub struct AlwaysForeground;

impl WindowProbe for AlwaysForeground {
    fn is_target_foreground(&self) -> bool {
        true
    }
}

/// 把 Win32 返回的 UTF-16 缓冲区转成字符串；len 是系统调用返回的字符数（≤ 0 表示没有内容）
pub fn utf16_text(buffer: &[u16], len: i32) -> String {
    let len = usize::try_from(len).unwrap_or(0).min(buffer.len());
    String::from_utf16_lossy(&buffer[..len])
}

/// 去掉路径，只留文件名（兼容 `\` 和 `/`）
pub fn file_name_of(path: &str) -> String {
    path.rsplit(['\\', '/']).next().unwrap_or(path).to_string()
}
