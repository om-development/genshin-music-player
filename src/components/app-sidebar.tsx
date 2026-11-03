import { Activity, AudioWaveform, BookOpen, CloudDownload, Home, Library, type LucideIcon, Monitor, Moon, Music, PanelLeft, Piano, Settings, Sun, WandSparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { STATUS_DOT_CLASS, isPlayerActive, playerStateLabel, playerStateTone } from '@/lib/playerStatus';
import type { ThemeMode } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { useEnvStore } from '@/stores/envStore';
import { type PageId, useNavigationStore } from '@/stores/navigationStore';
import { useThemeStore } from '@/stores/themeStore';
import { useTransportStore } from '@/stores/transportStore';

const NAV_ITEMS: { page: PageId; label: string; icon: LucideIcon }[] = [
  { page: 'home', label: 'Home', icon: Home },
  { page: 'library', label: 'Library', icon: Library },
  { page: 'play', label: 'Player', icon: Music },
  { page: 'audio-midi', label: 'Audio to MIDI', icon: AudioWaveform },
  { page: 'composer', label: 'Composer', icon: WandSparkles },
  { page: 'repositories', label: 'Cloud Library', icon: CloudDownload },
  { page: 'diagnostics', label: 'Diagnostics', icon: Activity },
  { page: 'settings', label: 'Settings', icon: Settings },
  { page: 'instruments', label: 'Instruments', icon: Piano },
  { page: 'help', label: 'Help', icon: BookOpen },
];

function StatusDot({ className }: { className: string }) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full', className)} />;
}

function PlayStatusDot() {
  const playerState = useTransportStore((state) => state.playerState);
  return (
    <span
      role="img"
      aria-label={`Playback status: ${playerStateLabel(playerState)}`}
      className={cn(
        'pointer-events-none absolute top-1.5 left-5 size-2 rounded-full ring-2 ring-sidebar',
        STATUS_DOT_CLASS[playerStateTone(playerState)],
        playerState.kind === 'waitingFocus' && 'animate-pulse',
      )}
    />
  );
}

function BackendStatus() {
  const env = useEnvStore((state) => state.env);
  const status = useEnvStore((state) => state.status);

  if (!env) {
    const failed = status === 'error';
    return (
      <div className="flex items-center gap-2">
        <StatusDot className={failed ? STATUS_DOT_CLASS.red : STATUS_DOT_CLASS.gray} />
        <span>{failed ? 'Backend not connected' : 'Connecting to backend…'}</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <StatusDot className={env.backend === 'mock' ? STATUS_DOT_CLASS.gray : STATUS_DOT_CLASS.green} />
      <span>{env.backend === 'windows' ? 'Windows' : env.backend === 'macos' ? 'macOS' : 'Mock mode'}</span>
      {env.platform === 'windows' && (
        <span className={cn('truncate', !env.elevated && 'font-medium text-destructive')}>
          Admin {env.elevated ? '✓' : '✗'}
        </span>
      )}
    </div>
  );
}

const THEME_MODE_META: Record<ThemeMode, { label: string; icon: LucideIcon }> = {
  system: { label: 'System', icon: Monitor },
  light: { label: 'Light', icon: Sun },
  dark: { label: 'Dark', icon: Moon },
};

/** 主题切换按钮：点击循环切换跟随系统 / 浅色 / 深色；收起为图标模式时靠 tooltip 显示说明 */
function ThemeToggleButton() {
  const mode = useThemeStore((state) => state.mode);
  const setMode = useThemeStore((state) => state.setMode);
  const { label, icon: Icon } = THEME_MODE_META[mode];

  return (
    <SidebarMenuItem className="flex items-center gap-2 px-2">
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <Select value={mode} onValueChange={(value) => setMode(value as ThemeMode)}>
        <SelectTrigger className="h-8 min-w-0 flex-1 border-0 bg-transparent px-2 text-xs shadow-none focus-visible:ring-1" aria-label="Appearance theme">
          <SelectValue placeholder={label} />
        </SelectTrigger>
        <SelectContent align="end">
          <SelectItem value="system">System</SelectItem>
          <SelectItem value="light">Light</SelectItem>
          <SelectItem value="dark">Dark</SelectItem>
        </SelectContent>
      </Select>
    </SidebarMenuItem>
  );
}

/** 左侧边栏：三个页面入口；底部显示后端与管理员状态，以及主题切换按钮 */
export function AppSidebar() {
  const page = useNavigationStore((state) => state.page);
  const navigate = useNavigationStore((state) => state.navigate);
  const playerActive = useTransportStore((state) => isPlayerActive(state.playerState));
  const { toggleSidebar } = useSidebar();

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" className="size-8" aria-label="Expand or collapse sidebar" onClick={toggleSidebar}>
            <PanelLeft />
          </Button>
          <span className="truncate text-sm font-semibold group-data-[collapsible=icon]:hidden">Genshin Music Player</span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV_ITEMS.map((item) => (
                <SidebarMenuItem key={item.page}>
                  <SidebarMenuButton
                    isActive={page === item.page}
                    tooltip={item.label}
                    onClick={() => void navigate(item.page)}
                  >
                    <item.icon />
                    <span>{item.label}</span>
                  </SidebarMenuButton>
                  {item.page === 'play' && playerActive && page !== 'play' && <PlayStatusDot />}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="gap-2 p-0">
        <div className="p-4 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
          <BackendStatus />
        </div>
        <SidebarMenu className="p-2">
          <ThemeToggleButton />
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
