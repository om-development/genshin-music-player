import { create } from 'zustand';
import { recommendOptions } from '@/core/adapter/recommend';
import type { InstrumentProfile } from '@/core/model/instrument';
import type { Score } from '@/core/model/score';
import type { AdaptOptions } from '@/core/model/timeline';
import { DEFAULT_INSTRUMENT_ID, useInstrumentStore } from './instrumentStore';

export { DEFAULT_INSTRUMENT_ID };

/** 目标乐器 id 保存在 localStorage 的键名 */
export const TARGET_INSTRUMENT_STORAGE_KEY = 'gm.targetInstrumentId';

function loadStoredTargetId(): string {
  try {
    const raw = localStorage.getItem(TARGET_INSTRUMENT_STORAGE_KEY);
    return raw !== null && raw !== '' ? raw : DEFAULT_INSTRUMENT_ID;
  } catch {
    return DEFAULT_INSTRUMENT_ID;
  }
}

function storeTargetId(targetId: string): void {
  try {
    localStorage.setItem(TARGET_INSTRUMENT_STORAGE_KEY, targetId);
  } catch {
    // localStorage 不可用时只影响下次启动的记忆
  }
}

export interface AdaptState {
  /** 目标乐器 id */
  targetId: string;
  /** 适配参数；还没有乐谱时为 null */
  options: AdaptOptions | null;
  /** 导入乐谱或恢复自动推荐之后是否又被手动修改过 */
  manual: boolean;
  /** 用户主动选择目标乐器；会写入 localStorage，下次启动恢复 */
  setTarget: (targetId: string) => void;
  /** 手动修改参数（含音轨勾选），一律标记 manual */
  setOptions: (options: AdaptOptions) => void;
  /** Apply trusted pre-adapted playback options without marking them as a user override. */
  setPreparedOptions: (options: AdaptOptions) => void;
  /** 按自动推荐重置（导入乐谱、切换目标乐器、恢复自动推荐）；来源是键盘谱且与目标乐器相同时不移调 */
  resetToRecommended: (score: Score, profile: InstrumentProfile, sourceInstrumentId?: string) => void;
}

export const useAdaptStore = create<AdaptState>()((set) => ({
  targetId: loadStoredTargetId(),
  options: null,
  manual: false,
  setTarget: (targetId) => {
    storeTargetId(targetId);
    set({ targetId });
  },
  setOptions: (options) => set({ options, manual: true }),
  setPreparedOptions: (options) => set({ options, manual: false }),
  resetToRecommended: (score, profile, sourceInstrumentId) =>
    set({ options: recommendOptions(score, profile, sourceInstrumentId), manual: false }),
}));

/**
 * 乐器列表加载完成后核对目标乐器：目标已不存在（自定义乐器被删除、文件损坏或被改名）时回到默认乐器。
 * 只有「列表成功加载」时才改写保存的记忆；加载失败（status === 'error'）只在内存里回退，
 * 避免一次临时读取失败就丢掉用户保存的选择。
 */
export function reconcileTarget(): void {
  const { entries, status } = useInstrumentStore.getState();
  if (status !== 'ready' && status !== 'error') return;
  const { targetId } = useAdaptStore.getState();
  if (entries.some((entry) => entry.profile.id === targetId)) return;
  if (status === 'ready') useAdaptStore.getState().setTarget(DEFAULT_INSTRUMENT_ID);
  else useAdaptStore.setState({ targetId: DEFAULT_INSTRUMENT_ID });
}

useInstrumentStore.subscribe(reconcileTarget);
