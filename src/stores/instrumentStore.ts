import { create } from 'zustand';
import { BUILTIN_INSTRUMENTS, type InstrumentEntry, mergeInstruments } from '@/core/instruments/registry';
import { type InstrumentProfile, validateInstrumentProfile } from '@/core/model/instrument';
import { deleteCustomInstrument, listCustomInstruments, saveCustomInstrument, toAppError } from '@/ipc/commands';
import { notifyError } from '@/lib/notify';
import type { AppError } from '@/ipc/types';
import type { LoadStatus } from './common';

export const DEFAULT_INSTRUMENT_ID = BUILTIN_INSTRUMENTS[0].id;

export interface MergedInstruments {
  entries: InstrumentEntry[];
  warnings: string[];
}

/**
 * 校验 list_custom_instruments 返回的原始 JSON，并与内置乐器合并：
 * 校验失败的文件、与内置或其他自定义乐器 id 冲突的配置都会被跳过，原因写进 warnings（排在后端 warnings 之后）。
 */
export function mergeCustomProfiles(rawProfiles: readonly unknown[], fileWarnings: readonly string[]): MergedInstruments {
  const warnings = [...fileWarnings];
  const valid: InstrumentProfile[] = [];
  rawProfiles.forEach((raw, index) => {
    const result = validateInstrumentProfile(raw);
    if (result.ok) valid.push(result.value);
    else warnings.push(`Custom instrument “${describeRawProfile(raw, index)}” failed validation: ${result.errors.join('; ')}`);
  });
  const merged = mergeInstruments(valid);
  return { entries: merged.entries, warnings: [...warnings, ...merged.warnings] };
}

function describeRawProfile(raw: unknown, index: number): string {
  if (typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'string' && raw.id !== '') return raw.id;
  return `File ${index + 1}`;
}

/** 合并后的乐器列表，附带保存与删除（乐器页使用） */
export interface InstrumentState {
  /** 内置乐器在前、自定义乐器在后；加载前和加载失败时只有内置乐器 */
  entries: InstrumentEntry[];
  /** 无法读取、校验失败或 id 冲突的自定义乐器文件，每条一句话 */
  warnings: string[];
  status: LoadStatus;
  /** list_custom_instruments 调用本身失败的原因 */
  error: AppError | null;
  /** 乐器页当前选中的乐器 id */
  selectedId: string;
  load: () => Promise<void>;
  /** 不存在的 id 会被忽略 */
  select: (id: string) => void;
  /** 保存（新建或同 id 覆盖）后重新加载列表并选中；失败时 toast，返回是否成功 */
  save: (profile: InstrumentProfile) => Promise<boolean>;
  /** 删除自定义乐器后重新加载列表；失败时 toast，返回是否成功 */
  remove: (id: string) => Promise<boolean>;
}

/** 选中的乐器不在新列表中时回到默认乐器 */
function keepSelection(entries: readonly InstrumentEntry[], selectedId: string): string {
  return entries.some((entry) => entry.profile.id === selectedId) ? selectedId : DEFAULT_INSTRUMENT_ID;
}

export const useInstrumentStore = create<InstrumentState>()((set, get) => ({
  entries: mergeInstruments([]).entries,
  warnings: [],
  status: 'idle',
  error: null,
  selectedId: DEFAULT_INSTRUMENT_ID,
  load: async () => {
    set({ status: 'loading', error: null });
    let next: Pick<InstrumentState, 'entries' | 'warnings' | 'status' | 'error'>;
    try {
      const { profiles, warnings } = await listCustomInstruments();
      next = { ...mergeCustomProfiles(profiles, warnings), status: 'ready', error: null };
    } catch (error) {
      const appError = toAppError(error);
      // 浏览器中打开时静默：顶部横幅已经提示无法连接后端
      if (appError.code !== 'IPC_UNAVAILABLE') notifyError(appError, 'Failed to load instruments');
      next = { entries: mergeInstruments([]).entries, warnings: [], status: 'error', error: appError };
    }
    set((state) => ({ ...next, selectedId: keepSelection(next.entries, state.selectedId) }));
  },
  select: (id) =>
    set((state) => (state.entries.some((entry) => entry.profile.id === id) ? { selectedId: id } : {})),
  save: async (profile) => {
    // 纵深防御：调用方（编辑器、导入）通常已校验，这里保证无效配置绝不会写入磁盘
    const checked = validateInstrumentProfile(profile);
    if (!checked.ok) {
      notifyError(new Error(checked.errors.join('; ')), 'Failed to save instrument');
      return false;
    }
    try {
      await saveCustomInstrument(profile);
      await get().load();
      get().select(profile.id);
      return true;
    } catch (error) {
      notifyError(error, 'Failed to save instrument');
      return false;
    }
  },
  remove: async (id) => {
    try {
      await deleteCustomInstrument(id);
      await get().load();
      return true;
    } catch (error) {
      notifyError(error, 'Failed to delete instrument');
      return false;
    }
  },
}));
