//! 与前端共享的数据类型，字段一律 camelCase。
//! `KeyTimeline` / `Press` 与 M1 的 `src/core/model/timeline.ts` 逐字段对应。

use serde::{Deserialize, Serialize};

/// 一次按键动作；codes 有多个时表示和弦，需要原子发送
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Press {
    pub t_ms: f64,
    pub codes: Vec<String>,
    pub hold_ms: f64,
    /// 需要按音长按住时的目标音长（未经变速）；前端只在音长大于 holdMs 时才会设置
    #[serde(default)]
    pub sustain_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyTimeline {
    pub instrument_id: String,
    pub duration_ms: f64,
    pub min_repeat_gap_ms: f64,
    /// 按 tMs 升序
    pub presses: Vec<Press>,
    /// 长音模式下同键再次按下前至少提前松开的毫秒数（0–200）；仅长音模式下有值，缺省时按 20ms（RELEASE_LEAD_MS）处理
    #[serde(default)]
    pub release_gap_ms: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Humanize {
    /// 0..=30，0 表示关闭
    pub max_jitter_ms: f64,
    pub seed: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRange {
    pub start_ms: f64,
    pub end_ms: f64,
    #[serde(rename = "loop")]
    pub looped: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionParams {
    /// 0.5..=2.0
    pub speed: f64,
    pub humanize: Humanize,
    pub range: PlayRange,
    /// Optional cloud-safe output tuning. All zero values preserve the existing timeline.
    #[serde(default)]
    pub cloud_tuning: CloudTuning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudTuning {
    /// Minimum output hold duration in milliseconds; 0 disables the rule.
    #[serde(default)]
    pub minimum_key_duration_ms: u16,
    /// Maximum deterministic stagger across a chord in milliseconds; 0 disables the rule.
    #[serde(default)]
    pub chord_spread_ms: u16,
    /// Minimum same-key down-to-down spacing in milliseconds; 0 disables the rule.
    #[serde(default)]
    pub rapid_repeat_gap_ms: u16,
}

impl Default for ExecutionParams {
    /// 原速、不做人性化、播放整首、不循环
    fn default() -> Self {
        Self {
            speed: 1.0,
            humanize: Humanize {
                max_jitter_ms: 0.0,
                seed: 0,
            },
            range: PlayRange {
                start_ms: 0.0,
                end_ms: f64::INFINITY,
                looped: false,
            },
            cloud_tuning: CloudTuning::default(),
        }
    }
}

/// 同一时刻先处理 up 再处理 down
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEvent {
    pub t_ms: f64,
    pub up: Vec<String>,
    pub down: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionTimeline {
    pub instrument_id: String,
    /// tMs 从 0 开始、升序、互不相同
    pub events: Vec<TimelineEvent>,
    /// 最后一个事件的时间
    pub duration_ms: f64,
    pub source_start_ms: f64,
    pub speed: f64,
    #[serde(rename = "loop")]
    pub looped: bool,
    /// 变速后同键过密被丢弃的按键数
    pub dropped: u32,
}
