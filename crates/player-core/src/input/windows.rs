//! SendInput 后端（仅 Windows 编译）。INPUT 结构的字段取值由平台无关的 `KeyStroke` 决定。
//!
//! 只发扫描码事件（`wVk = 0` + `KEYEVENTF_SCANCODE`），不注入进程、不读写其他进程内存、不用驱动。

use windows::Win32::Foundation::{GetLastError, SetLastError, WIN32_ERROR};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, SendInput, VIRTUAL_KEY,
};

use super::{InputBackend, InputBackendKind, InputCapabilities, KeyStroke, check_dispatch};
use crate::error::CoreError;
use crate::keymap::KeyInfo;

#[derive(Debug, Default)]
pub struct WindowsBackend;

/// Retrigger release spacing is scheduled in the timeline. The Windows backend must never
/// sleep: blocking inside SendInput dispatch creates timing debt that depends on playback history.
/// wVk 为 0，只用扫描码
pub fn to_input(stroke: &KeyStroke) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: stroke.scan,
                dwFlags: KEYBD_EVENT_FLAGS(stroke.flags()),
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

/// 调用一次 `SendInput`，返回（系统接收的事件数，线程最后错误码）。
///
/// 调用前先把线程最后错误码清零。微软文档说明：`SendInput` 被 UIPI 拦截时，返回值和
/// `GetLastError` 都不会指出是 UIPI 造成的。所以失败时可能没有任何有意义的错误码；
/// 不清零的话，读到的可能是线程上一次不相关调用留下的旧错误码，被误当成这次失败的原因。
fn dispatch(inputs: &[INPUT], cb_size: i32) -> (usize, u32) {
    // SAFETY: 只清零当前线程的最后错误码
    unsafe { SetLastError(WIN32_ERROR(0)) };
    // SAFETY: inputs 是有效的 INPUT 数组；cb_size 由调用方给出，系统会校验它是否等于 INPUT 的大小
    let sent = unsafe { SendInput(inputs, cb_size) } as usize;
    // SAFETY: 紧接在系统调用之后读取线程的最后错误码
    let error = unsafe { GetLastError() };
    (sent, error.0)
}


impl InputBackend for WindowsBackend {
    fn send_raw(&mut self, up: &[KeyInfo], down: &[KeyInfo]) -> Result<(), CoreError> {
        // Timeline owns all physical spacing. Dispatch one atomic transition batch and
        // return immediately; never sleep on the scheduler thread.
        let mut inputs: Vec<INPUT> = up
            .iter()
            .map(|key| {
                to_input(&KeyStroke {
                    scan: key.scan,
                    extended: key.extended,
                    key_up: true,
                })
            })
            .collect();
        inputs.extend(down.iter().map(|key| {
            to_input(&KeyStroke {
                scan: key.scan,
                extended: key.extended,
                key_up: false,
            })
        }));
        if inputs.is_empty() {
            return Ok(());
        }
        let (sent, os_error) = dispatch(&inputs, size_of::<INPUT>() as i32);
        check_dispatch(inputs.len(), sent, os_error)
    }

    fn name(&self) -> &'static str {
        "windows"
    }

    fn capabilities(&self) -> InputCapabilities {
        InputCapabilities {
            kind: InputBackendKind::WindowsSendInputScanCode,
            uses_scancodes: true,
            sends_real_input: true,
        }
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE,
    };

    use super::*;
    use crate::input::{FLAG_EXTENDED_KEY, FLAG_KEY_UP, FLAG_SCANCODE};

    #[test]
    fn flag_constants_match_win32() {
        assert_eq!(FLAG_EXTENDED_KEY, KEYEVENTF_EXTENDEDKEY.0);
        assert_eq!(FLAG_KEY_UP, KEYEVENTF_KEYUP.0);
        assert_eq!(FLAG_SCANCODE, KEYEVENTF_SCANCODE.0);
    }

    #[test]
    fn to_input_builds_scancode_keyboard_input() {
        let input = to_input(&KeyStroke {
            scan: 16,
            extended: true,
            key_up: true,
        });
        assert_eq!(input.r#type, INPUT_KEYBOARD);
        // SAFETY: to_input 总是写入 ki 分支
        let ki = unsafe { input.Anonymous.ki };
        assert_eq!(ki.wVk, VIRTUAL_KEY(0));
        assert_eq!(ki.wScan, 16);
        assert_eq!(
            ki.dwFlags,
            KEYEVENTF_SCANCODE | KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP
        );
        assert_eq!(ki.time, 0);
        assert_eq!(ki.dwExtraInfo, 0);
    }

    #[test]
    fn capabilities_describe_scancode_sendinput() {
        let capabilities = WindowsBackend.capabilities();
        assert_eq!(
            capabilities.kind,
            InputBackendKind::WindowsSendInputScanCode
        );
        assert!(capabilities.uses_scancodes);
        assert!(capabilities.sends_real_input);
    }


    /// 真实的 `SendInput` 系统调用，但**不会产生任何键盘事件**：`cbSize` 故意传错，
    /// 系统在处理事件之前就会拒绝整个调用（返回 0，错误码 ERROR_INVALID_PARAMETER = 87）。
    /// 事件内容是一个不对应任何物理键的 key-up（扫描码 0），即使被接收也不会输入字符。
    ///
    /// 这只验证"系统调用的返回值和错误码能被读出来并变成 INPUT_SEND_FAILED"这条错误路径。
    /// 它**不**验证按键能否送达任何窗口：真实发键仍然是 Not Tested，需要人工运行
    #[test]
    fn real_sendinput_with_bad_cbsize_reports_os_error_and_injects_nothing() {
        let inputs = [to_input(&KeyStroke {
            scan: 0,
            extended: false,
            key_up: true,
        })];
        let (sent, os_error) = dispatch(&inputs, 1);
        assert_eq!(
            sent, 0,
            "the system must reject the whole call when cbSize is wrong"
        );
        assert_eq!(os_error, 87, "ERROR_INVALID_PARAMETER");
        let error = check_dispatch(inputs.len(), sent, os_error).unwrap_err();
        assert_eq!(error.code, crate::error::ErrorCode::InputSendFailed);
        assert_eq!(
            error.message,
            "Key send failed: the system accepted only 0/1 key events (system error 87)"
        );
    }
}
