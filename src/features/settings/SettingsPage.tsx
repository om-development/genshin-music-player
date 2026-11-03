import { Copy, Settings as SettingsIcon, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DEFAULT_CLOUD_TUNING, DEFAULT_SETTINGS, type CloudTuning, type Hotkeys, type Settings, type Shortcuts } from '@/ipc/types';
import { estimateCloudTimingOffset } from '@/core/timing/cloudCalibration';
import { isPlayerActive } from '@/lib/playerStatus';
import { findShortcutConflicts, getShortcut, guessPlatform, SHORTCUT_FIELDS, type ShortcutField } from '@/lib/shortcuts';
import { useDisclaimerStore } from '@/stores/disclaimerStore';
import { useEnvStore } from '@/stores/envStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTransportStore } from '@/stores/transportStore';
import { useThemeStore } from '@/stores/themeStore';
import { HotkeyInput } from './HotkeyInput';
import { TargetPicker } from './TargetPicker';

const PLATFORM_LABEL = { windows: 'Windows', macos: 'macOS', linux: 'Linux' } as const;

const DEFAULT_VALUE: Record<ShortcutField, string> = {
  'hotkeys.toggle': DEFAULT_SETTINGS.hotkeys.toggle,
  'hotkeys.stop': DEFAULT_SETTINGS.hotkeys.stop,
  'shortcuts.openFile': DEFAULT_SETTINGS.shortcuts.openFile,
  'shortcuts.previewToggle': DEFAULT_SETTINGS.shortcuts.previewToggle,
  'shortcuts.previewStop': DEFAULT_SETTINGS.shortcuts.previewStop,
};

/** 快捷键字段 → 对应设置分段中的键 */
function setShortcutValue(base: Settings, field: ShortcutField, value: string): Settings {
  if (field.startsWith('hotkeys.')) {
    const key = field.slice('hotkeys.'.length) as keyof Hotkeys;
    return { ...base, hotkeys: { ...base.hotkeys, [key]: value } };
  }
  const key = field.slice('shortcuts.'.length) as keyof Shortcuts;
  return { ...base, shortcuts: { ...base.shortcuts, [key]: value } };
}

