//! Playback target model and foreground resolution.
//!
//! This module is intentionally independent from Tauri. It combines pure target/profile
//! configuration with the read-only [`ForegroundSource`] abstraction from `guard`.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError, RwLock};

use serde::{Deserialize, Serialize};

use crate::guard::{ForegroundSource, WindowInfo, WindowProbe, WindowRule};
use crate::model::CloudTuning;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TargetKind {
    AutoDetect,
    NativeGenshin,
    GeForceNow,
    GenshinCloudDesktop,
    BrowserCloud,
    BraveAnyTab,
    CustomWindow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SupportStatus {
    Supported,
    Experimental,
    Unsupported,
    NotTested,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WindowMatchRule {
    #[serde(default)]
    pub process_names: Vec<String>,
    #[serde(default)]
    pub class_names: Vec<String>,
    #[serde(default)]
    pub title_exact: Vec<String>,
    #[serde(default)]
    pub title_contains: Vec<String>,
}

impl WindowMatchRule {
    fn nonblank(values: &[String]) -> impl Iterator<Item = &str> {
        values
            .iter()
            .map(String::as_str)
            .filter(|value| !value.trim().is_empty())
    }

    pub fn is_empty(&self) -> bool {
        Self::nonblank(&self.process_names).next().is_none()
            && Self::nonblank(&self.class_names).next().is_none()
            && Self::nonblank(&self.title_exact).next().is_none()
            && Self::nonblank(&self.title_contains).next().is_none()
    }

    pub fn needs_process(&self) -> bool {
        Self::nonblank(&self.process_names).next().is_some()
    }

    fn class_matches(&self, window: &WindowInfo) -> bool {
        let mut classes = Self::nonblank(&self.class_names).peekable();
        if classes.peek().is_none() {
            return true;
        }
        // macOS does not expose a Win32-style window class. In that case the class
        // group is intentionally ignored and the remaining groups decide the match.
        let Some(actual) = window.class_name.as_deref() else {
            return true;
        };
        classes.any(|candidate| candidate == actual)
    }

    fn title_matches(&self, window: &WindowInfo) -> bool {
        let exact: Vec<&str> = Self::nonblank(&self.title_exact).collect();
        let contains: Vec<&str> = Self::nonblank(&self.title_contains).collect();
        if exact.is_empty() && contains.is_empty() {
            return true;
        }
        if exact.contains(&window.title.as_str()) {
            return true;
        }
        let title_lower = window.title.to_lowercase();
        contains
            .iter()
            .any(|candidate| title_lower.contains(&candidate.to_lowercase()))
    }

    fn process_matches(&self, window: &WindowInfo) -> bool {
        let mut processes = Self::nonblank(&self.process_names).peekable();
        if processes.peek().is_none() {
            return true;
        }
        let Some(actual) = window.process_name.as_deref() else {
            return false;
        };
        let actual = crate::guard::file_name_of(actual);
        processes
            .any(|candidate| crate::guard::file_name_of(candidate).eq_ignore_ascii_case(&actual))
    }

    pub fn matches(&self, window: &WindowInfo) -> bool {
        if self.is_empty() {
            return false;
        }
        self.class_matches(window) && self.title_matches(window) && self.process_matches(window)
    }

    /// Whether reading the process name could still change this rule from a possible
    /// match into a definite result. Used by `ForegroundSource` to avoid unnecessary
    /// process lookups when class/title already rule the window out.
    pub fn worth_process_lookup(&self, window_without_process: &WindowInfo) -> bool {
        self.needs_process()
            && self.class_matches(window_without_process)
            && self.title_matches(window_without_process)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self
            .process_names
            .iter()
            .chain(self.class_names.iter())
            .chain(self.title_exact.iter())
            .chain(self.title_contains.iter())
            .any(|value| value.trim().is_empty())
        {
            return Err("Window rule conditions cannot be blank".to_string());
        }
        if self.is_empty() {
            return Err(
                "A window rule needs at least one condition (process name, class name or title)"
                    .to_string(),
            );
        }
        Ok(())
    }

    pub fn from_window(window: &WindowInfo, binding: &TitleBinding) -> Result<Self, String> {
        let process_names = window
            .process_name
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| vec![crate::guard::file_name_of(value)])
            .unwrap_or_default();
        let class_names = window
            .class_name
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| vec![value.to_string()])
            .unwrap_or_default();

        let (title_exact, title_contains) = match binding {
            TitleBinding::Exact => {
                let title = window.title.trim();
                if title.is_empty() {
                    return Err("Exact title binding requires a non-empty window title".to_string());
                }
                (vec![title.to_string()], Vec::new())
            }
            TitleBinding::Contains { text } => {
                let text = text.trim();
                if text.is_empty() {
                    return Err("Title contains binding requires non-empty text".to_string());
                }
                (Vec::new(), vec![text.to_string()])
            }
            TitleBinding::Ignore => (Vec::new(), Vec::new()),
        };

        let rule = Self {
            process_names,
            class_names,
            title_exact,
            title_contains,
        };
        rule.validate()?;
        Ok(rule)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TitleBinding {
    Exact,
    Contains { text: String },
    Ignore,
}

fn default_cloud_latency_offset_ms() -> i16 {
    0
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomWindowConfig {
    pub name: String,
    pub rule: WindowMatchRule,
    #[serde(default = "default_cloud_latency_offset_ms")]
    pub cloud_latency_offset_ms: i16,
    #[serde(default)]
    pub cloud_tuning: CloudTuning,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetSelection {
    pub kind: TargetKind,
    #[serde(default)]
    pub custom: Option<CustomWindowConfig>,
}

impl Default for TargetSelection {
    fn default() -> Self {
        Self::of(TargetKind::NativeGenshin)
    }
}

impl TargetSelection {
    pub fn of(kind: TargetKind) -> Self {
        Self { kind, custom: None }
    }

    pub fn custom(name: impl Into<String>, rule: WindowMatchRule) -> Self {
        Self {
            kind: TargetKind::CustomWindow,
            custom: Some(CustomWindowConfig {
                name: name.into(),
                rule,
                cloud_latency_offset_ms: 0,
                cloud_tuning: CloudTuning::default(),
            }),
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.kind == TargetKind::CustomWindow {
            let custom = self
                .custom
                .as_ref()
                .ok_or_else(|| "Custom window has no window selected yet".to_string())?;
            if custom.name.trim().is_empty() {
                return Err("Custom window name cannot be empty".to_string());
            }
            custom.rule.validate()?;
        }
        Ok(())
    }

    pub fn from_legacy(legacy: &WindowRule) -> Self {
        if legacy == &WindowRule::default() {
            return Self::of(TargetKind::NativeGenshin);
        }
        let mut rule = WindowMatchRule::default();
        if !legacy.class_name.trim().is_empty() {
            rule.class_names.push(legacy.class_name.clone());
        }
        rule.title_exact.extend(
            legacy
                .titles
                .iter()
                .filter(|title| !title.trim().is_empty())
                .cloned(),
        );
        Self::custom("Legacy window rule", rule)
    }

    /// Return the concrete target/rule pairs represented by this selection.
    pub fn candidates(&self) -> Vec<(TargetKind, WindowMatchRule)> {
        match self.kind {
            TargetKind::AutoDetect => profile::AUTO_DETECT_KINDS
                .iter()
                .filter_map(|kind| profile::builtin_rule(*kind).map(|rule| (*kind, rule)))
                .collect(),
            TargetKind::CustomWindow => self
                .custom
                .as_ref()
                .map(|custom| vec![(TargetKind::CustomWindow, custom.rule.clone())])
                .unwrap_or_default(),
            kind => profile::builtin_rule(kind)
                .map(|rule| vec![(kind, rule)])
                .unwrap_or_default(),
        }
    }

    fn worth_process_lookup(&self, window: &WindowInfo, locked: Option<TargetKind>) -> bool {
        let candidates = self.candidates();
        if let Some(locked) = locked {
            return candidates
                .iter()
                .find(|(kind, _)| *kind == locked)
                .is_some_and(|(_, rule)| rule.worth_process_lookup(window));
        }
        candidates
            .iter()
            .any(|(_, rule)| rule.worth_process_lookup(window))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum TargetResolution {
    Matched {
        kind: TargetKind,
        window: WindowInfo,
    },
    NoWindow,
    NoMatch,
    Ambiguous {
        kinds: Vec<TargetKind>,
    },
    NotConfigured,
}

impl TargetResolution {
    pub fn is_matched(&self) -> bool {
        matches!(self, Self::Matched { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedTarget {
    pub kind: TargetKind,
    pub window: WindowInfo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Detection {
    NotConfigured,
    NotFound,
    Found { targets: Vec<DetectedTarget> },
    Ambiguous { kinds: Vec<TargetKind> },
}

pub fn resolve_among(
    _auto_detect: bool,
    candidates: &[(TargetKind, WindowMatchRule)],
    foreground: Option<&WindowInfo>,
    locked: Option<TargetKind>,
) -> TargetResolution {
    let Some(window) = foreground else {
        return TargetResolution::NoWindow;
    };

    if let Some(locked_kind) = locked {
        return candidates
            .iter()
            .find(|(kind, _)| *kind == locked_kind)
            .filter(|(_, rule)| rule.matches(window))
            .map(|(kind, _)| TargetResolution::Matched {
                kind: *kind,
                window: window.clone(),
            })
            .unwrap_or(TargetResolution::NoMatch);
    }

    let mut matched = candidates
        .iter()
        .filter(|(_, rule)| rule.matches(window))
        .map(|(kind, _)| *kind)
        .collect::<Vec<_>>();
    matched.dedup();
    match matched.len() {
        0 => TargetResolution::NoMatch,
        1 => TargetResolution::Matched {
            kind: matched[0],
            window: window.clone(),
        },
        _ => TargetResolution::Ambiguous { kinds: matched },
    }
}

pub fn resolve_foreground(
    selection: &TargetSelection,
    foreground: Option<&WindowInfo>,
    locked: Option<TargetKind>,
) -> TargetResolution {
    if selection.validate().is_err() {
        return TargetResolution::NotConfigured;
    }
    let candidates = selection.candidates();
    if candidates.is_empty() {
        return TargetResolution::NotConfigured;
    }
    resolve_among(
        selection.kind == TargetKind::AutoDetect,
        &candidates,
        foreground,
        locked,
    )
}

pub fn detect(selection: &TargetSelection, windows: &[WindowInfo]) -> Detection {
    if selection.validate().is_err() {
        return Detection::NotConfigured;
    }
    let candidates = selection.candidates();
    if candidates.is_empty() {
        return Detection::NotConfigured;
    }

    let mut targets = Vec::new();
    let mut kinds = BTreeSet::new();
    for (kind, rule) in &candidates {
        for window in windows {
            if rule.matches(window) {
                kinds.insert(*kind);
                targets.push(DetectedTarget {
                    kind: *kind,
                    window: window.clone(),
                });
            }
        }
    }

    if targets.is_empty() {
        return Detection::NotFound;
    }
    if selection.kind == TargetKind::AutoDetect && kinds.len() > 1 {
        return Detection::Ambiguous {
            kinds: candidates
                .iter()
                .map(|(kind, _)| *kind)
                .filter(|kind| kinds.contains(kind))
                .collect(),
        };
    }
    Detection::Found { targets }
}

#[derive(Clone)]
pub struct TargetMonitor {
    source: Arc<dyn ForegroundSource>,
    selection: Arc<RwLock<TargetSelection>>,
    last_resolution: Arc<Mutex<Option<TargetResolution>>>,
}

impl std::fmt::Debug for TargetMonitor {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TargetMonitor")
            .field("selection", &self.selection())
            .field("last_resolution", &self.last_resolution())
            .finish_non_exhaustive()
    }
}

impl TargetMonitor {
    pub fn selection(&self) -> TargetSelection {
        self.selection
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn set_selection(&self, selection: TargetSelection) {
        *self
            .selection
            .write()
            .unwrap_or_else(PoisonError::into_inner) = selection;
    }

    pub fn last_resolution(&self) -> Option<TargetResolution> {
        self.last_resolution
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn foreground_now(&self) -> TargetResolution {
        let selection = self.selection();
        let foreground = self
            .source
            .foreground(&|head| selection.worth_process_lookup(head, None));
        resolve_foreground(&selection, foreground.as_ref(), None)
    }

    pub fn visible_windows(&self) -> Vec<WindowInfo> {
        self.source.visible_windows()
    }

    pub fn detect(&self) -> Detection {
        let selection = self.selection();
        detect(&selection, &self.source.visible_windows())
    }
}

pub struct TargetProbe {
    source: Arc<dyn ForegroundSource>,
    selection: Arc<RwLock<TargetSelection>>,
    last_resolution: Arc<Mutex<Option<TargetResolution>>>,
    session_lock: Mutex<Option<TargetKind>>,
}

impl std::fmt::Debug for TargetProbe {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TargetProbe").finish_non_exhaustive()
    }
}

impl TargetProbe {
    pub fn new(source: Arc<dyn ForegroundSource>, selection: Arc<RwLock<TargetSelection>>) -> Self {
        Self {
            source,
            selection,
            last_resolution: Arc::new(Mutex::new(None)),
            session_lock: Mutex::new(None),
        }
    }

    pub fn monitor(&self) -> TargetMonitor {
        TargetMonitor {
            source: Arc::clone(&self.source),
            selection: Arc::clone(&self.selection),
            last_resolution: Arc::clone(&self.last_resolution),
        }
    }

    fn observe(&self) -> TargetResolution {
        let selection = self
            .selection
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let current_lock = if selection.kind == TargetKind::AutoDetect {
            *self
                .session_lock
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
        } else {
            None
        };
        let foreground = self
            .source
            .foreground(&|head| selection.worth_process_lookup(head, current_lock));
        let resolution = resolve_foreground(&selection, foreground.as_ref(), current_lock);

        if selection.kind == TargetKind::AutoDetect {
            let mut session_lock = self
                .session_lock
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            match &resolution {
                TargetResolution::Matched { kind, .. } => *session_lock = Some(*kind),
                _ => *session_lock = None,
            }
        }
        *self
            .last_resolution
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(resolution.clone());
        resolution
    }
}

impl WindowProbe for TargetProbe {
    fn is_target_foreground(&self) -> bool {
        self.observe().is_matched()
    }

    fn session_started(&self) {
        *self
            .session_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    }
}

pub mod profile {
    use super::{SupportStatus, TargetKind, WindowMatchRule};
    use crate::guard::{DEFAULT_CLASS_NAME, DEFAULT_TITLES};

    pub const BRAVE_WINDOW_CLASS: &str = "Chrome_WidgetWin_1";

    pub const AUTO_DETECT_KINDS: [TargetKind; 3] = [
        TargetKind::NativeGenshin,
        TargetKind::GeForceNow,
        TargetKind::GenshinCloudDesktop,
    ];

    pub fn builtin_rule(kind: TargetKind) -> Option<WindowMatchRule> {
        match kind {
            TargetKind::AutoDetect | TargetKind::CustomWindow => None,
            TargetKind::NativeGenshin => Some(WindowMatchRule {
                class_names: vec![DEFAULT_CLASS_NAME.to_string()],
                title_exact: DEFAULT_TITLES
                    .iter()
                    .map(|value| value.to_string())
                    .collect(),
                ..WindowMatchRule::default()
            }),
            TargetKind::GeForceNow => Some(WindowMatchRule {
                process_names: vec!["GeForceNOW.exe".to_string()],
                ..WindowMatchRule::default()
            }),
            TargetKind::GenshinCloudDesktop => Some(WindowMatchRule {
                process_names: vec!["Genshin Impact Cloud Game.exe".to_string()],
                ..WindowMatchRule::default()
            }),
            TargetKind::BrowserCloud => Some(WindowMatchRule {
                process_names: [
                    "chrome.exe",
                    "msedge.exe",
                    "brave.exe",
                    "Google Chrome",
                    "Microsoft Edge",
                    "Brave Browser",
                ]
                .into_iter()
                .map(str::to_string)
                .collect(),
                title_contains: ["Genshin", "原神"]
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
                ..WindowMatchRule::default()
            }),
            TargetKind::BraveAnyTab => Some(WindowMatchRule {
                process_names: vec!["brave.exe".to_string(), "Brave Browser".to_string()],
                class_names: vec![BRAVE_WINDOW_CLASS.to_string()],
                ..WindowMatchRule::default()
            }),
        }
    }

    pub fn support_status(_kind: TargetKind) -> SupportStatus {
        SupportStatus::NotTested
    }
}
