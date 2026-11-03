/**
 * 前后端共享的数据类型，与 docs/_internal/design/02-执行核心与IPC接口设计.md 第 3、7.1、10、11 节逐字段对应。
 * Rust 端一律 camelCase 序列化；KeyTimeline / Press 直接复用 M1 的 src/core/model/timeline.ts。
 */

export type { KeyTimeline, Press } from '@/core/model/timeline';

export interface Humanize {
  /** 0..30，0 表示关闭 */
  maxJitterMs: number;
  /** 0..2^31 范围内的整数，避免超出 JS 安全整数 */
  seed: number;
}

/** 单位是乐谱时间 */
export interface PlayRange {
  startMs: number;
  endMs: number;
  loop: boolean;
}

export interface CloudTuning {
  /** Minimum output key hold duration; 0 disables it. */
  minimumKeyDurationMs: number;
  /** Deterministic chord stagger window; 0 disables it. */
  chordSpreadMs: number;
  /** Minimum same-key down-to-down spacing; 0 disables it. */
  rapidRepeatGapMs: number;
}

export interface ExecutionParams {
  /** 0.5..2.0 */
  speed: number;
  humanize: Humanize;
  range: PlayRange;
  cloudTuning: CloudTuning;
}

/** 同一时刻先处理 up 再处理 down */
export interface TimelineEvent {
  tMs: number;
  up: string[];
  down: string[];
}

export interface ExecutionTimeline {
  instrumentId: string;
  /** tMs 从 0 开始、升序、互不相同 */
  events: TimelineEvent[];
  /** 最后一个事件的时间；range.endMs 有限时至少为 (endMs − startMs) / speed（保留尾部休止，循环周期才正确）；空时间线为 0 */
  durationMs: number;
  sourceStartMs: number;
  speed: number;
  loop: boolean;
  /** 变速后同键过密被丢弃的按键数 */
  dropped: number;
}

export type PauseReason = 'user' | 'focusLost';

export type PlayerState =
  | { kind: 'idle' }
  | { kind: 'countdown'; remainingSec: number }
  | { kind: 'waitingFocus' }
  | { kind: 'playing' }
  | { kind: 'paused'; reason: PauseReason; positionMs: number }
  | { kind: 'error'; code: string; message: string };

export interface Progress {
  /** 执行时间（从 0 开始） */
  positionMs: number;
  /** 乐谱时间 = sourceStartMs + positionMs × speed */
  sourcePositionMs: number;
}

export interface Summary {
  /** 自然播完为 true，被停止为 false */
  completed: boolean;
  eventsSent: number;
  latenessP50Ms: number;
  latenessP95Ms: number;
  latenessMaxMs: number;
  dropped: number;
  /** 调度停顿（超过 500ms）平移时间原点的次数：平移后的日志 lateness 都接近 0，靠它判断发生过停顿 */
  resyncCount: number;
  logPath: string | null;
}

export type Platform = 'windows' | 'macos' | 'linux';
export type BackendKind = 'windows' | 'macos' | 'mock';

export interface InputEnvironmentStatus {
  state: 'safe' | 'risky' | 'unknown' | 'notApplicable';
  foregroundLanguageId: string | null;
  foregroundLanguage: 'English' | 'Vietnamese' | 'Other' | null;
  vietnameseLayoutActive: boolean | null;
  detectedInputTools: string[];
  processScanAvailable: boolean;
  message: string;
}

export interface EnvInfo {
  platform: Platform;
  backend: BackendKind;
  /** 只有 Windows 上有值 */
  elevated: boolean | null;
  /** 只有 macOS 上有值：是否已授予辅助功能权限（CGEvent 发键的前提） */
  trusted: boolean | null;
  appVersion: string;
  dataDir: string;
  logsDir: string;
  startupWarnings: string[];
}

/** list_custom_instruments 的返回值：profiles 是未经校验的原始 JSON，由前端用 zod 校验 */
export interface CustomInstrumentList {
  profiles: unknown[];
  warnings: string[];
}

export interface Hotkeys {
  toggle: string;
  stop: string;
}

export interface Shortcuts {
  openFile: string;
  previewToggle: string;
  previewStop: string;
}

/** 演奏目标种类。autoDetect 是选择模式，不是具体目标。与 Rust `TargetKind` 一致 */
export const TARGET_KINDS = [
  'autoDetect',
  'nativeGenshin',
  'geForceNow',
  'genshinCloudDesktop',
  'browserCloud',
  'braveAnyTab',
  'customWindow',
] as const;

export type TargetKind = (typeof TARGET_KINDS)[number];

/** 支持状态，只有这四个取值；没有真机验证证据就是 notTested */
export type SupportStatus = 'supported' | 'experimental' | 'unsupported' | 'notTested';

/** 窗口匹配规则：非空的组之间"并且"，组内"或者"。不含窗口句柄 */
export interface WindowMatchRule {
  processNames: string[];
  classNames: string[];
  titleExact: string[];
  titleContains: string[];
}

/** 从窗口生成自定义规则时标题的处理方式 */
export type TitleBinding = { kind: 'exact' } | { kind: 'contains'; text: string } | { kind: 'ignore' };

/** 一次读取到的窗口快照。没有句柄，不是持久身份 */
export interface WindowInfo {
  processName: string | null;
  className: string | null;
  title: string;
}

