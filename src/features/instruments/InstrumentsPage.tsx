import { Copy, Download, FilePlus, Pencil, Timer, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CUSTOM_GROUP_KEY, groupInstrumentEntries, isBuiltinInstrumentId } from '@/core/instruments/registry';
import { INSTRUMENT_CATEGORY_LABELS, type InstrumentProfile, validateInstrumentProfile } from '@/core/model/instrument';
import { midiToNoteName } from '@/core/music/pitch';
import { isPlayerActive } from '@/lib/playerStatus';
import { useAdaptStore } from '@/stores/adaptStore';
import { useNavigationStore } from '@/stores/navigationStore';
import { useInstrumentStore } from '@/stores/instrumentStore';
import { useTransportStore } from '@/stores/transportStore';
import { copyProfile } from './copyProfile';
import { InstrumentEditor } from './InstrumentEditor';
import { KeycapPreview, voiceLabel } from './KeycapPreview';
import { pickJsonFile, writeJsonFile } from './profileFiles';

interface EditingState {
  profile: InstrumentProfile;
  /** 已保存过的乐器 ID 不可修改 */
  saved: boolean;
}

/** 鼓映射按音色分组：一行一个音色，右边的音符号按升序排列；音色顺序取其最小音符号的先后 */
function groupDrumNotesByVoice(drumNotes: Record<string, string>): [string, number[]][] {
  const groups = new Map<string, number[]>();
  for (const [note, voice] of Object.entries(drumNotes)) {
    const list = groups.get(voice) ?? [];
    list.push(Number(note));
    groups.set(voice, list);
  }
  return [...groups.entries()]
    .map(([voice, notes]) => [voice, notes.sort((a, b) => a - b)] as [string, number[]])
    .sort((a, b) => a[1][0] - b[1][0]);
}

interface ConfirmState {
  title: string;
  description: string;
  actionText: string;
  onAction: () => void;
  onCancel?: () => void;
}

