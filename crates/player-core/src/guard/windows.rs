//! 前台窗口读取（仅 Windows 编译）。只用文档化的窗口 API：
//! `GetForegroundWindow` / `GetClassNameW` / `GetWindowTextW` / `EnumWindows`，
//! 以及在规则确实需要进程名时的 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` + `QueryFullProcessImageNameW`。
//! 不注入、不挂钩、不读写其他进程内存。窗口句柄只在单次读取内使用。
//!
//! 原神本地客户端（类名 `UnityWndClass`）的进程名永远不读取（见 [`may_resolve_process`]），
//! 所以原神本地模式和自动检测都不会对游戏进程打开句柄。

use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId,
    IsWindowVisible, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_GETTEXT,
};
use windows::core::{BOOL, PWSTR};

use super::{ForegroundSource, WindowInfo, file_name_of, may_resolve_process, utf16_text};

pub const CLASS_NAME_BUFFER_LEN: usize = 256;
pub const TITLE_BUFFER_LEN: usize = 512;
const PATH_BUFFER_LEN: usize = 1024;
/// 读取本进程窗口标题的最长等待；超过就当标题为空
const OWN_WINDOW_TITLE_TIMEOUT_MS: u32 = 50;

#[derive(Debug, Clone, Copy, Default)]
pub struct WindowsSource;

/// 读取窗口标题，返回写入缓冲区的字符数（失败或超时为 0）。
///
/// 别的进程的窗口：`GetWindowTextW` 直接读取，不向对方发消息。
/// 本进程的窗口（例如点击应用内"继续"时前台就是本应用）：`GetWindowTextW` 会向窗口所属线程发
/// `WM_GETTEXT` 并一直等；而该线程（Tauri 主线程）可能正同步等待播放线程回复，两边互相等待就是死锁。
/// 所以本进程的窗口改用带超时的 `SendMessageTimeoutW`，超时当作标题为空（不会匹配任何目标）。
fn window_title(hwnd: HWND, buffer: &mut [u16]) -> i32 {
    let mut pid = 0u32;
    // SAFETY: 只读取窗口所属进程 id
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    // SAFETY: 无参数
    if pid != unsafe { GetCurrentProcessId() } {
        // SAFETY: 缓冲区长度由切片传入
        return unsafe { GetWindowTextW(hwnd, buffer) };
    }
    let mut copied = 0usize;
    // SAFETY: WM_GETTEXT 的 lparam 指向 buffer，wparam 是缓冲区字符数；调用在超时内同步返回
    let sent = unsafe {
        SendMessageTimeoutW(
            hwnd,
            WM_GETTEXT,
            WPARAM(buffer.len()),
            LPARAM(buffer.as_mut_ptr() as isize),
            SMTO_ABORTIFHUNG,
            OWN_WINDOW_TITLE_TIMEOUT_MS,
            Some(&mut copied),
        )
    };
    if sent.0 == 0 {
        return 0;
    }
    i32::try_from(copied).unwrap_or(0)
}

/// 类名和标题；不碰进程
fn read_window(hwnd: HWND) -> WindowInfo {
    let mut class_buffer = [0u16; CLASS_NAME_BUFFER_LEN];
    // SAFETY: 缓冲区长度由切片传入
    let class_len = unsafe { GetClassNameW(hwnd, &mut class_buffer) };
    let mut title_buffer = [0u16; TITLE_BUFFER_LEN];
    let title_len = window_title(hwnd, &mut title_buffer);
    WindowInfo {
        process_name: None,
        class_name: Some(utf16_text(&class_buffer, class_len)),
        title: utf16_text(&title_buffer, title_len),
    }
}

