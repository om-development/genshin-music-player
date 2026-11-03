//! 平台功能：提权检测与重启、计时器精度、线程优先级。非 Windows 平台为空实现。

use crate::error::CoreError;

/// 按 Windows 命令行解析规则（CommandLineToArgvW）给单个参数加引号
pub fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\u{b}', '"']) {
        return arg.to_string();
    }
    let mut quoted = String::from('"');
    let mut backslashes = 0;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                quoted.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                quoted.push('"');
                backslashes = 0;
            }
            _ => {
                quoted.extend(std::iter::repeat_n('\\', backslashes));
                quoted.push(ch);
                backslashes = 0;
            }
        }
    }
    quoted.extend(std::iter::repeat_n('\\', backslashes * 2));
    quoted.push('"');
    quoted
}

/// 把参数列表拼成一条命令行（用于 ShellExecuteW 的 lpParameters）
pub fn windows_command_line(args: &[String]) -> String {
    args.iter()
        .map(|arg| quote_windows_arg(arg))
        .collect::<Vec<_>>()
        .join(" ")
}

/// 进程是否以管理员身份运行；非 Windows 平台返回 None
#[cfg(windows)]
pub fn is_elevated() -> Option<bool> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token = HANDLE::default();
    // SAFETY: 只以查询权限打开本进程的令牌
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }.ok()?;
    let mut elevation = TOKEN_ELEVATION::default();
    let mut returned = 0u32;
    // SAFETY: 缓冲区是 TOKEN_ELEVATION，长度与之匹配
    let result = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some((&raw mut elevation).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        )
    };
    // SAFETY: token 由 OpenProcessToken 成功打开
    let _ = unsafe { CloseHandle(token) };
    result.ok()?;
    Some(elevation.TokenIsElevated != 0)
}

#[cfg(not(windows))]
pub fn is_elevated() -> Option<bool> {
    None
}

/// LANGID of the keyboard layout attached to the current foreground window.
///
/// This is deliberately queried at call time because Windows can keep a different
/// input layout per application/window. The low 16 bits of HKL are the LANGID.
#[cfg(windows)]
pub fn foreground_keyboard_language_id() -> Option<u16> {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    // SAFETY: both APIs only query the current desktop state. Passing None for the
    // process-id output is supported; a zero thread id means no usable foreground window.
    let hwnd = unsafe { GetForegroundWindow() };
    let thread_id = unsafe { GetWindowThreadProcessId(hwnd, None) };
    if thread_id == 0 {
        return None;
    }
    // SAFETY: thread_id came from GetWindowThreadProcessId.
    let layout = unsafe { GetKeyboardLayout(thread_id) };
    Some((layout.0 as usize & 0xffff) as u16)
}

#[cfg(not(windows))]
pub fn foreground_keyboard_language_id() -> Option<u16> {
    None
}

/// macOS 的辅助功能（Accessibility）授权声明；Boolean 是 unsigned char
#[cfg(target_os = "macos")]
mod ax {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        pub fn AXIsProcessTrusted() -> u8;
    }
}

/// 是否已授予辅助功能权限（只有 macOS 上有值）。CGEventPost 没有它会被系统静默丢弃。
#[cfg(target_os = "macos")]
pub fn is_trusted() -> Option<bool> {
    // SAFETY: 无指针参数
    Some(unsafe { ax::AXIsProcessTrusted() != 0 })
}

#[cfg(not(target_os = "macos"))]
pub fn is_trusted() -> Option<bool> {
    None
}

/// 打开系统设置的辅助功能面板（不弹 TCC 授权对话框，方便测试与按需触发）。
/// 返回是否成功拉起 `open`；非 macOS 平台返回 NOT_SUPPORTED。
#[cfg(target_os = "macos")]
pub fn open_accessibility_settings() -> Result<(), CoreError> {
    let status = std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .status()
        .map_err(|_| {
            // 拉起 `open` 失败与退出码非 0 同语义：都是打不开辅助功能面板，与下方保持一致
            CoreError::new(
                crate::error::ErrorCode::NotSupported,
                "Could not open the Accessibility pane in System Settings",
            )
        })?;
    if status.success() {
        Ok(())
    } else {
        Err(CoreError::new(
            crate::error::ErrorCode::NotSupported,
            "Could not open the Accessibility pane in System Settings",
        ))
    }
}

