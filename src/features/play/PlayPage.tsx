import { getCurrentWebview } from '@tauri-apps/api/webview';
import { AudioLines, FileText, FileUp, FolderOpen, Keyboard, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { previewPlayer } from '@/audio/previewPlayer';
import { adapt } from '@/core/adapter/adapt';
import { stripHoldControlOptions } from '@/core/instruments/registry';
import type { Score } from '@/core/model/score';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAppShortcuts } from '@/hooks/useAppShortcuts';
import { useAdaptation } from '@/hooks/useAdaptation';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import * as commands from '@/ipc/commands';
import { toAppError } from '@/ipc/commands';
import * as libraryIpc from '@/ipc/library';
import type { ImportSummary } from '@/ipc/library';
import { formatSpeed } from '@/lib/format';
import { isPlayerActive } from '@/lib/playerStatus';
import { notifyError } from '@/lib/notify';
import { useAdaptStore } from '@/stores/adaptStore';
import { useInstrumentStore } from '@/stores/instrumentStore';
import { useScoreStore } from '@/stores/scoreStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTransportStore } from '@/stores/transportStore';
import { AdaptOptionsPanel } from './AdaptOptionsPanel';
import { AdaptReportCard } from './AdaptReportCard';
import { pitchHistogram } from './scoreInfo';
import { ImportMenu, type TextScoreTab } from './ImportMenu';
import { InstrumentSelect } from './InstrumentSelect';
import { OutputDeviceSelect } from './OutputDeviceSelect';
import { applyScore, openLibrarySong } from './applyScore';
import { parseScoreFile, pickScoreFile, readScoreFile, writeScoreJson } from './fileIO';
import { RangeControls } from './RangeControls';
import { ScoreHeader } from './ScoreHeader';
import { TextScoreDialog, type TextScorePreset } from './TextScoreDialog';
import { TimelineBar } from './TimelineBar';
import type { SoloMode } from './TrackItem';
import { TrackList } from './TrackList';
import { SummaryLine } from './SummaryLine';
import { VirtualKeyboard } from './VirtualKeyboard';

interface TextDialogState {
  tab: TextScoreTab;
  preset?: TextScorePreset;
  /** 文本乐谱来自曲库时的歌曲 id，导入后随乐谱一起记录 */
  librarySongId?: number;
}

/** 模拟发声是否开启：开启时演奏入口不向游戏发键，改由本窗口试听发声（设置未加载时按关闭处理） */
function soundOnly(): boolean {
  return useSettingsStore.getState().settings?.simulateSound ?? false;
}

/** 拖放悬停时的全窗口遮罩（设计 01 第 4.2 节） */
function DropOverlay() {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70" data-testid="drop-overlay">
      <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-primary bg-background px-12 py-10">
        <FileUp className="size-8 text-muted-foreground" />
        <span className="text-sm font-medium">Release to import the score</span>
      </div>
    </div>
  );
}

