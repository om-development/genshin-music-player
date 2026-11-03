use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use super::{ForegroundSource, WindowInfo, WindowProbe, may_resolve_process};

/// 默认目标在前台；clone 出来的句柄共享同一个状态，测试中可以随时切换
#[derive(Debug, Clone)]
pub struct MockProbe {
    foreground: Arc<AtomicBool>,
}

impl Default for MockProbe {
    fn default() -> Self {
        Self {
            foreground: Arc::new(AtomicBool::new(true)),
        }
    }
}

impl MockProbe {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_foreground(&self, foreground: bool) {
        self.foreground.store(foreground, Ordering::SeqCst);
    }
}

impl WindowProbe for MockProbe {
    fn is_target_foreground(&self) -> bool {
        self.foreground.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Default)]
struct MockForegroundInner {
    foreground: Option<WindowInfo>,
    windows: Vec<WindowInfo>,
    process_lookups: usize,
}

/// 可控的前台窗口来源。行为与真实实现一致：先给出不含进程名的窗口信息，
/// 只有 `want_process` 要求并且类名允许时才"解析"进程名，并记录解析次数。
/// 默认没有前台窗口。clone 出来的句柄共享同一个状态。
#[derive(Debug, Clone, Default)]
pub struct MockForeground {
    inner: Arc<Mutex<MockForegroundInner>>,
}

impl MockForeground {
    pub fn new() -> Self {
        Self::default()
    }

    fn inner(&self) -> std::sync::MutexGuard<'_, MockForegroundInner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn set_foreground(&self, window: Option<WindowInfo>) {
        self.inner().foreground = window;
    }

    pub fn set_windows(&self, windows: Vec<WindowInfo>) {
        self.inner().windows = windows;
    }

    /// 进程名被"解析"的次数（真实实现里对应打开进程句柄的次数）
    pub fn process_lookups(&self) -> usize {
        self.inner().process_lookups
    }
}

impl ForegroundSource for MockForeground {
    fn foreground(&self, want_process: &dyn Fn(&WindowInfo) -> bool) -> Option<WindowInfo> {
        let mut inner = self.inner();
        let full = inner.foreground.clone()?;
        let head = WindowInfo {
            process_name: None,
            ..full.clone()
        };
        if may_resolve_process(head.class_name.as_deref()) && want_process(&head) {
            inner.process_lookups += 1;
            Some(full)
        } else {
            Some(head)
        }
    }

    fn visible_windows(&self) -> Vec<WindowInfo> {
        let mut inner = self.inner();
        let windows = inner.windows.clone();
        let mut lookups = 0;
        let result = windows
            .into_iter()
            .map(|window| {
                if may_resolve_process(window.class_name.as_deref()) {
                    lookups += 1;
                    window
                } else {
                    WindowInfo {
                        process_name: None,
                        ..window
                    }
                }
            })
            .collect();
        inner.process_lookups += lookups;
        result
    }
}
