import { Info, ShieldAlert, SquareArrowOutUpRight, TriangleAlert, Unplug, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { openAccessibilitySettings, restartAsAdmin } from '@/ipc/commands';
import { notifyError } from '@/lib/notify';
import { useEnvStore } from '@/stores/envStore';

/** 顶部横幅：无法连接后端、Windows 未提权、macOS 未授权辅助功能、模拟模式、启动警告，按需出现、纵向堆叠 */
export function EnvBanners() {
  const env = useEnvStore((state) => state.env);
  const error = useEnvStore((state) => state.error);
  const warningsDismissed = useEnvStore((state) => state.warningsDismissed);
  const dismissWarnings = useEnvStore((state) => state.dismissWarnings);
  const reloadEnv = useEnvStore((state) => state.load);
  const [restarting, setRestarting] = useState(false);
  const [opening, setOpening] = useState(false);

  const showNotElevated = env?.platform === 'windows' && env.elevated === false;
  // 只对真实 macOS 后端提示；mock 后端不做 CGEvent 发键，避免同时挂两条横幅
  const showNotTrusted = env?.platform === 'macos' && env.backend === 'macos' && env.trusted === false;
  const showMock = env?.backend === 'mock';
  const warnings = env && !warningsDismissed ? env.startupWarnings : [];
  if (!error && !showNotElevated && !showNotTrusted && !showMock && warnings.length === 0) return null;

  const restart = async () => {
    setRestarting(true);
    try {
      await restartAsAdmin();
    } catch (restartError) {
      notifyError(restartError, 'Failed to restart as administrator');
    } finally {
      setRestarting(false);
    }
  };

  const openSettings = async () => {
    setOpening(true);
    try {
      await openAccessibilitySettings();
      toast.info('Opened the Accessibility panel in System Settings. Enable this app, then click “Recheck”');
    } catch (openError) {
      notifyError(openError, 'Unable to open System Settings');
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 border-b p-3">
      {error && (
        <Alert variant="destructive">
          <Unplug />
          <AlertTitle>Unable to connect to the backend</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      )}
      {showNotElevated && (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>Not running as administrator. The game will not receive key presses.</AlertTitle>
          <AlertDescription>
            <Button size="sm" variant="outline" disabled={restarting} onClick={() => void restart()}>
              Restart as administrator
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {showNotTrusted && (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>Accessibility permission not granted. The game will not receive key presses.</AlertTitle>
          <AlertDescription>
            Enable this app under System Settings → Privacy & Security → Accessibility. You can also turn on “Simulated sound” in Settings to play audio in this window only, without sending keys.
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={opening} onClick={() => void openSettings()}>
                <SquareArrowOutUpRight className="size-4" />
                Open System Settings
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void reloadEnv()}>
                Recheck
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {showMock && (
        <Alert>
          <Info />
          <AlertTitle>This platform cannot send key presses to the game. “Play” will only simulate and write a log.</AlertTitle>
        </Alert>
      )}
      {warnings.length > 0 && (
        <Alert>
          <TriangleAlert />
          <AlertTitle className="flex items-center justify-between gap-2">
            Problems found at startup
            <Button size="icon" variant="ghost" className="size-6" aria-label="Dismiss startup warnings" onClick={dismissWarnings}>
              <X />
            </Button>
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {warnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
