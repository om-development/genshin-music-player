//! KeyTimeline 校验与执行时间线生成（纯函数）。长音模式下同键相邻两次按下的
//! 提前松开量由 `KeyTimeline.release_gap_ms` 控制（未设置时至少保留 20ms released state），
//! 循环回卷衔接处同样适用，详见 `resolve_conflicts` / `resolve_loop_wrap`。

use std::collections::{BTreeMap, HashMap, HashSet};

use rand::{RngExt, SeedableRng};
use rand_chacha::ChaCha8Rng;

use crate::error::CoreError;
use crate::keymap::key_info;
use crate::model::{CloudTuning, ExecutionParams, ExecutionTimeline, KeyTimeline, TimelineEvent};

pub const MIN_SPEED: f64 = 0.5;
pub const MAX_SPEED: f64 = 2.0;
pub const MAX_JITTER_MS: f64 = 30.0;
/// 同键最小间隔的下限，保证提前后的松开时间严格落在两次按下之间
pub const MIN_REPEAT_GAP_FLOOR_MS: f64 = 2.0;
/// Same-key retriggers need a real released interval. One millisecond can be
/// accepted by SendInput yet never be observed by a game/cloud input poll.
/// Eight milliseconds stays below one 60 Hz frame while giving the target a
/// distinct key-up state before the next key-down.
pub const RELEASE_LEAD_MS: f64 = 20.0;
pub const MAX_CLOUD_MIN_KEY_DURATION_MS: u16 = 200;
pub const MAX_CLOUD_CHORD_SPREAD_MS: u16 = 100;
pub const MAX_CLOUD_RAPID_REPEAT_GAP_MS: u16 = 200;

pub fn validate_timeline(timeline: &KeyTimeline) -> Result<(), CoreError> {
    let mut previous_ms = 0.0;
    for (index, press) in timeline.presses.iter().enumerate() {
        let number = index + 1;
        if !press.t_ms.is_finite() || press.t_ms < 0.0 {
            return Err(CoreError::timeline_invalid(format!(
                "Key #{number} has an invalid time"
            )));
        }
        if press.t_ms < previous_ms {
            return Err(CoreError::timeline_invalid(format!(
                "Key #{number} is earlier than the previous key"
            )));
        }
        previous_ms = press.t_ms;
        if !(press.hold_ms.is_finite() && press.hold_ms > 0.0) {
            return Err(CoreError::timeline_invalid(format!(
                "Key #{number} hold duration must be greater than 0"
            )));
        }
        if let Some(sustain_ms) = press.sustain_ms
            && !(sustain_ms.is_finite() && sustain_ms > 0.0)
        {
            return Err(CoreError::timeline_invalid(format!(
                "Key #{number} note length must be greater than 0"
            )));
        }
        if press.codes.is_empty() {
            return Err(CoreError::timeline_invalid(format!(
                "Key #{number} has no key code"
            )));
        }
        let mut seen = HashSet::new();
        for code in &press.codes {
            if !seen.insert(code.as_str()) {
                return Err(CoreError::timeline_invalid(format!(
                    "Key #{number} contains duplicate key code '{code}'"
                )));
            }
            if key_info(code).is_none() {
                return Err(CoreError::unknown_key_code(code));
            }
        }
    }
    if let Some(release_gap_ms) = timeline.release_gap_ms
        && !(release_gap_ms.is_finite() && release_gap_ms >= 0.0)
    {
        return Err(CoreError::timeline_invalid(
            "Release gap must be greater than or equal to 0",
        ));
    }
    Ok(())
}