/** 设置页：六个分组的显式保存表单，底部操作栏常驻，未修改时按钮禁用以避免高度跳动 */
export function SettingsPage() {
  const settings = useSettingsStore((state) => state.settings);
  const draft = useSettingsStore((state) => state.draft);
  const saving = useSettingsStore((state) => state.saving);
  const setDraft = useSettingsStore((state) => state.setDraft);
  const saveDraft = useSettingsStore((state) => state.saveDraft);
  const resetDraft = useSettingsStore((state) => state.resetDraft);
  const env = useEnvStore((state) => state.env);
  const playerState = useTransportStore((state) => state.playerState);
  const themeMode = useThemeStore((state) => state.mode);
  const setThemeMode = useThemeStore((state) => state.setMode);
  const reviewRisk = useDisclaimerStore((state) => state.review);
  const platform = env?.platform ?? guessPlatform(navigator.userAgent);
  const playerActive = isPlayerActive(playerState);
  const [calibrationSamples, setCalibrationSamples] = useState<number[]>([]);
  const [calibrationActive, setCalibrationActive] = useState(false);
  const [calibrationCueAt, setCalibrationCueAt] = useState<number | null>(null);
  const [calibrationCueReady, setCalibrationCueReady] = useState(false);

  const current = draft ?? settings;
  const calibration = estimateCloudTimingOffset(calibrationSamples);
  const isDirty = draft !== null && settings !== null && JSON.stringify(draft) !== JSON.stringify(settings);
  const conflicts = useMemo(() => {
    if (!draft) return new Set<ShortcutField>();
    return new Set(findShortcutConflicts(draft).flatMap((conflict) => conflict.fields));
  }, [draft]);

  const update = (patch: (base: Settings) => Settings) => {
    const base = draft ?? (settings ? structuredClone(settings) : null);
    if (base) setDraft(patch(base));
  };

  const updateCloudTuning = (field: keyof CloudTuning, rawValue: string) => {
    const max = field === 'chordSpreadMs' ? 100 : 200;
    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 0 || value > max) return;
    update((base) => base.target.kind === 'customWindow'
      ? {
          ...base,
          target: {
            ...base.target,
            custom: base.target.custom
              ? { ...base.target.custom, cloudTuning: { ...base.target.custom.cloudTuning, [field]: value } }
              : null,
          },
        }
      : {
          ...base,
          cloudTuning: {
            ...base.cloudTuning,
            ...(base.target.kind === 'geForceNow' || base.target.kind === 'genshinCloudDesktop' || base.target.kind === 'browserCloud' || base.target.kind === 'braveAnyTab'
              ? { [base.target.kind]: { ...(base.cloudTuning[base.target.kind] ?? DEFAULT_CLOUD_TUNING), [field]: value } }
              : {}),
          },
        });
  };

  const save = async () => {
    if (await saveDraft()) toast.success('Settings saved');
  };

  const revert = () => {
    resetDraft();
    toast.info('Unsaved changes reverted');
  };

  const copyLogsDir = () => {
    if (!env) return;
    navigator.clipboard
      ?.writeText(env.logsDir)
      .then(() => toast.success('Log folder copied'))
      .catch(() => toast.error('Copy failed'));
  };

  if (!settings || !current) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SettingsIcon />
          </EmptyMedia>
          <EmptyTitle>Settings</EmptyTitle>
          <EmptyDescription>Settings have not loaded yet.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const renderHotkeyField = (field: ShortcutField) => {
    const info = SHORTCUT_FIELDS.find((candidate) => candidate.field === field);
    if (!info) return null;
    return (
      <Field key={field} orientation="horizontal">
        <FieldLabel className="w-40 shrink-0">{info.label}</FieldLabel>
        <FieldContent>
          <HotkeyInput
            info={info}
            value={getShortcut(current, field)}
            defaultValue={DEFAULT_VALUE[field]}
            conflict={conflicts.has(field)}
            disabled={playerActive}
            onChange={(value) => update((base) => setShortcutValue(base, field, value))}
          />
        </FieldContent>
      </Field>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-16 items-center border-b px-5 py-3">
        <div><h1 className="text-base font-semibold">Settings</h1><p className="mt-1 text-xs text-muted-foreground">Playback, targets, instruments, and application behavior</p></div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-5">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 py-4">
      <Card>
        <CardHeader><CardTitle>Appearance</CardTitle><CardDescription>Theme changes are saved on this device.</CardDescription></CardHeader>
        <CardContent>
          <Field orientation="horizontal">
            <FieldLabel className="w-40 shrink-0" htmlFor="appearance-theme">Theme</FieldLabel>
            <Select value={themeMode} onValueChange={(value) => setThemeMode(value as 'system' | 'light' | 'dark')}>
              <SelectTrigger id="appearance-theme" aria-label="Appearance theme" className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="system">System</SelectItem><SelectItem value="light">Light</SelectItem><SelectItem value="dark">Dark</SelectItem></SelectContent>
            </Select>
          </Field>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Shortcuts (global)</CardTitle>
          <CardDescription>Global hotkeys are captured by the system, so the game itself does not receive these keys. They are re-registered when you save, and a failure is reported.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            {renderHotkeyField('hotkeys.toggle')}
            {renderHotkeyField('hotkeys.stop')}
            {playerActive && <p className="text-sm text-destructive">Shortcuts cannot be changed while playing</p>}
          </FieldGroup>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Shortcuts (in window)</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            {renderHotkeyField('shortcuts.openFile')}
            {renderHotkeyField('shortcuts.previewToggle')}
            {renderHotkeyField('shortcuts.previewStop')}
            <FieldDescription>Ctrl / Cmd+B collapses the sidebar. Avoid using that combination for an in-window shortcut.</FieldDescription>
            {playerActive && <p className="text-sm text-destructive">Shortcuts cannot be changed while playing</p>}
          </FieldGroup>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Playback</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Countdown</FieldLabel>
              <Slider
                min={0}
                max={10}
                step={1}
                value={[current.countdownSec]}
                onValueChange={([countdownSec]) => update((base) => ({ ...base, countdownSec }))}
                className="max-w-sm flex-1"
              />
              <span className="w-12 text-right text-sm text-muted-foreground">{current.countdownSec}s</span>
            </Field>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Playback startup settle</FieldLabel>
              <Slider
                min={0}
                max={500}
                step={10}
                value={[current.startupSettleMs]}
                onValueChange={([startupSettleMs]) => update((base) => ({ ...base, startupSettleMs }))}
                className="max-w-sm flex-1"
                aria-label="Playback startup settle"
              />
              <span className="w-12 text-right text-sm text-muted-foreground">{current.startupSettleMs} ms</span>
            </Field>
            <FieldDescription>
              When a fresh playback starts, wait this long after the game window is confirmed ready and before the music begins. This wait is not counted as music time and no keys are sent during it. It is a mitigation for an unstable first note seen on some Windows and browser setups, not a proven latency fix. Set it to 0 to turn it off. Pausing and resuming does not add the wait again.
            </FieldDescription>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Default humanize</FieldLabel>
              <Slider
                min={0}
                max={30}
                step={1}
                value={[current.defaultHumanizeMs]}
                onValueChange={([defaultHumanizeMs]) => update((base) => ({ ...base, defaultHumanizeMs }))}
                className="max-w-sm flex-1"
              />
              <span className="w-12 text-right text-sm text-muted-foreground">{current.defaultHumanizeMs} ms</span>
            </Field>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0" htmlFor="set-sound">
                Simulated sound
              </FieldLabel>
              <Switch
                id="set-sound"
                checked={current.simulateSound}
                onCheckedChange={(simulateSound) => update((base) => ({ ...base, simulateSound }))}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0" htmlFor="set-chord">
                Chord key matching
              </FieldLabel>
              <Switch
                id="set-chord"
                checked={current.useChordKeys}
                onCheckedChange={(useChordKeys) => update((base) => ({ ...base, useChordKeys }))}
              />
            </Field>
            <FieldDescription>
              Default humanize is used as the starting value when a new score is imported. When simulated sound is on, “Play” no longer sends key presses to the game. It plays with this window’s synthesized sound instead, and the global hotkeys control that sound. Chord key matching applies to instruments with a chord row, such as the Yuco Lyre and Lingering Echo: when off, simultaneous notes are no longer collapsed into one chord key and every note is pressed separately.
            </FieldDescription>
          </FieldGroup>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Playback target</CardTitle>
          <CardAction>
            <Button variant="ghost" size="sm" onClick={() => update((base) => ({ ...base, target: structuredClone(DEFAULT_SETTINGS.target) }))}>
              Restore defaults
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <TargetPicker
            value={current.target}
            saved={settings.target}
            disabled={playerActive}
            onChange={(target) => update((base) => ({ ...base, target }))}
          />
          {current.target.kind !== 'nativeGenshin' && current.target.kind !== 'autoDetect' && (
            <div className="mt-4 border-t pt-4" data-testid="cloud-playback-settings">
              <h3 className="mb-3 text-sm font-semibold">Cloud Playback</h3>
              <Field orientation="horizontal">
                <FieldLabel className="w-40 shrink-0" htmlFor="cloud-latency-offset">Cloud latency offset</FieldLabel>
                <input
                  id="cloud-latency-offset"
                  type="number"
                  min={-200}
                  max={500}
                  step={1}
                  value={current.target.kind === 'customWindow'
                    ? current.target.custom?.cloudLatencyOffsetMs ?? 0
                    : current.cloudLatencyOffsets[current.target.kind as keyof typeof current.cloudLatencyOffsets] ?? 0}
                  disabled={playerActive}
                  className="h-9 w-28 rounded-md border bg-background px-3 text-sm"
                  onChange={(event) => {
                    const offset = Number(event.target.value);
                    if (!Number.isInteger(offset) || offset < -200 || offset > 500) return;
                    update((base) => base.target.kind === 'customWindow'
                      ? { ...base, target: { ...base.target, custom: base.target.custom ? { ...base.target.custom, cloudLatencyOffsetMs: offset } : null } }
                      : { ...base, cloudLatencyOffsets: { ...base.cloudLatencyOffsets, [base.target.kind]: offset } });
                  }}
                />
                <span className="text-sm text-muted-foreground">ms</span>
              </Field>
              <Field orientation="horizontal">
                <FieldLabel className="w-40 shrink-0" htmlFor="cloud-minimum-duration">Minimum key duration</FieldLabel>
                <input
                  id="cloud-minimum-duration"
                  type="number"
                  min={0}
                  max={200}
                  step={1}
                  value={current.target.kind === 'customWindow'
                    ? current.target.custom?.cloudTuning?.minimumKeyDurationMs ?? 0
                    : current.cloudTuning[current.target.kind as keyof typeof current.cloudTuning]?.minimumKeyDurationMs ?? 0}
                  disabled={playerActive}
                  className="h-9 w-28 rounded-md border bg-background px-3 text-sm"
                  onChange={(event) => updateCloudTuning('minimumKeyDurationMs', event.target.value)}
                />
                <span className="text-sm text-muted-foreground">ms</span>
              </Field>
              <Field orientation="horizontal">
                <FieldLabel className="w-40 shrink-0" htmlFor="cloud-chord-spread">Chord spread</FieldLabel>
                <input
                  id="cloud-chord-spread"
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={current.target.kind === 'customWindow'
                    ? current.target.custom?.cloudTuning?.chordSpreadMs ?? 0
                    : current.cloudTuning[current.target.kind as keyof typeof current.cloudTuning]?.chordSpreadMs ?? 0}
                  disabled={playerActive}
                  className="h-9 w-28 rounded-md border bg-background px-3 text-sm"
                  onChange={(event) => updateCloudTuning('chordSpreadMs', event.target.value)}
                />
                <span className="text-sm text-muted-foreground">ms</span>
              </Field>
              <Field orientation="horizontal">
                <FieldLabel className="w-40 shrink-0" htmlFor="cloud-rapid-repeat">Rapid-repeat gap</FieldLabel>
                <input
                  id="cloud-rapid-repeat"
                  type="number"
                  min={0}
                  max={200}
                  step={1}
                  value={current.target.kind === 'customWindow'
                    ? current.target.custom?.cloudTuning?.rapidRepeatGapMs ?? 0
                    : current.cloudTuning[current.target.kind as keyof typeof current.cloudTuning]?.rapidRepeatGapMs ?? 0}
                  disabled={playerActive}
                  className="h-9 w-28 rounded-md border bg-background px-3 text-sm"
                  onChange={(event) => updateCloudTuning('rapidRepeatGapMs', event.target.value)}
                />
                <span className="text-sm text-muted-foreground">ms</span>
              </Field>
              <div className="mt-4 border-t pt-4">
                <h4 className="text-sm font-medium">Manual timing calibration</h4>
                <p className="mt-1 text-sm text-muted-foreground">Tap the button when each local cue appears in the selected cloud target. This suggests an offset from your observations; it does not measure network latency.</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {!calibrationActive ? (
                    <Button type="button" variant="outline" onClick={() => {
                      setCalibrationSamples([]);
                      setCalibrationActive(true);
                      setCalibrationCueAt(performance.now() + 1000);
                      setCalibrationCueReady(false);
                      window.setTimeout(() => setCalibrationCueReady(true), 1000);
                    }}>Start calibration</Button>
                  ) : (
                    <>
                      <span role="status" className="text-sm">{calibrationCueReady ? 'Cue ready: observe the target, then record it' : 'Calibration cue pending'}</span>
                      <Button type="button" onClick={() => {
                        if (calibrationCueAt === null) return;
                        setCalibrationSamples((samples) => [...samples, performance.now() - calibrationCueAt]);
                        const nextCueAt = performance.now() + 1000;
                        setCalibrationCueAt(nextCueAt);
                        setCalibrationCueReady(false);
                        window.setTimeout(() => setCalibrationCueReady(true), 1000);
                      }}>Record cue observed</Button>
                      <span className="text-sm text-muted-foreground">{calibrationSamples.length} samples</span>
                      {calibration.suggestionMs !== null && <span className="text-sm">Suggested cloud timing offset: {calibration.suggestionMs} ms ({calibration.acceptedSamples} valid samples)</span>}
                      <Button type="button" variant="outline" onClick={() => { setCalibrationSamples([]); setCalibrationCueAt(performance.now() + 1000); setCalibrationCueReady(false); window.setTimeout(() => setCalibrationCueReady(true), 1000); }}>Retry</Button>
                      <Button type="button" variant="outline" onClick={() => { setCalibrationActive(false); setCalibrationCueAt(null); setCalibrationCueReady(false); setCalibrationSamples([]); }}>Cancel</Button>
                      <Button type="button" disabled={calibration.suggestionMs === null} onClick={() => {
                        const offset = calibration.suggestionMs;
                        if (offset === null) return;
                        update((base) => base.target.kind === 'customWindow'
                          ? { ...base, target: { ...base.target, custom: base.target.custom ? { ...base.target.custom, cloudLatencyOffsetMs: offset } : null } }
                          : { ...base, cloudLatencyOffsets: { ...base.cloudLatencyOffsets, [base.target.kind]: offset } });
                        setCalibrationActive(false);
                        setCalibrationCueAt(null);
                        setCalibrationCueReady(false);
                        setCalibrationSamples([]);
                      }}>Apply</Button>
                    </>
                  )}
                </div>
              </div>
              <FieldDescription>
                Timing values are disabled at 0 and apply only while building output for this target profile. Minimum duration and rapid-repeat gap are bounded at 200 ms; chord spread is bounded at 100 ms. Source MIDI is unchanged.
              </FieldDescription>
              <FieldDescription className="mt-3">
                {platform === 'macos'
                  ? 'On macOS the target is matched by foreground app name or window title. The window class is not used.'
                  : 'Keys are sent only while the target window is in the foreground; losing the foreground pauses playback and releases all keys. If auto-detect matches several targets, it does not guess and you must pick one manually.'}
              </FieldDescription>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Logs</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0" htmlFor="set-log">
                Write execution log
              </FieldLabel>
              <Switch
                id="set-log"
                checked={current.writeExecutionLog}
                onCheckedChange={(writeExecutionLog) => update((base) => ({ ...base, writeExecutionLog }))}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Log folder</FieldLabel>
              {/* 长路径截断显示，悬停看全路径，避免无空格的 Windows 路径撑出卡片 */}
              <span className="min-w-0 flex-1 truncate font-mono text-sm text-muted-foreground" title={env?.logsDir ?? '—'}>
                {env?.logsDir ?? '—'}
              </span>
              <Button variant="outline" size="sm" onClick={copyLogsDir}>
                <Copy /> Copy path
              </Button>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>About</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Platform</FieldLabel>
              <span className="text-sm">{PLATFORM_LABEL[platform]}</span>
            </Field>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Backend</FieldLabel>
              <span className="text-sm">
                {env ? `${env.backend}${env.backend === 'mock' ? ' (demo environment, cannot send keys to the game)' : ''}` : '—'}
              </span>
            </Field>
            {env?.platform === 'windows' && (
              <Field orientation="horizontal">
                <FieldLabel className="w-40 shrink-0">Administrator</FieldLabel>
                <span className="text-sm">{env.elevated ? 'Yes' : 'No'}</span>
              </Field>
            )}
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Version</FieldLabel>
              <span className="text-sm">{env?.appVersion ?? '—'}</span>
            </Field>
            <Field orientation="horizontal">
              <FieldLabel className="w-40 shrink-0">Data folder</FieldLabel>
              <span className="min-w-0 flex-1 truncate font-mono text-sm text-muted-foreground" title={env?.dataDir ?? '—'}>
                {env?.dataDir ?? '—'}
              </span>
            </Field>
            <div>
              <Button variant="outline" size="sm" onClick={reviewRisk}>
                <ShieldAlert /> View risk notice
              </Button>
            </div>
          </FieldGroup>
        </CardContent>
      </Card>
      </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 border-t bg-background px-5 py-3">
        <span className="text-sm text-muted-foreground">{isDirty ? 'Unsaved settings' : 'No unsaved changes'}</span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" disabled={!isDirty} onClick={revert}>Revert changes</Button>
          <Button disabled={!isDirty || conflicts.size > 0 || saving} onClick={() => void save()}>Save settings</Button>
        </div>
      </div>
    </div>
  );
}