#[cfg(not(target_os = "macos"))]
pub fn open_accessibility_settings() -> Result<(), CoreError> {
    Err(CoreError::not_supported())
}

/// 以管理员身份重新启动当前程序（带原参数）。成功后由调用方退出当前进程。
/// ShellExecute 可能委托给通过 COM 激活的 Shell 扩展，调用前先在当前线程初始化 COM。
#[cfg(windows)]
pub fn restart_as_admin() -> Result<(), CoreError> {
    use windows::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::{HSTRING, PCWSTR};

    let exe = std::env::current_exe().map_err(|_| CoreError::elevation_failed())?;
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let operation = HSTRING::from("runas");
    let file = HSTRING::from(exe.as_path());
    let parameters = HSTRING::from(windows_command_line(&args));
    // SAFETY: 无指针参数；返回 S_OK 或 S_FALSE（已初始化过）时都要配对调用 CoUninitialize
    let com_initialized =
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_ok();
    // SAFETY: 所有字符串参数在调用期间有效
    let instance = unsafe {
        ShellExecuteW(
            None,
            &operation,
            &file,
            &parameters,
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if com_initialized {
        // SAFETY: 与上面成功的 CoInitializeEx 配对
        unsafe { CoUninitialize() };
    }
    // 返回值 ≤ 32 表示失败（用户取消 UAC 也会走到这里）
    if instance.0 as isize <= 32 {
        return Err(CoreError::elevation_failed());
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn restart_as_admin() -> Result<(), CoreError> {
    Err(CoreError::not_supported())
}

/// 持有期间把系统计时器精度设为 1ms（Windows 上 timeBeginPeriod(1)，Drop 时 timeEndPeriod(1)）
#[derive(Debug)]
pub struct TimerResolutionGuard {
    active: bool,
}

impl TimerResolutionGuard {
    pub fn acquire() -> Self {
        Self {
            active: begin_timer_period(),
        }
    }

    /// 是否真的调高了精度（非 Windows 平台恒为 false）
    pub fn is_active(&self) -> bool {
        self.active
    }
}

impl Drop for TimerResolutionGuard {
    fn drop(&mut self) {
        if self.active {
            end_timer_period();
        }
    }
}

#[cfg(windows)]
fn begin_timer_period() -> bool {
    use windows::Win32::Media::{TIMERR_NOERROR, timeBeginPeriod};
    // SAFETY: 无指针参数
    unsafe { timeBeginPeriod(1) == TIMERR_NOERROR }
}

#[cfg(windows)]
fn end_timer_period() {
    use windows::Win32::Media::timeEndPeriod;
    // SAFETY: 与 begin_timer_period 成对调用
    unsafe {
        timeEndPeriod(1);
    }
}

#[cfg(not(windows))]
fn begin_timer_period() -> bool {
    false
}

#[cfg(not(windows))]
fn end_timer_period() {}

/// 高精度可等待计时器（Windows 的 `CREATE_WAITABLE_TIMER_HIGH_RESOLUTION`）。
///
/// 它的精度不依赖 `timeBeginPeriod`：后者是进程级请求，系统计时器精度实际回落到约
/// 15.6ms 时，`recv_timeout` 会平均晚醒 8ms 以上，超过自旋窗口，演奏事件就整体偏晚。
/// 只在创建它的线程上使用。不可用（旧系统、非 Windows 平台）时 [`HighResTimer::new`] 返回 `None`。
#[derive(Debug)]
pub struct HighResTimer {
    #[cfg(windows)]
    handle: windows::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
impl HighResTimer {
    pub fn new() -> Option<Self> {
        use windows::Win32::System::Threading::{
            CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, CreateWaitableTimerExW, TIMER_ALL_ACCESS,
        };
        // SAFETY: 无指针入参；成功时返回的句柄由本结构持有并在 Drop 中关闭
        let handle = unsafe {
            CreateWaitableTimerExW(
                None,
                None,
                CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
                TIMER_ALL_ACCESS.0,
            )
        }
        .ok()?;
        Some(Self { handle })
    }

    /// 阻塞当前线程约 `duration`；设置或等待失败时立即返回，由调用方的自旋补齐
    pub fn sleep(&self, duration: std::time::Duration) {
        use windows::Win32::System::Threading::{INFINITE, WaitForSingleObject};
        if self.arm(duration) {
            // SAFETY: handle 在 self 存活期间有效
            unsafe {
                WaitForSingleObject(self.handle, INFINITE);
            }
        }
    }

    /// 同 [`HighResTimer::sleep`]，但 `wake` 被触发时提前返回（命令到达不必等计时器走完）。
    /// 事件是自动复位的：触发发生在等待之前也不会丢。
    pub fn sleep_or_wake(&self, duration: std::time::Duration, wake: &WakeEvent) {
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::Threading::{INFINITE, WaitForMultipleObjects};
        if self.arm(duration) {
            let handles: [HANDLE; 2] = [self.handle, wake.handle];
            // SAFETY: 两个句柄在调用期间都有效
            unsafe {
                WaitForMultipleObjects(&handles, false, INFINITE);
            }
        }
    }

    fn arm(&self, duration: std::time::Duration) -> bool {
        use windows::Win32::System::Threading::SetWaitableTimer;
        // 负值表示相对时间，单位 100ns
        let due = -i64::try_from(duration.as_nanos() / 100).unwrap_or(i64::MAX);
        // SAFETY: handle 在 self 存活期间有效；due 在调用期间有效
        unsafe { SetWaitableTimer(self.handle, &raw const due, 0, None, None, false) }.is_ok()
    }
}

/// 命令唤醒事件：[`crate::player::Player::send`] 把命令放进通道后触发它，
/// 让正在 [`HighResTimer`] 上等待的播放线程立刻处理命令。内核事件对象可跨线程使用。
#[derive(Debug)]
pub struct WakeEvent {
    #[cfg(windows)]
    handle: windows::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
// SAFETY: 事件句柄是内核对象，SetEvent / 等待可以在任意线程调用；句柄本身不会被改写
unsafe impl Send for WakeEvent {}
#[cfg(windows)]
// SAFETY: 同上
unsafe impl Sync for WakeEvent {}

#[cfg(windows)]
impl WakeEvent {
    pub fn new() -> Option<Self> {
        use windows::Win32::System::Threading::CreateEventW;
        // SAFETY: 无指针入参；自动复位、初始未触发；句柄由本结构持有并在 Drop 中关闭
        let handle = unsafe { CreateEventW(None, false, false, None) }.ok()?;
        Some(Self { handle })
    }

    pub fn signal(&self) {
        use windows::Win32::System::Threading::SetEvent;
        // SAFETY: handle 在 self 存活期间有效
        let _ = unsafe { SetEvent(self.handle) };
    }
}

#[cfg(windows)]
impl Drop for WakeEvent {
    fn drop(&mut self) {
        // SAFETY: handle 由 CreateEventW 成功创建，且只在这里关闭一次
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(self.handle) };
    }
}

#[cfg(not(windows))]
impl WakeEvent {
    pub fn new() -> Option<Self> {
        None
    }

    pub fn signal(&self) {}
}

#[cfg(windows)]
impl Drop for HighResTimer {
    fn drop(&mut self) {
        // SAFETY: handle 由 CreateWaitableTimerExW 成功创建，且只在这里关闭一次
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(self.handle) };
    }
}

#[cfg(not(windows))]
impl HighResTimer {
    pub fn new() -> Option<Self> {
        None
    }

    pub fn sleep(&self, _duration: std::time::Duration) {}

    pub fn sleep_or_wake(&self, _duration: std::time::Duration, _wake: &WakeEvent) {}
}

/// 把当前线程优先级设为 THREAD_PRIORITY_HIGHEST，返回是否成功（非 Windows 平台恒为 false）
#[cfg(windows)]
pub fn raise_thread_priority() -> bool {
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_HIGHEST,
    };
    // SAFETY: GetCurrentThread 返回当前线程的伪句柄
    unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) }.is_ok()
}

#[cfg(not(windows))]
pub fn raise_thread_priority() -> bool {
    false
}