pub fn validate_params(params: &ExecutionParams) -> Result<(), CoreError> {
    if !(MIN_SPEED..=MAX_SPEED).contains(&params.speed) {
        return Err(CoreError::params_invalid(
            "Speed must be between 0.5 and 2.0",
        ));
    }
    if !(0.0..=MAX_JITTER_MS).contains(&params.humanize.max_jitter_ms) {
        return Err(CoreError::params_invalid(
            "Rhythm humanization offset must be between 0 and 30 ms",
        ));
    }
    if params.cloud_tuning.minimum_key_duration_ms > MAX_CLOUD_MIN_KEY_DURATION_MS {
        return Err(CoreError::params_invalid(
            "Cloud minimum key duration must be between 0 and 200 ms",
        ));
    }
    if params.cloud_tuning.chord_spread_ms > MAX_CLOUD_CHORD_SPREAD_MS {
        return Err(CoreError::params_invalid(
            "Cloud chord spread must be between 0 and 100 ms",
        ));
    }
    if params.cloud_tuning.rapid_repeat_gap_ms > MAX_CLOUD_RAPID_REPEAT_GAP_MS {
        return Err(CoreError::params_invalid(
            "Cloud rapid-repeat gap must be between 0 and 200 ms",
        ));
    }
    let range = params.range;
    if !(range.start_ms.is_finite() && range.start_ms >= 0.0 && range.end_ms > range.start_ms) {
        return Err(CoreError::params_invalid(
            "Invalid playback range: start must not be less than 0 and end must be greater than start",
        ));
    }
    Ok(())
}

/// 截取 → 变速 → 人性化 → 重新排序 → 同键冲突 → 拆成事件 → 计算时长
pub fn build_execution(
    timeline: &KeyTimeline,
    params: &ExecutionParams,
) -> Result<ExecutionTimeline, CoreError> {
    validate_timeline(timeline)?;
    validate_params(params)?;

    let mut presses = slice_and_scale(timeline, params);
    apply_humanize(&mut presses, params);
    let presses = expand_chords(&presses, params.cloud_tuning);
    let trigger_retrigger_split = timeline.presses.iter().all(|press| press.sustain_ms.is_none());
    let (mut notes, mut dropped) = resolve_conflicts(
        &presses,
        timeline.min_repeat_gap_ms,
        timeline.release_gap_ms,
        params.cloud_tuning,
        trigger_retrigger_split,
    );
    // 循环周期在回卷截短之前就固定下来：回卷会截短部分音符的松开时间，如果截短后
    // 从事件重新算周期，会把回卷时刚补出来的松开间隔又吃回去（截短用的 period_ms
    // 变小，松开时间又被下一次按下追上）。duration_ms 只算这一次，events 单独用
    // 截短后的 notes 重新生成（必须重新算，反映截短后的真实 up 时间）
    let mut duration_ms = execution_duration_ms(&to_events(&notes), params);
    // 循环回卷衔接的过密检查放在轮内冲突解决之后：轮内过滤看不到「下一轮」，
    // 回卷衔接是唯一绕过 min_repeat_gap 的路径（M2 遗留 7.7）。周期取调度器将采用
    // 的循环周期（durationMs，含区间尾部休止，已是执行时间线时间），只在 looped 生效
    if params.range.looped && !notes.is_empty() {
        // Preserve the first repeat of the next loop as well. If the wrap would violate
        // same-key safety, lengthen only the loop period instead of deleting a note.
        duration_ms = extend_loop_period_for_cloud_repeats(
            &notes,
            duration_ms,
            timeline.min_repeat_gap_ms,
            timeline.release_gap_ms,
            params.cloud_tuning,
        );
        dropped += resolve_loop_wrap(
            &mut notes,
            duration_ms,
            timeline.min_repeat_gap_ms,
            timeline.release_gap_ms,
        );
    }
    let events = to_events(&notes);

    Ok(ExecutionTimeline {
        instrument_id: timeline.instrument_id.clone(),
        events,
        duration_ms,
        source_start_ms: params.range.start_ms,
        speed: params.speed,
        looped: params.range.looped,
        dropped,
    })
}

struct ScheduledPress<'a> {
    t_ms: f64,
    codes: &'a [String],
    hold_ms: f64,
    /// 提前松开时不能短于的下限：press 原始的 hold_ms，不随 sustain 放大、也不随速度缩放
    min_hold_ms: f64,
}

struct KeyNote<'a> {
    code: &'a str,
    down_ms: f64,
    up_ms: f64,
    min_hold_ms: f64,
}

struct ScheduledKeyPress<'a> {
    t_ms: f64,
    code: &'a str,
    hold_ms: f64,
    min_hold_ms: f64,
}

