import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { buildCustomTarget, getTargetStatus, listWindows, toAppError } from '@/ipc/commands';
import { TARGET_KINDS, type TargetKind, type TargetSelection, type TargetStatus, type TitleBinding, type WindowInfo } from '@/ipc/types';
import { notifyError } from '@/lib/notify';
import {
  describeDetection,
  describeForeground,
  ruleSummary,
  SUPPORT_STATUS_LABEL,
  targetKindLabel,
} from '@/lib/target';

interface TargetPickerProps {
  /** 设置草稿里的目标选择 */
  value: TargetSelection;
  /** 已保存的目标选择：状态面板反映的是后端当前生效的选择 */
  saved: TargetSelection;
  /** 演奏进行中后端会拒绝修改目标 */
  disabled: boolean;
  onChange: (value: TargetSelection) => void;
}

type BindingMode = TitleBinding['kind'];

const BINDING_LABEL: Record<BindingMode, string> = {
  exact: 'Exact title',
  contains: 'Title contains text',
  ignore: 'Any title (process name / class only)',
};

function windowLabel(window: WindowInfo): string {
  const process = window.processName ?? window.className ?? 'unknown';
  return `${process} · ${window.title}`;
}

/** 后端返回的结构不完整时（例如测试里未模拟该命令）按没有状态处理 */
function isTargetStatus(value: unknown): value is TargetStatus {
  return typeof value === 'object' && value !== null && 'selection' in value && 'foreground' in value && 'detection' in value;
}

