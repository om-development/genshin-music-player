import { ArrowDown, ArrowUp, CircleAlert, Plus, Trash2, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useState } from 'react';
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
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { type InstrumentKey, type InstrumentProfile, validateInstrumentProfile } from '@/core/model/instrument';
import { midiToNoteName } from '@/core/music/pitch';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useInstrumentStore } from '@/stores/instrumentStore';
import { KeyCaptureButton } from './KeyCaptureButton';
import { KeycapPreview, parsePitchInput } from './KeycapPreview';
import { DEFAULT_PERCUSSION_MAP, PercussionMapEditor } from './PercussionMapEditor';

export interface InstrumentEditorProps {
  /** 进入编辑器时的配置 */
  profile: InstrumentProfile;
  /** 是否已经保存过（保存过的乐器 ID 不可修改） */
  saved: boolean;
  /** 草稿是否有未保存的修改（页面用于离开保护）；卸载时回调 false */
  onDirtyChange: (dirty: boolean) => void;
  /** 点击取消（未保存修改的确认由页面统一处理） */
  onCancel: () => void;
  /** 保存成功后退出编辑器 */
  onDone: () => void;
}

/** 校验错误按字段归类：能映射到字段的在字段下方显示，其余显示在表单顶部 */
interface EditorErrors {
  top: string[];
  name?: string;
  id?: string;
  holdMs?: string;
  minRepeatGapMs?: string;
  keys: Map<string, string>;
}

function computeErrors(profile: InstrumentProfile): EditorErrors {
  const result = validateInstrumentProfile(profile);
  const errors: EditorErrors = { top: [], keys: new Map() };
  if (result.ok) return errors;
  for (const message of result.errors) {
    const separator = message.indexOf(': ');
    const path = separator === -1 ? '' : message.slice(0, separator);
    const text = separator === -1 ? message : message.slice(separator + 2);
    const key = /^rows\.(\d+)\.keys\.(\d+)\./.exec(path);
    const row = /^rows\.(\d+)\.keys$/.exec(path);
    if (path === 'name') errors.name = text;
    else if (path === 'id') errors.id = text;
    else if (path === 'timing.holdMs') errors.holdMs = text;
    else if (path === 'timing.minRepeatGapMs') errors.minRepeatGapMs = text;
    else if (key) errors.keys.set(`${key[1]}-${key[2]}`, text);
    else if (row) errors.top.push(`Row ${Number(row[1]) + 1} has no keys yet`);
    else errors.top.push(message);
  }
  return errors;
}

function nextDefaultKey(kind: InstrumentProfile['kind']): InstrumentKey {
  return kind === 'pitched' ? { code: 'KeyQ', pitch: 60 } : { code: 'KeyF', voice: 'don' };
}

