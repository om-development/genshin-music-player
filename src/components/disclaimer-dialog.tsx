import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useDisclaimerStore } from '@/stores/disclaimerStore';

const DISCLAIMER_ITEMS = [
  'This is an unofficial tool and is not affiliated with miHoYo in any way;',
  'The game’s user agreement prohibits third-party scripts. Using this software may get your account restricted, and you accept that risk;',
  'This software only simulates keyboard input. It does not read or write game memory or modify game files;',
  'Only play original pieces or pieces you have the right to use.',
];

/** 首次启动的风险提示：未确认前不能关闭（点击外部、按 Esc 都无效），勾选"我已了解上述风险"后才能开始使用 */
export function DisclaimerDialog() {
  const open = useDisclaimerStore((state) => state.open);
  const accepted = useDisclaimerStore((state) => state.accepted);
  const accept = useDisclaimerStore((state) => state.accept);
  const close = useDisclaimerStore((state) => state.close);
  const [checked, setChecked] = useState(false);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Read before use</AlertDialogTitle>
          <AlertDialogDescription>Before using this software for the first time, please confirm the following.</AlertDialogDescription>
        </AlertDialogHeader>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          {DISCLAIMER_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
        {accepted ? (
          <AlertDialogFooter>
            <AlertDialogAction onClick={close}>Close</AlertDialogAction>
          </AlertDialogFooter>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <Checkbox
                id="disclaimer-accepted"
                checked={checked}
                onCheckedChange={(value) => setChecked(value === true)}
              />
              <Label htmlFor="disclaimer-accepted">I understand the risks above</Label>
            </div>
            <AlertDialogFooter>
              <AlertDialogAction disabled={!checked} onClick={accept}>
                Get started
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
