import { toast } from 'sonner';
import type { Score } from '@/core/model/score';
import * as library from '@/ipc/library';
import { notifyError } from '@/lib/notify';
import { isPlayerActive } from '@/lib/playerStatus';
import { useAdaptStore } from '@/stores/adaptStore';
import { useInstrumentStore } from '@/stores/instrumentStore';
import { useScoreStore } from '@/stores/scoreStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTransportStore } from '@/stores/transportStore';
import { parseScoreFile } from './fileIO';
import { scoreDurationMs } from './scoreInfo';

export const applyScoreGuardMessage = 'Playback is running. Stop it before opening another song';

export interface ApplyScoreInfo {
  fileName: string;
  sourceInstrumentId?: string;
  /** 乐谱来自曲库时的歌曲 id；后端据此在真正发音时记录播放历史，其他来源传 undefined */
  librarySongId?: number;
}

/**
 * 导入成功后的统一入口（设计 01 第 4.2 节）：重置 transport → 重置推荐参数 → 写入乐谱 →
 * 同步“当前曲库歌曲”给后端。文件对话框、拖放、文本导入和曲库打开都走这里，没有第二条加载路径。
 * 演奏进行中拒绝切换，返回 false。
 */
export function applyScore(nextScore: Score, info: ApplyScoreInfo, options: { silent?: boolean } = {}): boolean {
  if (isPlayerActive(useTransportStore.getState().playerState)) {
    toast.info('Playback is running. Stop it before importing');
    return false;
  }
  useTransportStore
    .getState()
    .resetForScore({ startMs: 0, endMs: scoreDurationMs(nextScore) }, useSettingsStore.getState().settings?.defaultHumanizeMs ?? 0);
  const targetProfile = useInstrumentStore
    .getState()
    .entries.find((entry) => entry.profile.id === useAdaptStore.getState().targetId)?.profile;
  if (targetProfile) useAdaptStore.getState().resetToRecommended(nextScore, targetProfile, info.sourceInstrumentId);
  useScoreStore.getState().setScore(nextScore, info);
  // 非曲库乐谱必须显式清除，否则上一首曲库歌曲会被误记播放历史。失败只影响历史，不影响演奏
  void library.setActiveSong(info.librarySongId ?? null).catch(() => undefined);
  if (!options.silent) toast.success(`Imported “${nextScore.meta.title}”`);
  return true;
}

/**
 * 从曲库打开一首歌：读取受管文件字节 → 现有解析器 → applyScore。
 * 文本乐谱需要用户在文本乐谱对话框里确认乐器，所以只登记 pendingText，由演奏页接手。
 */
export async function openLibrarySong(song: Pick<library.SongSummary, 'id' | 'title' | 'originalFilename' | 'format'>): Promise<boolean> {
  try {
    const data = await library.readSong(song.id);
    const parsed = parseScoreFile(song.originalFilename, data);
    if (parsed.kind === 'text') {
      useScoreStore.getState().setPendingText({
        tab: parsed.guess,
        title: parsed.title,
        text: parsed.text,
        librarySongId: song.id,
      });
      return true;
    }
    return applyScore(parsed.score, { fileName: song.originalFilename, librarySongId: song.id });
  } catch (error) {
    notifyError(error, `Unable to open “${song.title}”`);
    return false;
  }
}
