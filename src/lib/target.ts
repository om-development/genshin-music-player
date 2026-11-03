import type { Detection, SupportStatus, TargetKind, TargetResolution, WindowMatchRule } from '@/ipc/types';

/** 目标种类的显示名。浏览器云游戏不绑定单一浏览器，规则按进程名同时覆盖 Chrome / Edge / Brave */
export const TARGET_KIND_LABEL: Record<TargetKind, string> = {
  autoDetect: 'Auto-detect',
  nativeGenshin: 'Genshin Impact (local client)',
  geForceNow: 'GeForce NOW',
  genshinCloudDesktop: 'Cloud Genshin (desktop client)',
  browserCloud: 'Cloud Genshin (browser: Chrome / Edge / Brave)',
  braveAnyTab: 'Brave - Any Active Tab',
  customWindow: 'Custom window',
};

export const SUPPORT_STATUS_LABEL: Record<SupportStatus, string> = {
  supported: 'Supported',
  experimental: 'Experimental',
  unsupported: 'Unsupported',
  notTested: 'Not Tested',
};

export function targetKindLabel(kind: TargetKind): string {
  return TARGET_KIND_LABEL[kind];
}

/** 此刻前台窗口与目标的关系，一句话 */
export function describeForeground(foreground: TargetResolution): string {
  switch (foreground.state) {
    case 'matched':
      return `Foreground window is the target: ${targetKindLabel(foreground.kind)}`;
    case 'noWindow':
      return 'No readable foreground window';
    case 'noMatch':
      return 'Foreground window is not the target (playback will pause and release all keys)';
    case 'ambiguous':
      return `Foreground window matches several targets (${foreground.kinds.map(targetKindLabel).join(', ')}). No keys will be sent; pick a target manually`;
    case 'notConfigured':
      return 'No custom window selected yet';
  }
}

/** 所有可见窗口里的检测结果，一句话 */
export function describeDetection(detection: Detection): string {
  switch (detection.state) {
    case 'found':
      return `Found ${detection.targets.length} target window(s) (${targetKindLabel(detection.targets[0].kind)})`;
    case 'notFound':
      return 'No target window found';
    case 'ambiguous':
      return `Found several targets (${detection.kinds.map(targetKindLabel).join(', ')}). The app will not guess; pick a target manually`;
    case 'notConfigured':
      return 'No custom window selected yet';
  }
}

/** 规则里非空的条件，按"字段：值"列出，供自定义窗口摘要显示 */
export function ruleSummary(rule: WindowMatchRule): string[] {
  const rows: Array<[string, string[]]> = [
    ['Process name', rule.processNames],
    ['Window class', rule.classNames],
    ['Exact title', rule.titleExact],
    ['Title contains', rule.titleContains],
  ];
  return rows.filter(([, values]) => values.length > 0).map(([label, values]) => `${label}: ${values.join(' / ')}`);
}