/** 乐器编辑器：在详情区域原地渲染的编辑表单，底部固定 [取消] [保存] 操作栏 */
export function InstrumentEditor({ profile, saved, onDirtyChange, onCancel, onDone }: InstrumentEditorProps) {
  const saveProfile = useInstrumentStore((state) => state.save);
  const [draft, setDraft] = useState<InstrumentProfile>(() => structuredClone(profile));
  const debounced = useDebouncedValue(draft, 200);
  const errors = useMemo(() => computeErrors(debounced), [debounced]);
  const problemCount = useMemo(() => {
    const result = validateInstrumentProfile(debounced);
    return result.ok ? 0 : result.errors.length;
  }, [debounced]);
  // 名称只有空白字符时 min(1) 不会报错，这里补计一次，避免"显示错误但可以保存"
  const nameEmpty = debounced.name.trim() === '';
  // 新建（未保存过）的乐器不能使用已有乐器的 ID，否则保存会静默覆盖它
  const existingIds = useInstrumentStore((state) => state.entries);
  const idTaken = (id: string) => !saved && existingIds.some((entry) => entry.profile.id === id);
  const idConflict = idTaken(debounced.id);
  const effectiveProblemCount = problemCount > 0 || nameEmpty || idConflict ? Math.max(problemCount, 1) : 0;
  const dirty = JSON.stringify(draft) !== JSON.stringify(profile);
  const [kindConfirm, setKindConfirm] = useState<InstrumentProfile['kind'] | null>(null);

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const update = (mutate: (next: InstrumentProfile) => void) => {
    setDraft((current) => {
      const next = structuredClone(current);
      mutate(next);
      return next;
    });
  };

  const updateKey = (rowIndex: number, keyIndex: number, mutate: (target: InstrumentKey) => void) => {
    update((next) => {
      mutate(next.rows[rowIndex].keys[keyIndex]);
    });
  };

  /** 音高类键在「单音 / 和弦」之间切换：清掉旧字段，给新字段一个可用初值 */
  const switchKeyType = (rowIndex: number, keyIndex: number, mode: 'pitch' | 'chord') => {
    updateKey(rowIndex, keyIndex, (target) => {
      if (mode === 'chord' && target.chord === undefined) {
        target.chord = [60, 64, 67];
        target.label = '';
        delete target.pitch;
      } else if (mode === 'pitch' && target.pitch === undefined) {
        target.pitch = 60;
        delete target.chord;
        delete target.label;
      }
    });
  };

  const requestKind = (kind: string) => {
    if (!kind || kind === draft.kind) return;
    const hasKeys = draft.rows.some((row) => row.keys.length > 0);
    if (hasKeys) setKindConfirm(kind as InstrumentProfile['kind']);
    else applyKind(kind as InstrumentProfile['kind']);
  };

  const applyKind = (kind: InstrumentProfile['kind']) => {
    setKindConfirm(null);
    update((next) => {
      next.kind = kind;
      next.rows.forEach((row) => {
        row.keys = [];
      });
      if (kind === 'percussion' && !next.percussionMap) next.percussionMap = structuredClone(DEFAULT_PERCUSSION_MAP);
    });
  };

  const handleSave = async () => {
    const result = validateInstrumentProfile(draft);
    if (!result.ok || idTaken(draft.id)) return;
    if (await saveProfile(result.value)) {
      toast.success('Instrument profile saved');
      onDone();
    }
  };

  const voices = useMemo(
    () => [...new Set(draft.rows.flatMap((row) => row.keys.map((key) => key.voice).filter((voice) => voice !== undefined)))],
    [draft],
  );
  const percussionMap = draft.kind === 'percussion' ? (draft.percussionMap ?? structuredClone(DEFAULT_PERCUSSION_MAP)) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1 pb-4">
      <div>
        <h2 className="text-lg font-semibold">{saved ? 'Edit instrument' : 'New instrument'}</h2>
        <p className="text-sm text-muted-foreground">{saved ? 'Changes are validated as you type and take effect once saved' : 'Enter a name and keys. It is added to the custom list when saved'}</p>
      </div>
      {errors.top.length > 0 && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>The profile has problems and cannot be saved</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {errors.top.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">Try it out (click to listen; reflects your edits live)</p>
          <KeycapPreview profile={draft} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="flex flex-col gap-4">
          <div className="flex items-center gap-4">
            <Label htmlFor="editor-name" className="w-28 shrink-0">
              Name
            </Label>
            <div className="flex flex-1 flex-col gap-1">
              <Input id="editor-name" value={draft.name} onChange={(event) => update((next) => { next.name = event.target.value; })} />
              {(draft.name.trim() === '' || errors.name) && (
                <p className="text-sm text-destructive">{draft.name.trim() === '' ? 'Name cannot be empty' : errors.name}</p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Label htmlFor="editor-id" className="w-28 shrink-0">
              ID
            </Label>
            <div className="flex flex-1 flex-col gap-1">
              <Input
                id="editor-id"
                value={draft.id}
                disabled={saved}
                onChange={(event) => update((next) => { next.id = event.target.value.trim(); })}
              />
              {errors.id && <p className="text-sm text-destructive">{errors.id}</p>}
              {!errors.id && idConflict && (
                <p className="text-sm text-destructive">An instrument with this ID already exists. Choose a different ID</p>
              )}
              {saved && <p className="text-sm text-muted-foreground">The ID of a saved instrument cannot be changed</p>}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Label className="w-28 shrink-0">Kind</Label>
            <ToggleGroup type="single" variant="outline" value={draft.kind} onValueChange={requestKind}>
              <ToggleGroupItem value="pitched">Pitched</ToggleGroupItem>
              <ToggleGroupItem value="percussion">Percussion</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="flex items-center gap-4">
            <Label className="w-28 shrink-0">Status</Label>
            <Select
              value={draft.status}
              onValueChange={(value) => update((next) => { next.status = value as InstrumentProfile['status']; })}
            >
              <SelectTrigger className="w-32" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="verified">Verified</SelectItem>
                <SelectItem value="unverified">Unverified</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-4">
            <Label htmlFor="editor-hold" className="w-28 shrink-0">
              Hold time
            </Label>
            <div className="flex flex-1 items-center gap-2">
              <NumberInput id="editor-hold" value={draft.timing.holdMs} onCommit={(holdMs) => update((next) => { next.timing.holdMs = holdMs; })} />
              <span className="text-sm text-muted-foreground">ms</span>
              {errors.holdMs && <p className="text-sm text-destructive">{errors.holdMs}</p>}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Label htmlFor="editor-gap" className="w-28 shrink-0">
              Minimum repeat gap
            </Label>
            <div className="flex flex-1 items-center gap-2">
              <NumberInput
                id="editor-gap"
                value={draft.timing.minRepeatGapMs}
                onCommit={(minRepeatGapMs) => update((next) => { next.timing.minRepeatGapMs = minRepeatGapMs; })}
              />
              <span className="text-sm text-muted-foreground">ms</span>
              {errors.minRepeatGapMs && <p className="text-sm text-destructive">{errors.minRepeatGapMs}</p>}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Label htmlFor="editor-sustain" className="w-28 shrink-0">
              Sustains
            </Label>
            <Switch
              id="editor-sustain"
              checked={draft.timing.sustain}
              onCheckedChange={(checked) => update((next) => { next.timing.sustain = checked; })}
            />
          </div>
        </CardContent>
      </Card>
      <section className="flex flex-col gap-3">
        {draft.rows.map((row, rowIndex) => (
          <Card key={rowIndex}>
            <CardContent className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Input
                  value={row.label}
                  placeholder="Row name (e.g. High)"
                  className="w-40"
                  aria-label={`Row ${rowIndex + 1} name`}
                  onChange={(event) => update((next) => { next.rows[rowIndex].label = event.target.value; })}
                />
                <div className="ml-auto flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Move row ${rowIndex + 1} up`}
                    disabled={rowIndex === 0}
                    onClick={() =>
                      update((next) => {
                        [next.rows[rowIndex - 1], next.rows[rowIndex]] = [next.rows[rowIndex], next.rows[rowIndex - 1]];
                      })
                    }
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Move row ${rowIndex + 1} down`}
                    disabled={rowIndex === draft.rows.length - 1}
                    onClick={() =>
                      update((next) => {
                        [next.rows[rowIndex + 1], next.rows[rowIndex]] = [next.rows[rowIndex], next.rows[rowIndex + 1]];
                      })
                    }
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Delete row ${rowIndex + 1}`}
                    disabled={draft.rows.length <= 1}
                    onClick={() =>
                      update((next) => {
                        next.rows.splice(rowIndex, 1);
                      })
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                {row.keys.map((instrumentKey, keyIndex) => {
                  const keyError = errors.keys.get(`${rowIndex}-${keyIndex}`);
                  return (
                    <Fragment key={`${rowIndex}-${keyIndex}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <KeyCaptureButton
                          value={instrumentKey.code}
                          onCapture={(code) => updateKey(rowIndex, keyIndex, (target) => { target.code = code; })}
                        />
                        {draft.kind === 'pitched' ? (
                          instrumentKey.chord === undefined ? (
                            <>
                              <KeyTypeToggle
                                ariaLabel={`Key type of key ${keyIndex + 1} in row ${rowIndex + 1}`}
                                value="pitch"
                                onChange={(mode) => switchKeyType(rowIndex, keyIndex, mode)}
                              />
                              <PitchInput
                                ariaLabel={`Pitch of key ${keyIndex + 1} in row ${rowIndex + 1}`}
                                pitch={instrumentKey.pitch}
                                invalid={keyError !== undefined}
                                onCommit={(pitch) => updateKey(rowIndex, keyIndex, (target) => { target.pitch = pitch; })}
                              />
                            </>
                          ) : (
                            <>
                              <KeyTypeToggle
                                ariaLabel={`Key type of key ${keyIndex + 1} in row ${rowIndex + 1}`}
                                value="chord"
                                onChange={(mode) => switchKeyType(rowIndex, keyIndex, mode)}
                              />
                              <ChordLabelInput
                                ariaLabel={`Chord name of key ${keyIndex + 1} in row ${rowIndex + 1}`}
                                value={instrumentKey.label}
                                onCommit={(label) => updateKey(rowIndex, keyIndex, (target) => { target.label = label; })}
                              />
                              <ChordNotesInput
                                ariaLabel={`Chord notes of key ${keyIndex + 1} in row ${rowIndex + 1}`}
                                chord={instrumentKey.chord}
                                invalid={keyError !== undefined}
                                onCommit={(chord) => updateKey(rowIndex, keyIndex, (target) => { target.chord = chord; })}
                              />
                            </>
                          )
                        ) : (
                          <Input
                            value={instrumentKey.voice ?? ''}
                            placeholder="don / ka"
                            className="w-32"
                            aria-label={`Voice of key ${keyIndex + 1} in row ${rowIndex + 1}`}
                            onChange={(event) => updateKey(rowIndex, keyIndex, (target) => { target.voice = event.target.value.trim(); })}
                          />
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          aria-label={`Delete key ${keyIndex + 1} in row ${rowIndex + 1}`}
                          disabled={row.keys.length <= 1}
                          onClick={() =>
                            update((next) => {
                              next.rows[rowIndex].keys.splice(keyIndex, 1);
                            })
                          }
                        >
                          <X />
                        </Button>
                      </div>
                      {/* 错误提示独立渲染在键行正下方，不混入 flex-wrap 行，换行位置稳定 */}
                      {keyError && <p className="text-sm text-destructive">{keyError}</p>}
                    </Fragment>
                  );
                })}
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-start"
                  aria-label={`Add a key to row ${rowIndex + 1}`}
                  disabled={row.keys.length >= 12}
                  onClick={() => update((next) => { next.rows[rowIndex].keys.push(nextDefaultKey(next.kind)); })}
                >
                  <Plus /> Add key
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={draft.rows.length >= 4}
          onClick={() => update((next) => { next.rows.push({ label: '', keys: [nextDefaultKey(next.kind)] }); })}
        >
          <Plus /> Add row
        </Button>
      </section>
      {percussionMap && (
        <PercussionMapEditor
          voices={voices}
          map={percussionMap}
          onChange={(map) => update((next) => { next.percussionMap = map; })}
        />
      )}
      <div className="sticky bottom-0 flex items-center gap-3 border-t bg-background py-3">
        <span className="text-sm text-muted-foreground">
          {effectiveProblemCount > 0 ? `${effectiveProblemCount} validation error(s)` : dirty ? 'You have unsaved changes' : 'No changes'}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={effectiveProblemCount > 0} onClick={() => void handleSave()}>
            Save
          </Button>
        </div>
      </div>
      <AlertDialog open={kindConfirm !== null}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change instrument kind?</AlertDialogTitle>
            <AlertDialogDescription>Changing the kind clears all keys.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setKindConfirm(null)}>Keep editing</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" onClick={() => kindConfirm && applyKind(kindConfirm)}>
              Change and clear
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function NumberInput({ id, value, onCommit }: { id: string; value: number; onCommit: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  return (
    <Input
      id={id}
      type="number"
      min={1}
      max={1000}
      value={text}
      className="w-24"
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const parsed = Number(text);
        if (text.trim() !== '' && Number.isFinite(parsed)) onCommit(Math.round(parsed));
        else setText(String(value));
      }}
    />
  );
}

/** 音高类键的类型切换：单音（pitch）或和弦（chord + label） */
function KeyTypeToggle({ ariaLabel, value, onChange }: { ariaLabel: string; value: 'pitch' | 'chord'; onChange: (mode: 'pitch' | 'chord') => void }) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      aria-label={ariaLabel}
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next as 'pitch' | 'chord');
      }}
    >
      <ToggleGroupItem value="pitch">Single note</ToggleGroupItem>
      <ToggleGroupItem value="chord">Chord</ToggleGroupItem>
    </ToggleGroup>
  );
}

/** 和弦名（如 C、Dm）；空字符串由 schema 的"和弦需要名称"校验兜底 */
function ChordLabelInput({ ariaLabel, value, onCommit }: { ariaLabel: string; value: string | undefined; onCommit: (label: string) => void }) {
  const [text, setText] = useState(value ?? '');
  // 行的上移 / 下移 / 删除会复用同一位置的组件实例：外部值变化而本地文本对不上时同步显示
  const [prev, setPrev] = useState(value);
  if (prev !== value) {
    setPrev(value);
    setText(value ?? '');
  }
  return (
    <Input
      aria-label={ariaLabel}
      value={text}
      placeholder="C / Dm"
      className="w-24"
      onChange={(event) => setText(event.target.value)}
      onBlur={() => onCommit(text.trim())}
    />
  );
}

function ChordNotesInput({
  ariaLabel,
  chord,
  invalid,
  onCommit,
}: {
  ariaLabel: string;
  chord: number[];
  invalid: boolean;
  onCommit: (chord: number[]) => void;
}) {
  const format = (notes: number[]) => notes.map(midiToNoteName).join(' ');
  const [text, setText] = useState(() => format(chord));
  const [invalidText, setInvalidText] = useState(false);
  const [prev, setPrev] = useState(chord);
  if (prev !== chord) {
    setPrev(chord);
    if (text !== format(chord)) {
      setText(format(chord));
      setInvalidText(false);
    }
  }
  return (
    <Input
      aria-label={ariaLabel}
      value={text}
      placeholder="C4 E4 G4(2–7 notes)"
      className="w-56"
      aria-invalid={(invalidText || invalid) || undefined}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const tokens = text.split(/[\s,，]+/).filter(Boolean);
        const notes = tokens.map(parsePitchInput);
        if (tokens.length < 2 || tokens.length > 7 || notes.some((note) => note === undefined)) {
          setInvalidText(true);
          return;
        }
        // schema 要求严格递增：提交前排序去重
        const sorted = [...new Set(notes as number[])].sort((a, b) => a - b);
        setInvalidText(false);
        setText(format(sorted));
        onCommit(sorted);
      }}
    />
  );
}

function PitchInput({
  ariaLabel,
  pitch,
  invalid,
  onCommit,
}: {
  ariaLabel: string;
  pitch: number | undefined;
  invalid: boolean;
  onCommit: (pitch: number | undefined) => void;
}) {
  const [text, setText] = useState(() => (pitch === undefined ? '' : `${midiToNoteName(pitch)} (${pitch})`));
  const [invalidText, setInvalidText] = useState(false);
  // 行的上移 / 下移 / 删除会复用同一位置的组件实例：pitch 变化而本地文本对不上时，
  // 在 render 期间同步文本，避免失焦把旧位置的输入提交到错位的键
  const [prevPitch, setPrevPitch] = useState(pitch);
  if (prevPitch !== pitch) {
    setPrevPitch(pitch);
    if (parsePitchInput(text) !== pitch) {
      setText(pitch === undefined ? '' : `${midiToNoteName(pitch)} (${pitch})`);
      setInvalidText(false);
    }
  }
  return (
    <Input
      aria-label={ariaLabel}
      value={text}
      placeholder="C4 or 60"
      className="w-36"
      aria-invalid={(invalidText || invalid) || undefined}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const parsed = parsePitchInput(text);
        if (parsed === undefined) {
          setInvalidText(true);
          return;
        }
        setInvalidText(false);
        setText(`${midiToNoteName(parsed)} (${parsed})`);
        onCommit(parsed);
      }}
    />
  );
}