/** 演奏目标选择：目标种类、支持状态、检测与前台状态、自定义窗口 */
export function TargetPicker({ value, saved, disabled, onChange }: TargetPickerProps) {
  const [status, setStatus] = useState<TargetStatus | null>(null);
  const [windows, setWindows] = useState<WindowInfo[]>([]);
  const [windowIndex, setWindowIndex] = useState<string>('');
  const [bindingMode, setBindingMode] = useState<BindingMode>('contains');
  const [containsText, setContainsText] = useState('');
  const [name, setName] = useState('');

  const refreshStatus = useCallback(async () => {
    try {
      const next = await getTargetStatus();
      setStatus(isTargetStatus(next) ? next : null);
    } catch (error) {
      // 浏览器中打开时没有后端，状态面板留空即可
      if (toAppError(error).code !== 'IPC_UNAVAILABLE') notifyError(error, 'Failed to read target status');
    }
  }, []);

  // 挂载时和已保存的选择变化后（保存设置成功）重新读取；setState 只在异步回调里调用
  useEffect(() => {
    let cancelled = false;
    getTargetStatus()
      .then((next) => {
        if (!cancelled) setStatus(isTargetStatus(next) ? next : null);
      })
      .catch((error: unknown) => {
        // 浏览器中打开时没有后端，状态面板留空即可
        if (!cancelled && toAppError(error).code !== 'IPC_UNAVAILABLE') notifyError(error, 'Failed to read target status');
      });
    return () => {
      cancelled = true;
    };
  }, [saved]);

  const refreshWindows = async () => {
    try {
      const list = await listWindows();
      setWindows(Array.isArray(list) ? list : []);
      setWindowIndex('');
    } catch (error) {
      notifyError(error, 'Failed to read the window list');
    }
  };

  const selectedWindow = windowIndex === '' ? null : (windows[Number(windowIndex)] ?? null);

  const pickWindow = (index: string) => {
    setWindowIndex(index);
    const window = windows[Number(index)];
    if (window && !name.trim()) setName(window.processName ?? window.title);
  };

  const binding = (): TitleBinding => (bindingMode === 'contains' ? { kind: 'contains', text: containsText } : { kind: bindingMode });

  const applyWindow = async () => {
    if (!selectedWindow) return;
    try {
      const selection = await buildCustomTarget(name, selectedWindow, binding(), value.custom?.cloudLatencyOffsetMs ?? 0);
      onChange({ ...selection, custom: selection.custom ? { ...selection.custom, cloudLatencyOffsetMs: value.custom?.cloudLatencyOffsetMs ?? 0 } : null });
      toast.success('Custom window rule created. It takes effect after you save settings');
    } catch (error) {
      notifyError(error, 'Failed to create the custom window rule');
    }
  };

  const changeKind = (kind: TargetKind) => {
    onChange(kind === 'customWindow' ? { kind, custom: value.custom } : { kind, custom: null });
  };

  const draftDiffers = JSON.stringify(value) !== JSON.stringify(saved);

  return (
    <FieldGroup>
      <Field orientation="horizontal">
        <FieldLabel className="w-40 shrink-0" htmlFor="set-target-kind">
          Playback target
        </FieldLabel>
        <FieldContent>
          <Select value={value.kind} disabled={disabled} onValueChange={(kind) => changeKind(kind as TargetKind)}>
            <SelectTrigger id="set-target-kind" className="w-80">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TARGET_KINDS.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {targetKindLabel(kind)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {disabled && <p className="text-sm text-destructive">The playback target cannot be changed while playing</p>}
        </FieldContent>
      </Field>

      {value.kind === 'customWindow' && (
        <div className="flex flex-col gap-3 rounded-md border p-3">
          <p className="text-sm font-medium">Custom window</p>
          {value.custom ? (
            <div className="flex flex-col gap-1 text-sm" data-testid="custom-summary">
              <span>Name: {value.custom.name}</span>
              {ruleSummary(value.custom.rule).map((row) => (
                <span key={row} className="font-mono text-xs text-muted-foreground">
                  {row}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No window selected yet. Make the target window visible, then click “Refresh window list”.</p>
          )}
          <Field orientation="horizontal">
            <FieldLabel className="w-32 shrink-0">Select window</FieldLabel>
            <Select value={windowIndex} onValueChange={pickWindow} disabled={windows.length === 0}>
              <SelectTrigger aria-label="Select window" className="w-72">
                <SelectValue placeholder={windows.length === 0 ? 'Refresh the window list first' : 'Select a window'} />
              </SelectTrigger>
              <SelectContent>
                {windows.map((window, index) => (
                  // 列表项没有稳定 id（不保存窗口句柄），用位置作为本次列表内的键
                  <SelectItem key={`${index}-${windowLabel(window)}`} value={String(index)}>
                    {windowLabel(window)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" size="sm" onClick={() => void refreshWindows()}>
              <RefreshCw /> Refresh window list
            </Button>
          </Field>
          <Field orientation="horizontal">
            <FieldLabel className="w-32 shrink-0">Title condition</FieldLabel>
            <Select value={bindingMode} onValueChange={(mode) => setBindingMode(mode as BindingMode)}>
              <SelectTrigger aria-label="Title condition" className="w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(BINDING_LABEL) as BindingMode[]).map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {BINDING_LABEL[mode]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {bindingMode === 'contains' && (
            <Field orientation="horizontal">
              <FieldLabel className="w-32 shrink-0" htmlFor="set-target-contains">
                Title contains
              </FieldLabel>
              <Input
                id="set-target-contains"
                value={containsText}
                className="w-72"
                placeholder="e.g. Genshin Impact"
                onChange={(event) => setContainsText(event.target.value)}
              />
            </Field>
          )}
          <Field orientation="horizontal">
            <FieldLabel className="w-32 shrink-0" htmlFor="set-target-name">
              Name
            </FieldLabel>
            <Input id="set-target-name" value={name} className="w-72" onChange={(event) => setName(event.target.value)} />
            <Button type="button" size="sm" disabled={!selectedWindow} onClick={() => void applyWindow()}>
              Create rule
            </Button>
          </Field>
          <FieldDescription>
            The rule is derived from the selected window’s process name, class and title. No window handle is stored. Browser tab titles change, so choose “Title contains text”.
          </FieldDescription>
        </div>
      )}

      <div className="flex flex-col gap-2 rounded-md bg-muted/50 p-3 text-sm" data-testid="target-status">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Active: {targetKindLabel(saved.kind)}</span>
          {status && (
            <Badge variant="outline" data-testid="support-status">
              {SUPPORT_STATUS_LABEL[status.support]}
            </Badge>
          )}
          <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => void refreshStatus()}>
            <RefreshCw /> Refresh status
          </Button>
        </div>
        {draftDiffers && <p className="text-amber-600 dark:text-amber-500">The target selection has unsaved changes and takes effect after you save.</p>}
        {status ? (
          <>
            <p data-testid="foreground-status">{describeForeground(status.foreground)}</p>
            <p data-testid="detection-status" className="text-muted-foreground">
              {describeDetection(status.detection)}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">Target status is unavailable.</p>
        )}
        <p className="text-xs text-muted-foreground">
          “Not Tested” means it has not been verified on real hardware and does not mean it works. The Settings page itself is in the foreground, so the foreground check here usually says “not the target”. During playback the actual foreground window is what counts.
        </p>
      </div>
    </FieldGroup>
  );
}