export const DEFAULT_CLOUD_TUNING: CloudTuning = {
  minimumKeyDurationMs: 0,
  chordSpreadMs: 0,
  rapidRepeatGapMs: 0,
};

export interface CustomWindowConfig {
  name: string;
  rule: WindowMatchRule;
  /** Profile timing offset: negative dispatches earlier, positive dispatches later. */
  cloudLatencyOffsetMs: number;
  cloudTuning: CloudTuning;
}

export interface TargetSelection {
  kind: TargetKind;
  /** Only used when kind is customWindow. */
  custom: CustomWindowConfig | null;
}

/** 此刻前台窗口是否是目标。只有 matched 允许发键 */
export type TargetResolution =
  | { state: 'matched'; kind: TargetKind; window: WindowInfo }
  | { state: 'noWindow' }
  | { state: 'noMatch' }
  | { state: 'ambiguous'; kinds: TargetKind[] }
  | { state: 'notConfigured' };

export interface DetectedTarget {
  kind: TargetKind;
  window: WindowInfo;
}

/** 在所有可见窗口里检测目标的结果（不涉及前台） */
export type Detection =
  | { state: 'notConfigured' }
  | { state: 'notFound' }
  | { state: 'found'; targets: DetectedTarget[] }
  | { state: 'ambiguous'; kinds: TargetKind[] };

/** get_target_status 的返回值 */
export interface TargetStatus {
  selection: TargetSelection;
  support: SupportStatus;
  foreground: TargetResolution;
  detection: Detection;
}

export interface Settings {
  /** 全局热键，由 Rust 注册 */
  hotkeys: Hotkeys;
  /** 窗口内快捷键，由前端监听 */
  shortcuts: Shortcuts;
  /** 0..10 */
  countdownSec: number;
  /** 演奏目标；旧版 targetWindow 由后端迁移 */
  target: TargetSelection;
  /** Offsets for explicit cloud-capable target kinds. Missing entries mean 0 ms. */
  cloudLatencyOffsets: Partial<Record<Exclude<TargetKind, 'autoDetect' | 'nativeGenshin' | 'customWindow'>, number>>;
  /** Cloud-safe output tuning for explicit cloud-capable target kinds. Missing entries disable tuning. */
  cloudTuning: Partial<Record<Exclude<TargetKind, 'autoDetect' | 'nativeGenshin' | 'customWindow'>, CloudTuning>>;
  /** 0..30 */
  defaultHumanizeMs: number;
  writeExecutionLog: boolean;
  /** 模拟发声：开启后"演奏"不向游戏发键，改由本窗口的合成音色播放 */
  simulateSound: boolean;
  /** 和弦键匹配（M6）：关闭后和弦乐器不再使用和弦键，全部逐音按下 */
  useChordKeys: boolean;
  /** 演奏启动缓冲（毫秒，0..500，0 关闭）：缓解部分环境下首个事件不稳定，不是已证实的延迟修复 */
  startupSettleMs: number;
  /** Native Composer loopback port persisted across app restarts. */
  composerPort: number | null;
}

/** 与 Rust 端 Settings::default() 一致 */
export const DEFAULT_SETTINGS: Settings = {
  hotkeys: { toggle: 'F9', stop: 'F10' },
  shortcuts: { openFile: 'CmdOrCtrl+O', previewToggle: 'Space', previewStop: 'Escape' },
  countdownSec: 3,
  target: { kind: 'nativeGenshin', custom: null },
  cloudLatencyOffsets: {},
  cloudTuning: {},
  defaultHumanizeMs: 0,
  writeExecutionLog: true,
  simulateSound: false,
  useChordKeys: true,
  startupSettleMs: 150,
  composerPort: null,
};

export const BACKEND_ERROR_CODES = [
  'TIMELINE_INVALID',
  'UNKNOWN_KEY_CODE',
  'PARAMS_INVALID',
  'NO_EXECUTION',
  'PLAYER_BUSY',
  'INVALID_STATE',
  'INPUT_SEND_FAILED',
  'INPUT_ENVIRONMENT_UNSAFE',
  'PLAYER_PANIC',
  'NOT_SUPPORTED',
  'ELEVATION_FAILED',
  'INSTRUMENT_INVALID',
  'INSTRUMENT_ID_CONFLICT',
  'INSTRUMENT_NOT_FOUND',
  'SETTINGS_INVALID',
  'HOTKEY_REGISTER_FAILED',
  'STORAGE_IO',
  'LIBRARY_DB',
  'LIBRARY_NOT_FOUND',
  'LIBRARY_INVALID',
  'LIBRARY_CONFLICT',
  'LIBRARY_FILE',
] as const;

export type BackendErrorCode = (typeof BACKEND_ERROR_CODES)[number];

/**
 * 前端补充的错误码：
 * - IPC_UNAVAILABLE：不在 Tauri 窗口中运行（例如直接在浏览器里打开 pnpm dev 的页面）；
 * - UNKNOWN：后端返回了无法识别的错误。
 */
export type FrontendErrorCode = 'IPC_UNAVAILABLE' | 'UNKNOWN';

export type ErrorCode = BackendErrorCode | FrontendErrorCode;

export function isBackendErrorCode(value: unknown): value is BackendErrorCode {
  return typeof value === 'string' && (BACKEND_ERROR_CODES as readonly string[]).includes(value);
}

/** 所有 IPC 调用失败时抛出的错误；message 是给用户看的中文 */
export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}