/// 窗口所属进程的可执行文件名。拿不到（权限不足、进程已退出）时返回 None，规则随之不匹配。
fn process_name(hwnd: HWND) -> Option<String> {
    let mut pid = 0u32;
    // SAFETY: 只读取窗口所属进程 id
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return None;
    }
    // SAFETY: 只申请查询名称的最小权限
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buffer = [0u16; PATH_BUFFER_LEN];
    let mut len = buffer.len() as u32;
    // SAFETY: 缓冲区与长度配对传入
    let result = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut len,
        )
    };
    // SAFETY: process 是上面成功打开的句柄
    let _ = unsafe { CloseHandle(process) };
    result.ok()?;
    let path = utf16_text(&buffer, i32::try_from(len).unwrap_or(0));
    Some(file_name_of(&path)).filter(|name| !name.is_empty())
}

impl ForegroundSource for WindowsSource {
    fn foreground(&self, want_process: &dyn Fn(&WindowInfo) -> bool) -> Option<WindowInfo> {
        // SAFETY: 只查询前台窗口句柄
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_invalid() {
            return None;
        }
        let mut info = read_window(hwnd);
        if may_resolve_process(info.class_name.as_deref()) && want_process(&info) {
            info.process_name = process_name(hwnd);
        }
        Some(info)
    }

    fn visible_windows(&self) -> Vec<WindowInfo> {
        unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
            // SAFETY: lparam 是下面传入的 Vec 的可变指针，枚举期间有效
            let windows = unsafe { &mut *(lparam.0 as *mut Vec<WindowInfo>) };
            // SAFETY: 只读查询
            if unsafe { IsWindowVisible(hwnd) }.as_bool() {
                let mut info = read_window(hwnd);
                if !info.title.trim().is_empty() {
                    if may_resolve_process(info.class_name.as_deref()) {
                        info.process_name = process_name(hwnd);
                    }
                    windows.push(info);
                }
            }
            BOOL(1)
        }
        let mut windows: Vec<WindowInfo> = Vec::new();
        // SAFETY: 回调在本次调用内同步执行，windows 在此期间保持有效
        let _ = unsafe { EnumWindows(Some(collect), LPARAM(&mut windows as *mut _ as isize)) };
        windows
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 窗口属于本进程的另一个线程，而该线程正阻塞、不处理消息（例如 Tauri 主线程同步等待播放线程回复）。
    /// 此时读取这个窗口的标题不能把调用线程一起卡死。
    #[test]
    fn reading_own_process_window_does_not_hang_when_owner_thread_is_blocked() {
        use std::sync::mpsc;
        use std::time::Duration;
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow};
        use windows::core::w;

        let (hwnd_tx, hwnd_rx) = mpsc::channel::<isize>();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let owner = std::thread::spawn(move || {
            // SAFETY: 系统自带的 STATIC 窗口类，句柄只在本线程创建和销毁
            let hwnd = unsafe {
                CreateWindowExW(
                    Default::default(),
                    w!("STATIC"),
                    w!("own-process-title"),
                    Default::default(),
                    0,
                    0,
                    10,
                    10,
                    None,
                    None,
                    None,
                    None,
                )
            }
            .expect("create test window");
            hwnd_tx.send(hwnd.0 as isize).unwrap();
            // 阻塞且不泵消息，模拟主线程在等播放线程
            let _ = release_rx.recv();
            // SAFETY: hwnd 由本线程创建
            let _ = unsafe { DestroyWindow(hwnd) };
        });
        let raw = hwnd_rx.recv().unwrap();

        let (done_tx, done_rx) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            let info = read_window(HWND(raw as *mut _));
            let _ = done_tx.send(info.title);
        });
        let finished = done_rx.recv_timeout(Duration::from_secs(3));

        // 无论结果如何都先放行，避免失败时留下被卡住的线程
        release_tx.send(()).unwrap();
        owner.join().unwrap();
        reader.join().unwrap();
        assert!(
            finished.is_ok(),
            "read_window blocked on a window whose owner thread is not pumping messages"
        );
    }

    #[test]
    fn test_runner_window_is_not_a_game_window() {
        let source = WindowsSource;
        if let Some(window) = source.foreground(&|_| false) {
            assert_ne!(window.title, "原神");
            assert!(
                window.process_name.is_none(),
                "process name should not be read unless requested"
            );
        }
    }
}