fn slice_and_scale<'a>(
    timeline: &'a KeyTimeline,
    params: &ExecutionParams,
) -> Vec<ScheduledPress<'a>> {
    let range = params.range;
    timeline
        .presses
        .iter()
        .filter(|press| press.t_ms >= range.start_ms && press.t_ms < range.end_ms)
        .map(|press| ScheduledPress {
            t_ms: (press.t_ms - range.start_ms) / params.speed,
            codes: &press.codes,
            // 点按（无 sustain_ms）按住时长不随变速缩放；需要按音长按住时，
            // 目标音长按速度换算后与 hold_ms 取较大值，保证仍不短于游戏识别按键的物理下限
            hold_ms: match press.sustain_ms {
                Some(sustain_ms) => press.hold_ms.max(sustain_ms / params.speed),
                None => press.hold_ms,
            },
            min_hold_ms: press.hold_ms,
        })
        .collect()
}

/// 和弦内的键共用同一个偏移；偏移后小于 0 时取 0
fn apply_humanize(presses: &mut [ScheduledPress<'_>], params: &ExecutionParams) {
    let jitter = params.humanize.max_jitter_ms;
    if jitter <= 0.0 {
        return;
    }
    let mut rng = ChaCha8Rng::seed_from_u64(params.humanize.seed);
    for press in presses {
        let offset: f64 = rng.random_range(-jitter..=jitter);
        press.t_ms = (press.t_ms + offset).max(0.0);
    }
}

fn expand_chords<'a>(
    presses: &[ScheduledPress<'a>],
    tuning: CloudTuning,
) -> Vec<ScheduledKeyPress<'a>> {
    let mut expanded = Vec::new();
    let minimum_hold_ms = f64::from(tuning.minimum_key_duration_ms);
    let chord_spread_ms = f64::from(tuning.chord_spread_ms);
    for press in presses {
        let mut codes: Vec<_> = press.codes.iter().map(String::as_str).collect();
        if chord_spread_ms > 0.0 {
            codes.sort_unstable();
        }
        let last_index = codes.len().saturating_sub(1);
        for (index, code) in codes.into_iter().enumerate() {
            let offset_ms = if last_index == 0 {
                0.0
            } else {
                chord_spread_ms * index as f64 / last_index as f64
            };
            expanded.push(ScheduledKeyPress {
                t_ms: press.t_ms + offset_ms,
                code,
                hold_ms: press.hold_ms.max(minimum_hold_ms),
                min_hold_ms: press.min_hold_ms.max(minimum_hold_ms),
            });
        }
    }
    expanded.sort_by(|a, b| a.t_ms.total_cmp(&b.t_ms));
    expanded
}

