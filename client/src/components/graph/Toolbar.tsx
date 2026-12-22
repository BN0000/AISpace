import { useEffect, useState } from 'react';
import { clockLabel } from '../../lib/graph/nodeLook';
import { Plus, AlarmClock, ListTodo, Rocket, Activity, Menu, FileText, Settings, Shapes, type LucideIcon } from 'lucide-react';
import { fetchReleases, fetchScheduledUnread, fetchTodos } from '../../lib/api/api';
import { attentionCount } from '../../lib/projects/releases';
import { needsYouCount, openTodoCount, todoBadgeLevel } from '../../lib/projects/todos';
import { useStore } from '../../lib/state/store';
import { useSystemAlive } from '../../hooks/useSystemAlive';
import type { SystemAliveLevel } from '../../lib/api/systemAlive';
import CreateSessionDialog from '../dialogs/CreateSessionDialog';
import IconButton from '../common/IconButton';
import logoUrl from '../../assets/ai-space-logo.svg';
import NotificationCenter from '../panels/NotificationCenter';
import { PromptTemplatesDialog } from '../dialogs/PromptTemplates';
import ToolbarMenu, { type ToolbarMenuGroup, type ToolbarMenuItem } from './ToolbarMenu';

const ALIVE_ICON: Record<SystemAliveLevel, string> = {
  alive: 'text-green-400 drop-shadow-[0_0_5px_rgba(74,222,128,0.95)]',
  degraded: 'text-amber-400',
  critical: 'text-red-400 drop-shadow-[0_0_5px_rgba(248,113,113,0.95)]',
  down: 'text-red-400',
  checking: 'text-gray-400',
};

const ALIVE_DOT: Record<SystemAliveLevel, string> = {
  alive: 'bg-green-400 shadow-[0_0_6px_2px_rgba(74,222,128,0.8)]',
  degraded: 'bg-amber-400',
  critical: 'bg-red-500 shadow-[0_0_6px_2px_rgba(239,68,68,0.8)]',
  down: 'bg-red-500',
  checking: 'bg-gray-500',
};

