//! Windows keyboard/input-environment preflight.
//!
//! A real Yelan A/B capture showed that the same 473-note run reached Brave as
//! 427 keydowns with the Vietnamese input environment enabled, but 473/473
//! after switching to ENG and fully exiting the input method.  This module is
//! intentionally outside the scheduler: it only guards playback at the OS
//! input boundary and reports diagnostics.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputEnvironmentStatus {
    /// safe / risky / unknown / notApplicable
    pub state: &'static str,
    /// LANGID of the foreground window's keyboard layout, formatted as 0x0409.
    pub foreground_language_id: Option<String>,
    pub foreground_language: Option<&'static str>,
    /// True when the foreground keyboard layout has Vietnamese as its primary language.
    pub vietnamese_layout_active: Option<bool>,
    /// Known Vietnamese input-method executables currently running.
    pub detected_input_tools: Vec<String>,
    /// False only when Windows process enumeration failed.
    pub process_scan_available: bool,
    pub message: String,
}

impl InputEnvironmentStatus {
    pub fn blocks_playback(&self) -> bool {
        self.state == "risky"
    }
}

#[cfg(windows)]
fn running_input_tools() -> (bool, Vec<String>) {
    use std::collections::BTreeSet;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    // tasklist is a Windows system utility and avoids adding a process-inspection
    // dependency.  Only the image-name column is inspected.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = match Command::new("tasklist")
        .args(["/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(output) if output.status.success() => output,
        _ => return (false, Vec::new()),
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut matches = BTreeSet::new();
    for line in text.lines() {
        let image = line
            .trim()
            .trim_matches('"')
            .split("\",\"")
            .next()
            .unwrap_or("")
            .trim();
        let lower = image.to_ascii_lowercase();
        if ["unikey", "evkey", "openkey", "gotiengviet", "vietkey"]
            .iter()
            .any(|needle| lower.contains(needle))
        {
            matches.insert(image.to_string());
        }
    }
    (true, matches.into_iter().collect())
}

#[cfg(not(windows))]
fn running_input_tools() -> (bool, Vec<String>) {
    (true, Vec::new())
}

fn language_name(language_id: u16) -> &'static str {
    match language_id & 0x03ff {
        0x09 => "English",
        0x2a => "Vietnamese",
        _ => "Other",
    }
}

pub fn detect(check_foreground_layout: bool) -> InputEnvironmentStatus {
    if !cfg!(windows) {
        return InputEnvironmentStatus {
            state: "notApplicable",
            foreground_language_id: None,
            foreground_language: None,
            vietnamese_layout_active: None,
            detected_input_tools: Vec::new(),
            process_scan_available: true,
            message: "Windows keyboard-input preflight is not applicable on this platform".to_string(),
        };
    }

    // The foreground layout is meaningful only when the selected playback target is
    // actually foreground. When the GMS window is in front (for example after clicking
    // Play), reading its layout could falsely describe Brave/GFN. Process-hook detection
    // remains valid regardless of foreground ownership.
    let language_id = check_foreground_layout
        .then(player_core::platform::foreground_keyboard_language_id)
        .flatten();
    let vietnamese_layout_active = language_id.map(|id| id & 0x03ff == 0x2a);
    let (process_scan_available, detected_input_tools) = running_input_tools();
    let risky = vietnamese_layout_active == Some(true) || !detected_input_tools.is_empty();
    let state = if risky {
        "risky"
    } else if language_id.is_some() && process_scan_available {
        "safe"
    } else {
        "unknown"
    };

    let message = if risky {
        let mut reasons = Vec::new();
        if vietnamese_layout_active == Some(true) {
            reasons.push("the foreground keyboard layout is Vietnamese".to_string());
        }
        if !detected_input_tools.is_empty() {
            reasons.push(format!(
                "Vietnamese input tool detected: {}",
                detected_input_tools.join(", ")
            ));
        }
        format!(
            "Reliable playback is blocked because {}. Switch Windows input to ENG and fully exit Vietnamese input tools, then try again.",
            reasons.join("; ")
        )
    } else if state == "safe" {
        "Keyboard input preflight passed: foreground layout is non-Vietnamese and no known Vietnamese input tool process was detected".to_string()
    } else {
        "Keyboard input environment could not be fully verified. Playback is allowed, but Diagnostics should be checked if notes are missed".to_string()
    };

    InputEnvironmentStatus {
        state,
        foreground_language_id: language_id.map(|id| format!("0x{id:04X}")),
        foreground_language: language_id.map(language_name),
        vietnamese_layout_active,
        detected_input_tools,
        process_scan_available,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::{InputEnvironmentStatus, language_name};

    #[test]
    fn language_name_uses_primary_language_bits() {
        assert_eq!(language_name(0x0409), "English");
        assert_eq!(language_name(0x0809), "English");
        assert_eq!(language_name(0x042a), "Vietnamese");
        assert_eq!(language_name(0x0411), "Other");
    }

    #[test]
    fn only_risky_state_blocks_playback() {
        for (state, expected) in [("safe", false), ("unknown", false), ("notApplicable", false), ("risky", true)] {
            let status = InputEnvironmentStatus {
                state,
                foreground_language_id: None,
                foreground_language: None,
                vietnamese_layout_active: None,
                detected_input_tools: Vec::new(),
                process_scan_available: true,
                message: String::new(),
            };
            assert_eq!(status.blocks_playback(), expected);
        }
    }
}