/** 演奏页（设计 01 第 4 节） */
export function PlayPage() {
  const score = useScoreStore((state) => state.score);
  const sourceInstrumentId = useScoreStore((state) => state.sourceInstrumentId);
  const targetId = useAdaptStore((state) => state.targetId);
  const options = useAdaptStore((state) => state.options);
  const manual = useAdaptStore((state) => state.manual);
  const entries = useInstrumentStore((state) => state.entries);
  const playerState = useTransportStore((state) => state.playerState);
  const previewing = useTransportStore((state) => state.previewing);
  const execution = useTransportStore((state) => state.execution);
  const range = useTransportStore((state) => state.range);
  const loop = useTransportStore((state) => state.loop);
  const speed = useTransportStore((state) => state.speed);
  const humanizeMs = useTransportStore((state) => state.humanizeMs);
  const volume = useTransportStore((state) => state.volume);

  const targetEntry = useMemo(() => entries.find((entry) => entry.profile.id === targetId), [entries, targetId]);
  const profile = targetEntry?.profile;
  const locked = isPlayerActive(playerState);
  const hasTimeline = !!execution && execution.events.length > 0;
  const { timeline, report, rates } = useAdaptation();
  const checkedIds = useMemo(() => options?.tracks ?? [], [options]);
  const pitchStats = useMemo(() => (score ? pitchHistogram(score, checkedIds) : []), [score, checkedIds]);

  const [textDialog, setTextDialog] = useState<TextDialogState | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // 曲库打开 .txt 乐谱：由本页弹出文本乐谱对话框确认乐器后再导入（派生状态，不在 effect 里 setState）
  const pendingText = useScoreStore((state) => state.pendingText);
  const activeTextDialog: TextDialogState | null =
    textDialog ??
    (pendingText
      ? {
          tab: pendingText.tab,
          preset: { title: pendingText.title, text: pendingText.text },
          librarySongId: pendingText.librarySongId,
        }
      : null);
  const closeTextDialog = useCallback(() => {
    setTextDialog(null);
    useScoreStore.getState().setPendingText(null);
  }, []);

  // —— 执行时间线：适配结果或区间/循环/速度/人性化变化后防抖 150ms 重新生成（设计 01 第 4.8 节）；
  // useMemo 保持输入对象引用稳定，避免每次重渲染都重置防抖并反复触发 syncExecution ——
  const executionInputs = useMemo(
    () => ({ timeline, range, loop, speed, humanizeMs }),
    [timeline, range, loop, speed, humanizeMs],
  );
  const debouncedInputs = useDebouncedValue(executionInputs, 150);
  useEffect(() => {
    void useTransportStore.getState().syncExecution(debouncedInputs.timeline);
  }, [debouncedInputs]);

  // —— 参数修改时自动停止试听（设计 01 第 4.9 节） ——
  useEffect(() => {
    if (useTransportStore.getState().previewing) void useTransportStore.getState().stopPreview();
  }, [options, range, loop, speed, humanizeMs, targetId]);

  // —— 音量变化同步到试听播放器 ——
  useEffect(() => {
    previewPlayer.setVolume(volume);
  }, [volume]);

  const applyImportedScore = useCallback(
    (nextScore: Score, info: { fileName: string; sourceInstrumentId?: string; librarySongId?: number }) => {
      applyScore(nextScore, info);
    },
    [],
  );

  /**
   * 文件对话框与拖放共用的入口：先导入曲库（SHA-256 去重、受管副本），再从曲库打开，
   * 与曲库页走同一条加载路径。曲库不可用时才退回直接读取源文件，并清除“当前曲库歌曲”。
   */
  const importFromPath = useCallback(async (path: string) => {
    if (isPlayerActive(useTransportStore.getState().playerState)) {
      toast.info('Playback is running. Stop it before importing');
      return;
    }
    try {
      let summary: ImportSummary | null = null;
      try {
        summary = await libraryIpc.importPaths([path]);
      } catch (error) {
        if (toAppError(error).code !== 'IPC_UNAVAILABLE' && toAppError(error).code !== 'LIBRARY_DB') throw error;
      }
      if (summary) {
        const item = summary.items[0];
        if (item?.songId != null && (item.status === 'imported' || item.status === 'duplicate')) {
          const song = await libraryIpc.getSong(item.songId);
          if (item.status === 'duplicate') toast.info(`“${song.title}” is already in your library`);
          await openLibrarySong(song);
          return;
        }
        throw new Error(item?.message ?? 'The file could not be imported');
      }
      const data = await readScoreFile(path);
      const fileName = path.split(/[\\/]/).pop() ?? path;
      const parsed = parseScoreFile(fileName, data);
      if (parsed.kind === 'score') applyScore(parsed.score, { fileName });
      else setTextDialog({ tab: parsed.guess, preset: { title: parsed.title, text: parsed.text } });
    } catch (error) {
      notifyError(error, 'Failed to import score');
    }
  }, []);
  const importFromPathRef = useRef(importFromPath);
  useEffect(() => {
    importFromPathRef.current = importFromPath;
  });

  // —— 拖放导入（Tauri 窗口）；getCurrentWebview 会同步读取 window.__TAURI_INTERNALS__.metadata，
  // 浏览器与测试环境都没有该对象，先判断再订阅，保证静默跳过、不白屏 ——
  useEffect(() => {
    const internals = (window as { __TAURI_INTERNALS__?: { metadata?: unknown } }).__TAURI_INTERNALS__;
    if (!internals?.metadata) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'enter' || event.payload.type === 'over') setDragOver(true);
        else if (event.payload.type === 'leave') setDragOver(false);
        else if (event.payload.type === 'drop') {
          setDragOver(false);
          const path = event.payload.paths[0];
          if (path) void importFromPathRef.current(path);
        }
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const openScoreFile = useCallback(async () => {
    try {
      const path = await pickScoreFile();
      if (path) await importFromPathRef.current(path);
    } catch (error) {
      notifyError(error, 'Unable to open the score file');
    }
  }, []);

  const handleExport = useCallback(async () => {
    const current = useScoreStore.getState().score;
    if (!current) {
      toast.info('No score to export yet');
      return;
    }
    try {
      if (await writeScoreJson(current.meta.title, current)) toast.success('JSON score exported');
    } catch (error) {
      notifyError(error, 'Failed to export JSON score');
    }
  }, []);

  /** 切换目标乐器后重新计算自动推荐（设计 01 第 4.3 节） */
  const handleTargetChange = useCallback((id: string) => {
    useAdaptStore.getState().setTarget(id);
    const nextProfile = useInstrumentStore.getState().entries.find((entry) => entry.profile.id === id)?.profile;
    const currentScore = useScoreStore.getState().score;
    if (nextProfile && currentScore) {
      useAdaptStore.getState().resetToRecommended(currentScore, nextProfile, useScoreStore.getState().sourceInstrumentId ?? undefined);
    }
  }, []);

  const handlePreviewToggle = useCallback(() => {
    const transport = useTransportStore.getState();
    if (transport.previewing) {
      void transport.stopPreview();
      return;
    }
    const currentProfile = useInstrumentStore
      .getState()
      .entries.find((entry) => entry.profile.id === useAdaptStore.getState().targetId)?.profile;
    if (currentProfile) transport.startPreview(currentProfile);
  }, []);

  /** 演奏：先停止试听（设计 4.9），暂停中作为继续（设计 4.10 单轨恢复）；模拟发声开启时改由试听发声 */
  /** 单轨试听 / 演奏（设计 01 第 4.10 节）：开始前先停止整曲试听；结束后由 transportStore 恢复主时间线 */
  const handleSolo = useCallback(async (mode: SoloMode, trackId: string) => {
    const transport = useTransportStore.getState();
    if (transport.previewing) await transport.stopPreview();
    const currentScore = useScoreStore.getState().score;
    const currentEntry = useInstrumentStore
      .getState()
      .entries.find((entry) => entry.profile.id === useAdaptStore.getState().targetId);
    const currentOptions = useAdaptStore.getState().options;
    if (!currentScore || !currentEntry || !currentOptions) return;
    const currentProfile = currentEntry.profile;
    const useChordKeys = useSettingsStore.getState().settings?.useChordKeys ?? true;
    const single = adapt(currentScore, currentProfile, {
      ...stripHoldControlOptions(currentOptions, currentEntry),
      useChordKeys,
      tracks: [trackId],
    });
    // 模拟发声下与单独试听同语义：solo 标记必须记为 preview，否则 stopPreview / finishPreview
    // 不会触发 endSolo，单轨结束后标记与单轨 execution 会永久残留并污染后续演奏
    const soloMode: SoloMode = soundOnly() ? 'preview' : mode;
    const started = await useTransportStore.getState().startSolo({ mode: soloMode, trackId }, single.timeline);
    if (!started) {
      toast.info('This track has no playable notes in the current range');
      return;
    }
    if (soloMode === 'preview') {
      // 兜底停掉可能仍在发键的后端演奏（与 handlePlay / 热键 toggle 一致）：先 await stop——
      // await 返回时后端同步 emit 的 idle 事件已被消化（此刻 previewing 还是 false，无害），
      // 随后再起试听就不会被 idle 事件掐掉
      await commands.stop().catch(() => undefined);
      useTransportStore.getState().startPreview(currentProfile);
    } else void transport.play();
  }, []);

  // —— 窗口内快捷键（设计 01 第 4.12 节） ——
  useAppShortcuts({
    openFile: locked ? undefined : () => void openScoreFile(),
    previewToggle: hasTimeline && !locked ? handlePreviewToggle : undefined,
    previewStop: previewing ? () => void useTransportStore.getState().stopPreview() : undefined,
  });

  const hasScore = score !== null && options !== null && profile !== undefined;
  return (
    <TooltipProvider delayDuration={100}>
      <div className="flex h-full min-h-0">
        {hasScore && (
          <div className="flex w-[360px] shrink-0 flex-col border-r">
            <div className="flex flex-col gap-3 p-4 pb-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-muted-foreground">Score</span>
                <div className="flex items-center gap-2">
                  <ImportMenu disabled={locked} onOpenFile={() => void openScoreFile()} onPasteText={(tab) => setTextDialog({ tab })} />
                  <Button variant="outline" size="sm" disabled={locked} onClick={() => void handleExport()}>
                    Export JSON score
                  </Button>
                </div>
              </div>
              <Card>
                <CardHeader className="px-3 py-2">
                  <CardTitle className="text-sm">Target instrument</CardTitle>
                </CardHeader>
                <CardContent className="px-3 pb-3">
                  <InstrumentSelect disabled={locked} onValueChange={handleTargetChange} />
                </CardContent>
              </Card>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <TrackList
                tracks={score.tracks}
                checkedIds={checkedIds}
                rates={rates}
                pitched={profile.kind === 'pitched'}
                locked={locked}
                onSetChecked={(tracks) => useAdaptStore.getState().setOptions({ ...options, tracks })}
                onSolo={(mode, trackId) => void handleSolo(mode, trackId)}
                onToggleDrum={(trackId, isDrum) => useScoreStore.getState().setTrackDrum(trackId, isDrum)}
              />
            </div>
            <div className="border-t p-4 pt-3">
              <AdaptReportCard
                report={report}
                hasTracks={checkedIds.length > 0}
                pitchStats={pitchStats}
                percussion={profile.kind === 'percussion'}
              />
            </div>
          </div>
        )}
        {/* 右栏整体滚动：乐谱头/琴键/进度条取自然高度，演奏参数卡不再被压缩成窄条 */}
        <div className="@container flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pb-0">
          {hasScore ? (
            <>
              <ScoreHeader score={score} />
              <VirtualKeyboard />
              <TimelineBar />
              <RangeControls locked={locked} />
              {/* 合并的演奏参数卡：内容少时撑满剩余空间，多时随右栏滚动；窄容器（<560px）两节纵向堆叠 */}
              <Card className="flex-1">
                <CardHeader className="px-3 py-2">
                  <CardTitle className="text-sm">Playback settings</CardTitle>
                  <CardAction className="flex items-center gap-2">
                    {manual && (
                      <>
                        <Badge variant="secondary">Manually adjusted</Badge>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 gap-1 px-2 text-xs"
                          disabled={locked}
                          onClick={() => useAdaptStore.getState().resetToRecommended(score, profile, sourceInstrumentId ?? undefined)}
                        >
                          <RotateCcw className="size-3.5" />
                          Restore auto recommendation
                        </Button>
                      </>
                    )}
                  </CardAction>
                </CardHeader>
                <CardContent className="px-3 pb-3">
                  <div className="grid gap-3 @[560px]:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-3">
                      <AdaptOptionsPanel
                        profile={profile}
                        builtin={targetEntry?.builtin ?? true}
                        options={options}
                        locked={locked}
                        onChange={(next) => useAdaptStore.getState().setOptions(next)}
                      />
                    </div>
                    {/* 宽容器时右节用左边框与左节分隔 */}
                    <div className="flex min-w-0 flex-col gap-3 @[560px]:border-l @[560px]:pl-6">
                      <span className="text-sm font-medium">Playback controls</span>
                      <div className="flex items-center gap-3">
                        <span className="w-14 shrink-0 text-sm">Speed</span>
                        <Slider
                          className="flex-1"
                          min={0.5}
                          max={2}
                          step={0.05}
                          value={[speed]}
                          disabled={locked}
                          onValueChange={([next]) => useTransportStore.getState().setSpeed(next)}
                        />
                        <span
                          className="w-12 cursor-default text-right text-sm tabular-nums"
                          title="Double-click to reset to 1.00×"
                          onDoubleClick={() => {
                            // 双击文案与滑块是同一参数的两个入口，锁定口径一致（设计 01 第 4.9 节）
                            if (!locked) useTransportStore.getState().setSpeed(1);
                          }}
                        >
                          {formatSpeed(speed)}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="w-14 shrink-0 text-sm">Humanize</span>
                        <Slider
                          className="flex-1"
                          min={0}
                          max={30}
                          step={1}
                          value={[humanizeMs]}
                          disabled={locked}
                          onValueChange={([next]) => useTransportStore.getState().setHumanizeMs(next)}
                        />
                        <span className="w-12 text-right text-sm tabular-nums">{humanizeMs} ms</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <Label className="w-14 shrink-0 text-sm">Volume</Label>
                        <Slider
                          className="flex-1"
                          min={0}
                          max={100}
                          step={1}
                          value={[Math.round(volume * 100)]}
                          onValueChange={([next]) => useTransportStore.getState().setVolume(next / 100)}
                        />
                        <span className="w-12 text-right text-sm tabular-nums">{Math.round(volume * 100)}%</span>
                      </div>
                      <OutputDeviceSelect />
                    </div>
                  </div>
                </CardContent>
              </Card>
              <SummaryLine />
            </>
          ) : (
            <Empty className="flex-1 justify-center rounded-xl border border-dashed">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <AudioLines />
                </EmptyMedia>
                <EmptyTitle>Import a score to begin</EmptyTitle>
                <EmptyDescription>
                  Supports MIDI, keyboard scores, numbered notation and <span className="whitespace-nowrap">JSON scores</span>, or drag a file into the window.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button onClick={() => void openScoreFile()}>
                    <FolderOpen className="size-4" />
                    Open file
                  </Button>
                  <Button variant="outline" onClick={() => setTextDialog({ tab: 'keyscore' })}>
                    <Keyboard className="size-4" />
                    Paste keyboard score
                  </Button>
                  <Button variant="outline" onClick={() => setTextDialog({ tab: 'jianpu' })}>
                    <FileText className="size-4" />
                    Paste numbered notation
                  </Button>
                </div>
              </EmptyContent>
            </Empty>
          )}
        </div>
        {activeTextDialog && (
          <TextScoreDialog
            open
            initialTab={activeTextDialog.tab}
            preset={activeTextDialog.preset}
            onOpenChange={(next) => {
              if (!next) closeTextDialog();
            }}
            onImport={(imported, sourceId) => {
              closeTextDialog();
              applyImportedScore(imported, {
                fileName: `${imported.meta.title} (text import)`,
                sourceInstrumentId: sourceId,
                librarySongId: activeTextDialog.librarySongId,
              });
            }}
          />
        )}
        {dragOver && <DropOverlay />}
      </div>
    </TooltipProvider>
  );
}