export default function Toolbar() {
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const {
    sessions, activeTabId,
    scheduledSpaceOpen, openScheduledSpace, scheduledUnread, setScheduledUnread, scheduledVersion,
    activeRightPanel, openTodos, todos, todosVersion, setTodos,
    releasesSpaceOpen, openReleasesSpace, releasesAttention, setReleasesAttention, releasesVersion,
    systemDashboardOpen, setSystemDashboardOpen,
    settingsOpen, openSettings, closeSettings,
    patternLibrary, setPatternLibrary,
  } = useStore();
  const systemAlive = useSystemAlive();
  const todosNeedingYou = needsYouCount(todos);
  const todosOpenCount = openTodoCount(todos);
  const todosOpen = activeRightPanel === 'todos';

  useEffect(() => {
    const controller = new AbortController();
    void fetchTodos(controller.signal)
      .then((list) => { if (!controller.signal.aborted) setTodos(list); })
      .catch(() => {});
    return () => controller.abort();
  }, [todosVersion, setTodos]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchScheduledUnread(controller.signal)
      .then((count) => { if (!controller.signal.aborted) setScheduledUnread(count ?? 0); })
      .catch(() => {});
    return () => controller.abort();
  }, [scheduledVersion, setScheduledUnread]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchReleases(controller.signal)
      .then((overview) => { if (!controller.signal.aborted) setReleasesAttention(attentionCount(overview.releases)); })
      .catch(() => {});
    return () => controller.abort();
  }, [releasesVersion, setReleasesAttention]);

  const tabSessions = sessions.filter((s) => s.tab_id === activeTabId && s.kind !== 'document');
  const running = tabSessions.filter((s) => s.status === 'running').length;
  const waiting = tabSessions.filter((s) => s.status === 'waiting').length;
  const idle = tabSessions.filter((s) => s.status === 'idle').length;

  const spaces: SpaceAction[] = [
    {
      key: 'scheduled', label: 'Scheduled', icon: AlarmClock,
      tooltip: 'Agents that run on a schedule and notify you',
      ariaLabel: scheduledUnread > 0 ? `Scheduled agents, ${scheduledUnread} unread` : 'Scheduled agents',
      active: scheduledSpaceOpen, badge: scheduledUnread, badgeClass: 'bg-canvas-accent text-white',
      onClick: () => openScheduledSpace(),
    },
    {
      key: 'releases', label: 'Releases', icon: Rocket,
      tooltip: 'Feature switch releases: one table with every ring and its agent',
      ariaLabel: releasesAttention > 0 ? `Releases, ${releasesAttention} need you` : 'Releases',
      active: releasesSpaceOpen, badge: releasesAttention, badgeClass: 'bg-orange-500 text-black',
      onClick: () => openReleasesSpace(),
    },
    {
      key: 'todos', label: 'To-do', icon: ListTodo,
      tooltip: 'Your to-do list: reminders, prompts and follow-ups for later',
      ariaLabel: ['To-do list', todosOpenCount > 0 && `${todosOpenCount} open`, todosNeedingYou > 0 && `${todosNeedingYou} need you`]
        .filter(Boolean).join(', '),
      active: todosOpen, badge: todosOpenCount,
      badgeClass: {
        critical: 'bg-red-500 text-white',
        warning: 'bg-amber-500 text-black',
        normal: 'bg-canvas-accent text-white',
      }[todoBadgeLevel(todosOpenCount)],
      onClick: () => (todosOpen ? useStore.setState({ activeRightPanel: null }) : openTodos()),
    },
    {
      key: 'prompts', label: 'Prompts', icon: FileText,
      tooltip: 'Your saved prompt templates: search, edit, fill in and copy',
      ariaLabel: 'Prompts',
      active: promptsOpen,
      onClick: () => setPromptsOpen(!promptsOpen),
    },
    {
      key: 'patterns', label: 'Patterns', icon: Shapes,
      tooltip: 'Agentic AI patterns: ready-made agent setups you add in one click',
      ariaLabel: 'Agentic patterns',
      active: patternLibrary !== null,
      onClick: () => setPatternLibrary(patternLibrary ? null : { target: 'tab', folderId: null }),
    },
  ];

  const moreMenu: ToolbarMenuGroup[] = [
    {
      items: spaces.map((space) => ({
        key: space.key, label: space.label, icon: space.icon, hint: space.tooltip,
        badge: space.badge, badgeClass: space.badgeClass, active: space.active, onSelect: space.onClick,
      })),
    },
    {
      items: [{ key: 'settings', label: 'Settings', icon: Settings, hint: 'Themes, notifications, backups and restart', active: settingsOpen, onSelect: () => openSettings() }],
    },
  ];
  const moreBadge = scheduledUnread + releasesAttention + todosNeedingYou;
  const plainButton = 'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs transition-colors';

  return (
    <>
      {/* Three columns: the clock sits in the exact middle unless one side needs more room */}
      <div data-screenshot-target="toolbar" className="h-12 bg-canvas-surface border-b border-canvas-border grid grid-cols-[1fr_auto_1fr] items-center px-2 sm:px-4 gap-2 xl:gap-3 2xl:gap-4 shrink-0 min-w-0">
      <div className="flex items-center gap-2 xl:gap-3 2xl:gap-4">
      {/* Logo */}
      <IconButton
        type="button"
        onClick={() => window.location.reload()}
        tooltip="Refresh AI Space"
        aria-label="AI Space - refresh"
        className="flex shrink-0 items-center gap-2 rounded-md hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-canvas-accent"
      >
        <img src={logoUrl} width={24} height={24} alt="" aria-hidden="true" data-ai-space-logo="" className="shrink-0" />
        <span className="hidden whitespace-nowrap font-bold text-sm text-canvas-text tracking-tight sm:inline">AI Space</span>
      </IconButton>

      <div className="hidden h-5 w-px bg-canvas-border sm:block" />

      {/* Status indicators: words only where there is room */}
      <div className="flex shrink-0 items-center gap-2 text-xs sm:gap-3" aria-label="Sessions in this project">
        <div className="flex items-center gap-1.5 whitespace-nowrap" title={`${running} running`}>
          <div className="w-2 h-2 rounded-full bg-green-500" />
          <span className="text-canvas-muted">{running}<span className="sr-only 2xl:not-sr-only"> running</span></span>
        </div>
        <div className="flex items-center gap-1.5 whitespace-nowrap" title={`${waiting} waiting`}>
          <div className="w-2 h-2 rounded-full bg-yellow-500" />
          <span className="text-canvas-muted">{waiting}<span className="sr-only 2xl:not-sr-only"> waiting</span></span>
        </div>
        <div className="flex items-center gap-1.5 whitespace-nowrap" title={`${idle} idle`}>
          <div className="w-2 h-2 rounded-full bg-gray-500" />
          <span className="text-canvas-muted">{idle}<span className="sr-only 2xl:not-sr-only"> idle</span></span>
        </div>
      </div>

      <IconButton
        onClick={() => setSystemDashboardOpen(!systemDashboardOpen)}
        className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 lg:px-2.5 py-1.5 text-xs rounded-lg border transition-colors ${
          systemDashboardOpen
            ? 'border-canvas-accent bg-canvas-accent/15 text-canvas-text'
            : 'border-canvas-border text-canvas-muted hover:text-canvas-text hover:border-canvas-accent'
        }`}
        tooltip={`${systemAlive.detail} Click for the system dashboard.`}
        aria-label={`System dashboard. System status: ${systemAlive.label}`}
        aria-pressed={systemDashboardOpen}
        data-system-alive={systemAlive.level}
      >
        <span className="relative inline-flex">
          <Activity size={14} className={`transition-colors duration-500 ${ALIVE_ICON[systemAlive.level]}`} />
          <span className="absolute -right-0.5 -top-0.5 inline-flex h-1.5 w-1.5" aria-hidden="true">
            {systemAlive.level === 'alive' && (
              <span className="absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75 motion-safe:animate-ping" />
            )}
            {systemAlive.level === 'critical' && (
              <span className="absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75 motion-safe:animate-ping" />
            )}
            <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${ALIVE_DOT[systemAlive.level]}`} />
          </span>
        </span>
        <span className="hidden lg:inline">System</span>
      </IconButton>

      </div>

      <LocalClock />

      <div className="flex items-center justify-end gap-2 xl:gap-3 2xl:gap-4">
      <NotificationCenter />

      {/* Spaces: labelled on wide screens, icons on tablets, in the More menu on phones */}
      {spaces.map((space) => {
        const Icon = space.icon;
        return (
          <IconButton
            key={space.key}
            onClick={space.onClick}
            className={`relative hidden md:flex ${plainButton} xl:px-3 ${
              space.active
                ? space.activeClass ?? 'border-canvas-accent bg-canvas-accent/15 text-canvas-text'
                : `border-canvas-border text-canvas-muted hover:text-canvas-text ${space.hoverClass ?? 'hover:border-canvas-accent'}`
            }`}
            tooltip={space.tooltip}
            aria-label={space.ariaLabel}
          >
            <Icon size={14} />
            <span className="hidden xl:inline">{space.label}</span>
            {!!space.badge && (
              <span className={`absolute -right-1.5 -top-1.5 min-w-[16px] rounded-full px-1 text-center text-[10px] font-semibold leading-4 ${space.badgeClass}`}>
                {space.badge > 99 ? '99+' : space.badge}
              </span>
            )}
          </IconButton>
        );
      })}

      <div className="md:hidden">
        <ToolbarMenu
          label={moreBadge > 0 ? `More, ${moreBadge} need you` : 'More'}
          groups={moreMenu}
          buttonClassName={`relative ${plainButton} px-2 border-canvas-border text-canvas-muted hover:text-canvas-text`}
          button={<>
            <Menu size={16} />
            {moreBadge > 0 && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-canvas-surface" aria-hidden="true" />}
          </>}
        />
      </div>

      <IconButton
        onClick={() => setShowCreateDialog(true)}
        className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 sm:px-3 py-1.5 text-xs rounded-lg bg-canvas-accent text-white font-medium hover:bg-indigo-600 transition-colors"
        tooltip="Create a new CLI session and choose its permissions"
      >
        <Plus size={14} />
        <span className="hidden sm:inline">New Session</span>
      </IconButton>

      <IconButton
        onClick={() => (settingsOpen ? closeSettings() : openSettings())}
        className={`hidden md:flex ${plainButton} px-2 ${
          settingsOpen ? 'border-canvas-accent bg-canvas-accent/15 text-canvas-text' : 'border-canvas-border text-canvas-muted hover:text-canvas-text hover:border-canvas-accent'
        }`}
        tooltip="Settings: themes, notifications, backups and restart"
        aria-label="Settings"
        aria-pressed={settingsOpen}
      >
        <Settings size={14} />
      </IconButton>
      </div>
      </div>
      {promptsOpen && <PromptTemplatesDialog onClose={() => setPromptsOpen(false)} />}
      {showCreateDialog && (
        <CreateSessionDialog
          defaultName={`Session ${tabSessions.length + 1}`}
          tabId={activeTabId ?? undefined}
          onClose={() => setShowCreateDialog(false)}
        />
      )}
    </>
  );
}

/** Small HH:MM:SS clock in the middle of the toolbar, from this computer's local time. */
function LocalClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      setNow(new Date());
      timer = window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    };
    timer = window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <time
      dateTime={now.toISOString()}
      aria-label="Current time"
      title={now.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
      data-toolbar-clock=""
      className="hidden whitespace-nowrap rounded-md border border-canvas-border bg-canvas-bg/60 px-2 py-0.5 font-mono text-xs tabular-nums text-canvas-muted md:block"
    >
      {clockLabel(now)}
    </time>
  );
}

interface SpaceAction {
  key: string;
  label: string;
  icon: LucideIcon;
  tooltip: string;
  ariaLabel?: string;
  active: boolean;
  activeClass?: string;
  hoverClass?: string;
  badge?: number;
  badgeClass?: string;
  onClick: () => void;
}
