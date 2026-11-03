import type { StatusTone } from '@/lib/playerStatus';
import type { PlayerState } from '@/ipc/types';

export interface TransportButtonView {
  enabled: boolean;
  label: string;
}

export interface TransportStatusView {
  text: string;
  tone: StatusTone;
}

export interface TransportViewInput {
  playerState: PlayerState;
  /** 前端试听是否进行中 */
  previewing: boolean;
  /** 是否有可弹的执行时间线 */
  hasTimeline: boolean;
  /** 是否正在单轨试听或单轨演奏 */
  solo: boolean;
  /** 全局热键「开始 / 暂停」的显示文字（已做平台换算），用于暂停状态提示 */
  toggleLabel: string;
}

export interface TransportView {
  preview: TransportButtonView;
  play: TransportButtonView;
  pause: TransportButtonView;
  stop: TransportButtonView;
  status: TransportStatusView;
  /** 演奏流程进行中：导入、乐器、音轨、参数、区间全部锁定 */
  locked: boolean;
}

/** 播放控制区四个按钮与状态文字（设计 01 第 4.9 节的状态表） */
export function transportView({
  playerState = { kind: 'idle' },
  previewing = false,
  hasTimeline = false,
  solo = false,
  toggleLabel = 'F9',
}: Partial<TransportViewInput>): TransportView {
  const view: TransportView = {
    preview: { enabled: false, label: 'Preview' },
    play: { enabled: false, label: 'Play' },
    pause: { enabled: false, label: 'Pause' },
    stop: { enabled: false, label: 'Stop' },
    status: { text: 'Idle', tone: 'gray' },
    locked: false,
  };
  if (!hasTimeline) return view;
  if (previewing) {
    view.preview = { enabled: true, label: 'Stop preview' };
    view.stop = { enabled: true, label: 'Stop' };
    view.status = { text: 'Previewing', tone: 'blue' };
    if (solo) view.preview.enabled = false;
    return view;
  }
  switch (playerState.kind) {
    case 'idle':
      view.preview.enabled = true;
      view.play.enabled = true;
      break;
    case 'error':
      view.preview.enabled = true;
      view.play = { enabled: true, label: 'Restart' };
      // 停止失败（松键失败）后进入 Error，后端允许再次 Stop 重试松键，所以保持停止可用
      view.stop.enabled = true;
      view.status = { text: `Error: ${playerState.message}`, tone: 'red' };
      break;
    case 'countdown':
      view.pause = { enabled: true, label: 'Cancel' };
      view.stop.enabled = true;
      view.status = { text: `Countdown ${playerState.remainingSec}s. Switch to the game window`, tone: 'amber' };
      view.locked = true;
      break;
    case 'waitingFocus':
      view.pause = { enabled: true, label: 'Cancel' };
      view.stop.enabled = true;
      view.status = { text: 'Waiting for the Genshin window', tone: 'amber' };
      view.locked = true;
      break;
    case 'playing':
      view.pause.enabled = true;
      view.stop.enabled = true;
      view.status = { text: 'Playing', tone: 'green' };
      view.locked = true;
      break;
    case 'paused':
      view.play = { enabled: true, label: 'Resume' };
      view.stop.enabled = true;
      view.status =
        playerState.reason === 'focusLost'
          ? { text: 'Game window lost focus, paused', tone: 'red' }
          : { text: `Paused. Press ${toggleLabel} to resume`, tone: 'amber' };
      view.locked = true;
      break;
  }
  if (solo) {
    view.preview.enabled = false;
    view.play.enabled = playerState.kind === 'paused';
  }
  return view;
}
