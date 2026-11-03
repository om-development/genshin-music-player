use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use super::{InputBackend, InputBackendKind, InputCapabilities};
use crate::error::CoreError;
use crate::keymap::KeyInfo;

/// 模拟"拒绝访问"（ERROR_ACCESS_DENIED）
pub const MOCK_OS_ERROR: u32 = 5;

/// MockBackend 记录的一次调用
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SentKeys {
    pub up: Vec<String>,
    pub down: Vec<String>,
}

/// 只记录，不发键。clone 出来的句柄共享同一份记录，测试可以在后端被移走后继续读取。
#[derive(Debug, Clone, Default)]
pub struct MockBackend {
    calls: Arc<Mutex<Vec<SentKeys>>>,
    fail_next: Arc<AtomicBool>,
    /// `None` 表示正常；`Some(n)` 表示再放行 `n` 次调用，之后每次调用都失败，直到 `recover`
    fail_after: Arc<Mutex<Option<usize>>>,
}

impl MockBackend {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn calls(&self) -> Vec<SentKeys> {
        self.calls
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// 让下一次调用返回 INPUT_SEND_FAILED（不记录），之后恢复正常
    pub fn fail_next_call(&self) {
        self.fail_next.store(true, Ordering::SeqCst);
    }

    /// 再放行 `n` 次调用，之后每一次调用都返回 INPUT_SEND_FAILED（不记录），直到调用 [`recover`](Self::recover)。
    /// 用来模拟"松开按键持续失败"，一次性的 [`fail_next_call`](Self::fail_next_call) 做不到：
    /// 它失败一次之后，`fail()` 里的尽力重试就会成功，看不出失败后按下集合有没有保留。
    pub fn fail_after_calls(&self, n: usize) {
        *self
            .fail_after
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(n);
    }

    /// 结束 [`fail_after_calls`](Self::fail_after_calls) 设置的持续失败
    pub fn recover(&self) {
        *self
            .fail_after
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    }

    fn should_fail(&self) -> bool {
        if self.fail_next.swap(false, Ordering::SeqCst) {
            return true;
        }
        match self
            .fail_after
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_mut()
        {
            Some(0) => true,
            Some(remaining) => {
                *remaining -= 1;
                false
            }
            None => false,
        }
    }
}

impl InputBackend for MockBackend {
    fn send_raw(&mut self, up: &[KeyInfo], down: &[KeyInfo]) -> Result<(), CoreError> {
        if self.should_fail() {
            return Err(CoreError::input_send_failed(MOCK_OS_ERROR));
        }
        let codes = |keys: &[KeyInfo]| keys.iter().map(|key| key.code.to_string()).collect();
        self.calls
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(SentKeys {
                up: codes(up),
                down: codes(down),
            });
        Ok(())
    }

    fn name(&self) -> &'static str {
        "mock"
    }

    fn capabilities(&self) -> InputCapabilities {
        InputCapabilities {
            kind: InputBackendKind::Mock,
            uses_scancodes: false,
            sends_real_input: false,
        }
    }
}