fn resolve_conflicts<'a>(
    presses: &[ScheduledKeyPress<'a>],
    min_repeat_gap_ms: f64,
    release_gap_ms: Option<f64>,
    tuning: CloudTuning,
    trigger_retrigger_split: bool,
) -> (Vec<KeyNote<'a>>, u32) {
    let min_gap = min_repeat_gap_ms.max(MIN_REPEAT_GAP_FLOOR_MS);
    let mut notes: Vec<KeyNote<'a>> = Vec::new();
    let mut last_note: HashMap<&'a str, usize> = HashMap::new();
    for press in presses {
        let code = press.code;
        // Source onsets are the musical truth. Never accumulate repeat-safety debt by
        // pushing this down later than the source time: a 70ms repeated-note chain with
        // an 80ms safety preference used to become 0,80,160,240... and the drift depended
        // on where playback started. Keep every positive source interval anchored instead.
        let mut down_ms = press.t_ms;
        if let Some(&previous) = last_note.get(code) {
            let note = &mut notes[previous];
            // Execution events are quantized to 0.01 ms. Two distinct source onsets can
            // therefore collapse onto the same event tick after speed/humanize. If that
            // happens, forcing the previous up to be at least one tick after its down would
            // place the new down before the old up. The backend would then retrigger the key
            // only to receive the stale up one tick later, producing an effectively 0.01 ms
            // new note that real games/cloud input polls can miss deterministically.
            //
            // Preserve every musical onset, but for this sub-tick collision only, move the
            // later down to the next representable event tick. This shift is bounded to the
            // timeline's own 0.01 ms resolution and does not reintroduce min-gap timing debt.
            let previous_tick = hundredths(note.down_ms);
            if hundredths(down_ms) <= previous_tick {
                down_ms = (previous_tick + 1) as f64 / 100.0;
            }

            let lead = release_gap_ms
                .unwrap_or(RELEASE_LEAD_MS)
                .max(RELEASE_LEAD_MS);
            let preferred_gap_ms = min_gap
                .max(f64::from(tuning.rapid_repeat_gap_ms))
                .max(f64::from(tuning.minimum_key_duration_ms) + lead)
                .max(note.min_hold_ms + lead);
            let preferred_release_lead = (preferred_gap_ms - note.min_hold_ms).max(lead);
            let preferred_up = down_ms - preferred_release_lead;
            let minimum_up = note.down_ms + note.min_hold_ms;

            if preferred_up >= minimum_up {
                // There is enough source-time room for the configured hold + released state.
                note.up_ms = note.up_ms.min(preferred_up);
            } else if note.up_ms <= down_ms {
                // The source note already ends before this repeat. Do not shorten a perfectly
                // valid physical hold merely to chase a larger preferred release gap: on cloud
                // targets an unnecessarily shorter hold can be less observable than the source
                // timing itself. Keep the natural hold and use whatever released state already
                // exists between the source up and the next down.
            } else if trigger_retrigger_split {
                // Only true overlaps need compression. Trigger instruments do not require the
                // full source hold after note-on, so split the overlapping source interval into
                // held and released states instead of blocking the scheduler thread or shifting
                // the next onset. This keeps playback start-invariant and gives cloud/browser
                // polling a real released window.
                let available = (down_ms - note.down_ms).max(0.0);
                let release_window = lead.min(available / 2.0);
                let split_up = (down_ms - release_window)
                    .max(note.down_ms + 0.01)
                    .min(down_ms);
                note.up_ms = note.up_ms.min(split_up);
            } else {
                // Sustain-capable instruments preserve their source onset without silently
                // deleting the repeat. If no physical gap fits, keep the transition atomic;
                // importantly, the backend still never sleeps and cannot accumulate debt.
                note.up_ms = note.up_ms.min(down_ms);
            }
        }
        last_note.insert(code, notes.len());
        notes.push(KeyNote {
            code,
            down_ms,
            up_ms: down_ms + press.hold_ms,
            min_hold_ms: press.min_hold_ms,
        });
    }
    (notes, 0)
}