/** 乐器页：左侧内置 / 自定义列表，右侧详情或编辑器，支持导入 / 导出 JSON */
export function InstrumentsPage() {
  const entries = useInstrumentStore((state) => state.entries);
  const warnings = useInstrumentStore((state) => state.warnings);
  const selectedId = useInstrumentStore((state) => state.selectedId);
  const select = useInstrumentStore((state) => state.select);
  const saveProfile = useInstrumentStore((state) => state.save);
  const removeProfile = useInstrumentStore((state) => state.remove);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [dirty, setDirty] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InstrumentProfile | null>(null);
  const [importErrors, setImportErrors] = useState<string[] | null>(null);
  const [warningsOpen, setWarningsOpen] = useState(false);
  const playerActive = useTransportStore((state) => isPlayerActive(state.playerState));
  const playbackTargetId = useAdaptStore((state) => state.targetId);

  const selected = entries.find((entry) => entry.profile.id === selectedId);
  // 演奏中删除当前目标乐器会让目标回退到默认乐器，返回演奏页后界面显示的时间线与正在演奏的不一致
  const deleteBlocked = playerActive && selected?.profile.id === playbackTargetId;
  const groups = groupInstrumentEntries(entries);
  const hasCustomGroup = groups.some((group) => group.key === CUSTOM_GROUP_KEY);

  /** 有未保存修改时，先弹确认再执行 action */
  const requestLeave = (action: () => void) => {
    if (!dirty) {
      action();
      return;
    }
    setConfirmState({
      title: 'You have unsaved changes',
      description: 'Your changes will be lost if you leave. Leave anyway?',
      actionText: 'Discard changes and leave',
      onAction: action,
    });
  };

  // 编辑器有未保存修改时注册离开保护：切换页面（侧边栏）前先确认
  useEffect(() => {
    if (!dirty) return;
    useNavigationStore.getState().setLeaveGuard(
      () =>
        new Promise<boolean>((resolve) => {
          setConfirmState({
            title: 'You have unsaved changes',
            description: 'Your changes will be lost if you leave. Leave anyway?',
            actionText: 'Discard changes and leave',
            onAction: () => resolve(true),
            onCancel: () => resolve(false),
          });
        }),
    );
    return () => useNavigationStore.getState().setLeaveGuard(null);
  }, [dirty]);

  const startNew = () => {
    const profile: InstrumentProfile = {
      schemaVersion: 1,
      id: `custom-${Date.now()}`,
      name: 'New instrument',
      kind: 'pitched',
      category: 'custom',
      status: 'unverified',
      rows: [{ label: 'High', keys: [{ code: 'KeyQ', pitch: 72 }] }],
      timing: { holdMs: 30, minRepeatGapMs: 40, sustain: false },
    };
    setEditing({ profile, saved: false });
  };

  const copyToCustom = async (source: InstrumentProfile, fromBuiltin: boolean) => {
    const copy = copyProfile(source, entries.map((entry) => entry.profile.id));
    if (await saveProfile(copy)) {
      toast.success(fromBuiltin ? 'Copied as a custom instrument. You can now edit its keys' : 'Copy created');
      setEditing({ profile: copy, saved: true });
    }
  };

  const finishImport = async (profile: InstrumentProfile) => {
    if (await saveProfile(profile)) {
      toast.success('Custom instrument imported');
      setEditing(null);
      select(profile.id);
    }
  };

  const doImport = async () => {
    const picked = await pickJsonFile();
    if (!picked) return;
    let raw: unknown;
    try {
      raw = JSON.parse(picked.text);
    } catch (error) {
      toast.error(`Failed to parse JSON: ${(error as Error).message}`);
      return;
    }
    const result = validateInstrumentProfile(raw);
    if (!result.ok) {
      setImportErrors(result.errors);
      return;
    }
    const profile = result.value;
    if (isBuiltinInstrumentId(profile.id)) {
      toast.error('This ID belongs to a built-in instrument. Change the ID and import again');
      return;
    }
    if (entries.some((entry) => entry.profile.id === profile.id)) {
      setConfirmState({
        title: 'Overwrite existing instrument?',
        description: `A custom instrument with ID “${profile.id}” already exists. Importing will overwrite it.`,
        actionText: 'Overwrite',
        onAction: () => void finishImport(profile),
      });
      return;
    }
    await finishImport(profile);
  };

  const exportProfile = async (profile: InstrumentProfile) => {
    if (await writeJsonFile(`${profile.id}.json`, JSON.stringify(profile, null, 2))) {
      toast.success('Instrument profile exported');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    const transport = useTransportStore.getState();
    if (isPlayerActive(transport.playerState) && target.id === useAdaptStore.getState().targetId) {
      toast.info('Stop playback before deleting the current target instrument');
      return;
    }
    if (await removeProfile(target.id)) toast.success('Custom instrument deleted');
  };

  const renderItem = (profile: InstrumentProfile) => {
    const active = editing ? editing.profile.id === profile.id : profile.id === selectedId;
    return (
      <Button
        key={profile.id}
        variant="ghost"
        title={profile.name}
        className={`w-full justify-between gap-2 ${active ? 'bg-accent' : ''}`}
        onClick={() => {
          if (editing) {
            if (editing.profile.id === profile.id) return;
            requestLeave(() => {
              setEditing(null);
              select(profile.id);
            });
            return;
          }
          select(profile.id);
        }}
      >
        <span className="truncate">{profile.name}</span>
        <span className="flex shrink-0 items-center gap-1">
          <Badge variant="secondary">{profile.kind === 'percussion' ? 'Percussion' : 'Pitched'}</Badge>
          {profile.status === 'unverified' && <Badge variant="outline">Unverified</Badge>}
        </span>
      </Button>
    );
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-72 shrink-0 flex-col border-r p-4">
        {warnings.length > 0 && (
          <Alert className="mb-2">
            <TriangleAlert />
            <AlertTitle>
              <button
                type="button"
                className="flex items-center gap-1 text-left"
                aria-expanded={warningsOpen}
                onClick={() => setWarningsOpen((open) => !open)}
              >
                {warnings.length} custom instrument file(s) could not be read
              </button>
            </AlertTitle>
            {warningsOpen && (
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {warnings.map((warning, index) => (
                    <li key={`${index}-${warning}`}>{warning}</li>
                  ))}
                </ul>
              </AlertDescription>
            )}
          </Alert>
        )}
        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-1">
          {groups.map((group, index) => (
            <Fragment key={group.key}>
              <p className={`px-2 text-xs text-muted-foreground ${index === 0 ? 'pt-1' : 'pt-3'}`}>{group.label}</p>
              {group.entries.map((entry) => renderItem(entry.profile))}
            </Fragment>
          ))}
          {!hasCustomGroup && (
            <>
              <p className="px-2 pt-3 text-xs text-muted-foreground">Custom</p>
              <p className="px-2 py-1 text-sm text-muted-foreground">No custom instruments yet</p>
            </>
          )}
        </div>
        <div className="mt-2 flex gap-2 border-t pt-3">
          <Button variant="outline" size="sm" className="flex-1" onClick={() => requestLeave(startNew)}>
            <FilePlus /> New
          </Button>
          <Button variant="outline" size="sm" className="flex-1" onClick={() => void requestLeave(() => void doImport())}>
            <Upload /> Import JSON
          </Button>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col p-4">
        {editing ? (
          <InstrumentEditor
            key={editing.profile.id}
            profile={editing.profile}
            saved={editing.saved}
            onDirtyChange={setDirty}
            onCancel={() => requestLeave(() => setEditing(null))}
            onDone={() => setEditing(null)}
          />
        ) : selected && (
          <>
            <div>
              <h2 className="text-lg font-semibold">{selected.profile.name}</h2>
              <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <span>{selected.builtin ? 'Built-in' : 'Custom'}</span>
                <span>·</span>
                <span>{selected.profile.kind === 'percussion' ? 'Percussion' : 'Pitched'}</span>
                <span>·</span>
                <span>{INSTRUMENT_CATEGORY_LABELS[selected.profile.category]}</span>
                <Badge variant="secondary">{selected.profile.status === 'verified' ? 'Verified' : 'Unverified'}</Badge>
                <span>·</span>
                <span className="font-mono text-xs">{selected.profile.id}</span>
              </p>
            </div>
            {selected.profile.status === 'unverified' && (
              <p className="mt-1 text-sm text-muted-foreground">This instrument’s keys and pitches have not been verified in the game and may not match.</p>
            )}
            <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
              <Card>
                <CardContent className="flex flex-col gap-2 px-3 py-2">
                  <p className="text-sm text-muted-foreground">Virtual keyboard preview (click to listen)</p>
                  <KeycapPreview profile={selected.profile} />
                </CardContent>
              </Card>
              <p className="flex items-center gap-1 text-sm text-muted-foreground">
                <Timer className="size-4" />
                Hold time {selected.profile.timing.holdMs}ms · Minimum repeat gap {selected.profile.timing.minRepeatGapMs}ms ·{' '}
                {selected.profile.timing.sustain ? 'Sustains' : 'Does not sustain'}
              </p>
              {selected.profile.kind === 'percussion' && selected.profile.percussionMap && (
                <Card>
                  <CardContent className="flex flex-col gap-2 px-3 py-2">
                    <p className="text-sm font-medium">Percussion map</p>
                    {/* 按音色分组展示：GM 全音域映射有几十条，逐条一行会撑爆详情页；音名显示，悬停可见音符号 */}
                    <div className="flex flex-col gap-1">
                      {groupDrumNotesByVoice(selected.profile.percussionMap.drumNotes).map(([voice, notes]) => (
                        <p key={voice} className="flex gap-3 text-sm">
                          <span className="w-14 shrink-0">{voiceLabel(voice)}</span>
                          <span className="min-w-0 font-mono leading-6" title={notes.join(', ')}>
                            {notes.map(midiToNoteName).join(', ')}
                          </span>
                        </p>
                      ))}
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Split pitch:
                      {selected.profile.percussionMap.splitPitch === 'auto'
                        ? 'Auto (median)'
                        : midiToNoteName(selected.profile.percussionMap.splitPitch)}
                    </p>
                  </CardContent>
                </Card>
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
              {selected.builtin ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => void copyToCustom(selected.profile, true)}>
                    <Copy /> Copy as custom
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void exportProfile(selected.profile)}>
                    <Download /> Export JSON
                  </Button>
                </>
              ) : (
                <>
                  <Button size="sm" onClick={() => setEditing({ profile: selected.profile, saved: true })}>
                    <Pencil /> Edit
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void copyToCustom(selected.profile, false)}>
                    <Copy /> Copy
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void exportProfile(selected.profile)}>
                    <Download /> Export JSON
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={deleteBlocked}
                    title={deleteBlocked ? 'Stop playback before deleting the current target instrument' : undefined}
                    onClick={() => setDeleteTarget(selected.profile)}
                  >
                    <Trash2 /> Delete
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </div>
      <AlertDialog
        open={confirmState !== null}
        onOpenChange={(open) => {
          if (!open) {
            confirmState?.onCancel?.();
            setConfirmState(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmState?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmState?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                confirmState?.onCancel?.();
                setConfirmState(null);
              }}
            >
              Keep editing
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const action = confirmState?.onAction;
                setConfirmState(null);
                action?.();
              }}
            >
              {confirmState?.actionText}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTarget ? `Delete “${deleteTarget.name}”?` : ''}</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setDeleteTarget(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" onClick={() => void handleDelete()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={importErrors !== null} onOpenChange={(open) => !open && setImportErrors(null)}>
        <DialogContent showCloseButton={false} className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Instrument profile validation failed</DialogTitle>
            <DialogDescription>The imported file has the following problems. Fix them and try again:</DialogDescription>
          </DialogHeader>
          <ul className="list-disc pl-5 text-sm">
            {(importErrors ?? []).map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setImportErrors(null)}>
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
