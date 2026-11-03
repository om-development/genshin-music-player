//! 前台窗口读取（仅 macOS 编译）：CGWindowList 取最前面的普通层（layer 0）窗口。
//! macOS 没有窗口类：`class_name` 为 None，规则里的类名条件不参与匹配。
//! 应用名（kCGWindowOwnerName）始终可得，放进 `process_name`；窗口标题需要屏幕录制权限，拿不到时为空串。

use std::ffi::c_void;

use core_foundation::array::CFArray;
use core_foundation::base::TCFType;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::window::{
    CGWindowListCopyWindowInfo, kCGNullWindowID, kCGWindowListOptionOnScreenOnly,
};

use super::{ForegroundSource, WindowInfo};

#[derive(Debug, Clone, Copy, Default)]
pub struct MacSource;

impl ForegroundSource for MacSource {
    fn foreground(&self, _want_process: &dyn Fn(&WindowInfo) -> bool) -> Option<WindowInfo> {
        normal_windows().into_iter().next()
    }

    fn visible_windows(&self) -> Vec<WindowInfo> {
        normal_windows()
            .into_iter()
            .filter(|window| window.process_name.is_some())
            .collect()
    }
}

/// 屏幕上从前到后的普通层窗口；跳过菜单栏、Dock 等非 0 层的窗口。
/// 公开给测试使用。
pub fn normal_windows() -> Vec<WindowInfo> {
    // SAFETY: 返回的数组归调用方所有，用 create 规则包装，drop 时释放
    let windows: CFArray<*const c_void> = unsafe {
        let ptr = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
        if ptr.is_null() {
            return Vec::new();
        }
        CFArray::wrap_under_create_rule(ptr)
    };
    let mut result = Vec::new();
    for window in windows.iter() {
        // SAFETY: 数组元素是窗口描述 CFDictionary，用 get 规则包装（不获取所有权）
        let dict: CFDictionary =
            unsafe { CFDictionary::wrap_under_get_rule(*window as CFDictionaryRef) };
        if number(&dict, window_layer_key()) != Some(0) {
            continue;
        }
        result.push(WindowInfo {
            process_name: string(&dict, window_owner_name_key()),
            class_name: None,
            title: string(&dict, window_name_key()).unwrap_or_default(),
        });
    }
    result
}

fn string(dict: &CFDictionary, key: CFStringRef) -> Option<String> {
    let value = dict.find(key as *const c_void)?;
    // SAFETY: 值是指向 CFString 的引用，用 get 规则包装（不获取所有权）
    let string: CFString =
        unsafe { CFString::wrap_under_get_rule(*value as <CFString as TCFType>::Ref) };
    Some(string.to_string())
}

fn number(dict: &CFDictionary, key: CFStringRef) -> Option<i64> {
    let value = dict.find(key as *const c_void)?;
    // SAFETY: 值是指向 CFNumber 的引用，用 get 规则包装
    let number: CFNumber =
        unsafe { CFNumber::wrap_under_get_rule(*value as <CFNumber as TCFType>::Ref) };
    number.to_i64()
}

fn window_layer_key() -> CFStringRef {
    // SAFETY: 系统导出的常量，生命周期为整个进程
    unsafe { core_graphics::window::kCGWindowLayer }
}

fn window_owner_name_key() -> CFStringRef {
    // SAFETY: 同上
    unsafe { core_graphics::window::kCGWindowOwnerName }
}

fn window_name_key() -> CFStringRef {
    // SAFETY: 同上
    unsafe { core_graphics::window::kCGWindowName }
}