fn extend_loop_period_for_cloud_repeats(
    notes: &[KeyNote<'_>],
    period_ms: f64,
    min_repeat_gap_ms: f64,
    release_gap_ms: Option<f64>,
    tuning: CloudTuning,
) -> f64 {
    let lead = release_gap_ms.unwrap_or(RELEASE_LEAD_MS).max(RELEASE_LEAD_MS);
    let base_gap_ms = min_repeat_gap_ms
        .max(MIN_REPEAT_GAP_FLOOR_MS)
        .max(f64::from(tuning.rapid_repeat_gap_ms))
        .max(f64::from(tuning.minimum_key_duration_ms) + lead);
    let mut first_and_last: HashMap<&str, (f64, f64, f64)> = HashMap::new();
    for note in notes {
        first_and_last
            .entry(note.code)
            .and_modify(|(_, last, last_min_hold)| {
                *last = note.down_ms;
                *last_min_hold = note.min_hold_ms;
            })
            .or_insert((note.down_ms, note.down_ms, note.min_hold_ms));
    }
    first_and_last
        .values()
        .fold(period_ms, |period, (first, last, last_min_hold)| {
            let required_gap_ms = base_gap_ms.max(*last_min_hold + lead);
            period.max(last - first + required_gap_ms)
        })
}

/// Loop-wrap release handling. `extend_loop_period_for_cloud_repeats` has already
/// lengthened the period so the first press of the next round is not lost. This pass
/// only trims a previous long release when necessary; the fallback drop path remains
/// defensive for malformed/unexpected timelines and should normally stay at zero.
///
/// 对每个键本轮最后一个音符按 release_gap_ms 提前松开
/// （公式与 resolve_conflicts 一致，下一次按下换成「下一轮开头该键的按下时刻」），
/// 保证长音模式下回卷衔接处也不会因松开太晚而被游戏漏读。
fn resolve_loop_wrap<'a>(
    notes: &mut Vec<KeyNote<'a>>,
    period_ms: f64,
    min_repeat_gap_ms: f64,
    release_gap_ms: Option<f64>,
) -> u32 {
    let min_gap = min_repeat_gap_ms.max(MIN_REPEAT_GAP_FLOOR_MS);
    // notes 按按下时间有序：先收集每个键的按下位置，末位即该键本轮末按
    let mut positions: HashMap<&str, Vec<usize>> = HashMap::new();
    for (index, note) in notes.iter().enumerate() {
        positions.entry(note.code).or_default().push(index);
    }
    let mut drop_indices: Vec<usize> = Vec::new();
    // (本轮最后一个音符的下标, 下一轮开头该键按下的绝对时间)；先只读收集，
    // 避免在同一循环里既读 notes[...] 又对 notes 做可变借用
    let mut truncations: Vec<(usize, f64)> = Vec::new();
    for note_positions in positions.values() {
        let last_index = note_positions[note_positions.len() - 1];
        let last_down = notes[last_index].down_ms;
        let mut retained_first_down = last_down;
        for &index in note_positions {
            // 首按被丢后，下一次按下成为新的回卷首按，继续检查直到间隔达标
            if period_ms - last_down + notes[index].down_ms >= min_gap {
                retained_first_down = notes[index].down_ms;
                break;
            }
            drop_indices.push(index);
        }
        truncations.push((last_index, period_ms + retained_first_down));
    }
    for (index, next_down) in truncations {
        let note = &mut notes[index];
        let lead = release_gap_ms
            .unwrap_or(RELEASE_LEAD_MS)
            .max(RELEASE_LEAD_MS);
        let latest_up = (next_down - lead)
            .max(note.down_ms + note.min_hold_ms)
            .min(next_down - RELEASE_LEAD_MS);
        if note.up_ms > latest_up {
            note.up_ms = latest_up;
        }
    }
    let dropped = drop_indices.len() as u32;
    // 按下标从大到小移除，保持其余音符的相对顺序
    drop_indices.sort_unstable_by(|a, b| b.cmp(a));
    for index in drop_indices {
        notes.remove(index);
    }
    dropped
}

#[derive(Default)]
struct EventSlot {
    up: Vec<String>,
    down: Vec<String>,
}

/// 时间四舍五入到 0.01ms（以整数表示，避免浮点比较），同一时刻合并为一个事件
fn to_events(notes: &[KeyNote<'_>]) -> Vec<TimelineEvent> {
    let mut slots: BTreeMap<i64, EventSlot> = BTreeMap::new();
    for note in notes {
        let down = hundredths(note.down_ms);
        // 按住时长极短时，保证松开至少比按下晚 0.01ms
        let up = hundredths(note.up_ms).max(down + 1);
        slots
            .entry(down)
            .or_default()
            .down
            .push(note.code.to_string());
        slots.entry(up).or_default().up.push(note.code.to_string());
    }
    slots
        .into_iter()
        .map(|(time, slot)| TimelineEvent {
            t_ms: time as f64 / 100.0,
            up: slot.up,
            down: slot.down,
        })
        .collect()
}

/// 空时间线为 0；否则取最后一个事件的时间，区间终点有限时至少为区间长度 / speed（保留尾部休止，循环周期才正确）
fn execution_duration_ms(events: &[TimelineEvent], params: &ExecutionParams) -> f64 {
    let Some(last) = events.last() else {
        return 0.0;
    };
    let range = params.range;
    if range.end_ms.is_finite() {
        let range_ms = hundredths((range.end_ms - range.start_ms) / params.speed) as f64 / 100.0;
        last.t_ms.max(range_ms)
    } else {
        last.t_ms
    }
}

fn hundredths(ms: f64) -> i64 {
    (ms * 100.0).round() as i64
}
