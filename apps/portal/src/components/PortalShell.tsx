import * as React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  Blocks,
  ChevronDown,
  Command,
  Globe2,
  KeyRound,
  LayoutDashboard,
  Megaphone,
  Menu,
  MonitorSmartphone,
  Moon,
  Palette,
  Plus,
  Printer,
  ScanSearch,
  School,
  Server,
  Siren,
  Sun,
  UserCheck,
  Users,
  Vault,
  Wand2,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  LIFECYCLE_LABELS,
  LIFECYCLE_STATES,
  ROLE_LABELS,
  ROLES,
  type LifecycleState,
  type Role,
} from '@paperguard/shared';
import {
  Badge,
  ChainBadge,
  CommandPalette,
  Stepper,
  cn,
  type ChainStatus,
  type CommandItem,
} from '@paperguard/ui';
import {
  PORTAL_NAV_ITEMS,
  WORKSPACES,
  workspaceForPath,
  type NavIcon,
} from '../config/navigation.js';
import type { ApiChainEvent, ApiExamRecord } from '../lib/api.js';
import { BrandMark } from './BrandMark.js';
import { DevControlsPanel } from './DevControlsPanel.js';

export interface PortalShellProps {
  role: Role;
  onRoleChange: (role: Role) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  lifecycle: LifecycleState;
  chainStatus: ChainStatus;
  onChainStatusChange: (status: ChainStatus) => void;
  exams: ApiExamRecord[];
  selectedExamId: string | null;
  onSelectExam: (examId: string) => void;
  activeExam: ApiExamRecord | null;
  events: ApiChainEvent[];
  activeCustodian: number;
  onActiveCustodianChange: (n: number) => void;
  activeCentre: number;
  onActiveCentreChange: (n: number) => void;
  onResetLocalState: () => void;
  children: React.ReactNode;
}

const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  wizard: Wand2,
  users: Users,
  key: KeyRound,
  vault: Vault,
  hall: School,
  monitor: MonitorSmartphone,
  printer: Printer,
  search: ScanSearch,
  alert: Siren,
  megaphone: Megaphone,
  blocks: Blocks,
  globe: Globe2,
  server: Server,
  palette: Palette,
};

const lifecycleSteps = LIFECYCLE_STATES.map((s) => ({
  id: s,
  label: LIFECYCLE_LABELS[s],
}));

const iconBtn =
  'inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--pg-border)] bg-[var(--pg-surface)] text-[var(--pg-text)] hover:border-[var(--pg-border-strong)] cursor-pointer';

export function PortalShell({
  role,
  onRoleChange,
  theme,
  onToggleTheme,
  lifecycle,
  chainStatus,
  onChainStatusChange,
  exams,
  selectedExamId,
  onSelectExam,
  activeExam,
  events,
  activeCustodian,
  onActiveCustodianChange,
  activeCentre,
  onActiveCentreChange,
  onResetLocalState,
  children,
}: PortalShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [notifOpen, setNotifOpen] = React.useState(false);
  const [roleMenuOpen, setRoleMenuOpen] = React.useState(false);
  const workspace = workspaceForPath(location.pathname);

  // Station mode: ?station=board|custodian|centre|integrity|public makes this browser window show
  // only one role's pages (like a separate app). ?station=all switches back to the full portal.
  const [station, setStation] = React.useState<string | null>(() =>
    typeof window === 'undefined' ? null : window.sessionStorage.getItem('pg-station'),
  );
  React.useEffect(() => {
    const requested = new URLSearchParams(location.search).get('station');
    if (!requested) return;
    const id = requested === 'board' ? 'hq' : requested;
    if (WORKSPACES.some((w) => w.id === id)) {
      window.sessionStorage.setItem('pg-station', id);
      setStation(id);
    } else {
      window.sessionStorage.removeItem('pg-station');
      setStation(null);
    }
  }, [location.search]);
  const stationDef = WORKSPACES.find((w) => w.id === station) ?? null;

  const visibleNav = React.useMemo(
    () =>
      PORTAL_NAV_ITEMS.filter(
        (item) => item.roles.includes(role) && (!station || item.workspace === station),
      ),
    [role, station],
  );

  const commandItems: CommandItem[] = React.useMemo(
    () => [
      ...PORTAL_NAV_ITEMS.map((item) => ({
        id: `nav-${item.id}`,
        label: item.label,
        group: WORKSPACES.find((w) => w.id === item.workspace)?.label ?? 'Navigate',
        keywords: item.summary,
        onSelect: () => navigate(item.path),
      })),
      {
        id: 'toggle-theme',
        label: `Switch to ${theme === 'dark' ? 'Light' : 'Dark'} theme`,
        group: 'Appearance',
        onSelect: onToggleTheme,
      },
      ...ROLES.map((r) => ({
        id: `role-${r}`,
        label: `Switch role: ${ROLE_LABELS[r]}`,
        group: 'Role',
        onSelect: () => onRoleChange(r),
      })),
    ],
    [navigate, onRoleChange, onToggleTheme, theme],
  );

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col justify-between gap-6 p-4">
      <div className="space-y-6">
        <Link
          to="/"
          onClick={() => setSidebarOpen(false)}
          className="flex items-center gap-3 rounded-xl px-2 py-1 focus-visible:outline-2 focus-visible:outline-[var(--pg-cyan)]"
        >
          <BrandMark size={36} />
          <div>
            <div className="text-[15px] font-semibold tracking-tight text-[var(--pg-text)]">
              PaperGuard
            </div>
            <div className="pg-mono text-[10px] uppercase tracking-[0.18em] text-[var(--pg-muted)]">
              Exam Integrity Network
            </div>
          </div>
        </Link>

        <nav aria-label="Role navigation" className="space-y-4">
          <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--pg-muted)]">
            {ROLE_LABELS[role]} Workspace
          </div>
          {WORKSPACES.map((ws) => {
            const items = visibleNav.filter((i) => i.workspace === ws.id);
            if (items.length === 0) return null;
            return (
              <div key={ws.id} className="space-y-1">
                <div className="flex items-center justify-between px-2 pb-1">
                  <span className="text-[11px] font-semibold text-[var(--pg-text)]">
                    {ws.label}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      ws.skin === 'dark' ? 'bg-[var(--pg-cyan)]' : 'pg-holo',
                    )}
                  />
                </div>
                {items.map((item) => {
                  const active = location.pathname === item.path;
                  const Icon = ICONS[item.icon];
                  return (
                    <Link
                      key={item.id}
                      to={item.path}
                      onClick={() => setSidebarOpen(false)}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'group flex items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                        active
                          ? 'bg-[var(--pg-surface-elevated)] text-[var(--pg-text)] shadow-[inset_0_0_0_1px_var(--pg-border-strong)]'
                          : 'text-[var(--pg-muted)] hover:bg-[var(--pg-surface-elevated)] hover:text-[var(--pg-text)]',
                      )}
                    >
                      <Icon
                        className={cn(
                          'h-4 w-4 shrink-0',
                          active ? 'text-[var(--pg-cyan)]' : 'text-[var(--pg-muted)]',
                        )}
                        aria-hidden="true"
                      />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Integrity shield mini card — live chain facts only */}
      <div className="pg-holo-border rounded-2xl">
        <div className="relative overflow-hidden rounded-2xl bg-[var(--pg-surface)] p-3.5">
          <div
            aria-hidden="true"
            className="pg-holo absolute -right-10 -top-10 h-28 w-28 rounded-full opacity-40 blur-2xl"
          />
          <div className="relative space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[var(--pg-text)]">
                Integrity Shield
              </span>
              <Badge tone={chainStatus.connected ? 'emerald' : 'red'} dot>
                {chainStatus.connected ? 'Live' : 'Offline'}
              </Badge>
            </div>
            <div className="pg-mono text-[11px] text-[var(--pg-muted)]">
              Block{' '}
              <span className="text-[var(--pg-text)]">
                {chainStatus.blockNumber !== null ? `#${chainStatus.blockNumber}` : '—'}
              </span>{' '}
              · chain {chainStatus.chainId ?? '—'}
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--pg-muted)]">
              3-of-5 custodians · time key · on-site committee. Every step anchored on-chain.
            </p>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="pg-theme-root min-h-screen flex w-full max-w-full overflow-x-hidden"
      data-workspace={workspace.id}
    >
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-[264px] shrink-0 border-r border-[var(--pg-border)] bg-[var(--pg-surface)]">
        <div className="sticky top-0 h-screen overflow-y-auto">{renderSidebarContent()}</div>
      </aside>

      {/* Mobile Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-72 max-w-[85vw] overflow-y-auto border-r border-[var(--pg-border)] bg-[var(--pg-surface)]">
            <button
              type="button"
              aria-label="Close navigation"
              onClick={() => setSidebarOpen(false)}
              className="absolute right-3 top-3 rounded p-1 text-[var(--pg-muted)] hover:text-[var(--pg-text)] cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 w-full flex-1 flex-col overflow-x-hidden">
        <header className="sticky top-0 z-30 border-b border-[var(--pg-border)] bg-[var(--pg-glass)] backdrop-blur-xl">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                aria-label="Open navigation menu"
                onClick={() => setSidebarOpen(true)}
                className={cn(iconBtn, 'lg:hidden')}
              >
                <Menu className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="hidden min-w-0 md:block">
                <div className="pg-mono text-[10px] uppercase tracking-[0.2em] text-[var(--pg-muted)]">
                  {workspace.skin === 'dark' ? 'Control room' : 'Headquarters'}
                </div>
                <div className="truncate text-sm font-semibold text-[var(--pg-text)]">
                  {stationDef ? `${stationDef.label} Station` : workspace.label}
                  <span className="ml-2 hidden font-normal text-[var(--pg-muted)] 2xl:inline">
                    · {workspace.tagline}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="exam-selector" className="sr-only">
                  Active exam
                </label>
                <select
                  id="exam-selector"
                  aria-label="Active exam selector"
                  value={selectedExamId ?? 'none'}
                  onChange={(e) => {
                    if (e.target.value !== 'none') onSelectExam(e.target.value);
                  }}
                  className="h-9 max-w-[190px] sm:max-w-[240px] rounded-full border border-[var(--pg-border)] bg-[var(--pg-surface)] px-3.5 text-xs font-medium text-[var(--pg-text)] focus:outline-2 focus:outline-[var(--pg-cyan)]"
                >
                  {exams.length === 0 ? (
                    <option value="none">No deployed exams yet</option>
                  ) : (
                    exams.map((ex) => (
                      <option key={ex.examId} value={ex.examId}>
                        Exam #{ex.examId} · {ex.state}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <ChainBadge onStatusChange={onChainStatusChange} />
            </div>

            <div className="flex items-center gap-2">
              {role === 'board_admin' && (
                <Link
                  to="/exams/setup"
                  className="hidden xl:inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--pg-primary)] px-4 text-xs font-semibold text-[var(--pg-primary-fg)] hover:brightness-110"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" /> New exam
                </Link>
              )}
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Open command palette"
                className="hidden sm:inline-flex h-9 items-center gap-2 rounded-full border border-[var(--pg-border)] bg-[var(--pg-surface)] px-3.5 text-xs text-[var(--pg-muted)] hover:border-[var(--pg-border-strong)] cursor-pointer"
              >
                <Command className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden text-[var(--pg-text)] 2xl:inline">Commands</span>
                <kbd className="pg-mono text-[10px]">Ctrl+K</kbd>
              </button>

              <button
                type="button"
                aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                data-testid="theme-toggle"
                onClick={onToggleTheme}
                className={iconBtn}
              >
                {theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>

              <div className="relative">
                <button
                  type="button"
                  aria-label="Notifications"
                  aria-expanded={notifOpen}
                  onClick={() => {
                    setNotifOpen((v) => !v);
                    setRoleMenuOpen(false);
                  }}
                  className={iconBtn}
                >
                  <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                  {events.length > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--pg-cyan)]"
                    />
                  )}
                </button>
                {notifOpen && (
                  <div className="pg-card absolute right-0 z-50 mt-2 w-80 rounded-2xl border border-[var(--pg-border-strong)] bg-[var(--pg-surface)] p-3">
                    <div className="flex items-center justify-between border-b border-[var(--pg-border)] pb-2">
                      <span className="text-xs font-semibold text-[var(--pg-text)]">
                        Chain &amp; Relay Notifications
                      </span>
                      <Badge tone={chainStatus.connected ? 'emerald' : 'red'}>
                        {chainStatus.connected ? 'RPC Live' : 'RPC Down'}
                      </Badge>
                    </div>
                    {events.length === 0 ? (
                      <p className="py-4 text-center text-xs text-[var(--pg-muted)]">
                        No exam events or relay deliveries recorded yet.
                      </p>
                    ) : (
                      <ul className="mt-1 max-h-56 divide-y divide-[var(--pg-border)] overflow-y-auto">
                        {events.slice(0, 8).map((ev) => (
                          <li key={ev.id} className="py-2 text-[11px]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[var(--pg-text)]">
                                {ev.contractName}.{ev.eventName}
                              </span>
                              <span className="pg-mono text-[10px] text-[var(--pg-muted)]">
                                #{ev.blockNumber}
                              </span>
                            </div>
                            <div className="pg-mono truncate text-[10px] text-[var(--pg-muted)]">
                              {ev.txHash}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <div className="relative">
                <button
                  type="button"
                  aria-label="Switch active role"
                  aria-expanded={roleMenuOpen}
                  data-testid="role-menu-trigger"
                  onClick={() => {
                    setRoleMenuOpen((v) => !v);
                    setNotifOpen(false);
                  }}
                  className="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--pg-border)] bg-[var(--pg-surface)] pl-1 pr-3 text-xs font-medium text-[var(--pg-text)] hover:border-[var(--pg-border-strong)] cursor-pointer"
                >
                  <span className="pg-holo flex h-7 w-7 items-center justify-center rounded-full">
                    <UserCheck className="h-3.5 w-3.5 text-[#0d1117]" aria-hidden="true" />
                  </span>
                  <span className="hidden md:inline">{ROLE_LABELS[role]}</span>
                  <ChevronDown className="h-3 w-3 text-[var(--pg-muted)]" aria-hidden="true" />
                </button>
                {roleMenuOpen && (
                  <div className="pg-card absolute right-0 z-50 mt-2 w-52 rounded-2xl border border-[var(--pg-border-strong)] bg-[var(--pg-surface)] p-1.5">
                    <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--pg-muted)]">
                      Portal Role View
                    </div>
                    {ROLES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          onRoleChange(r);
                          setRoleMenuOpen(false);
                        }}
                        className={cn(
                          'flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs cursor-pointer',
                          r === role
                            ? 'bg-[var(--pg-cyan-bg)] font-medium text-[var(--pg-text)]'
                            : 'text-[var(--pg-text)] hover:bg-[var(--pg-surface-elevated)]',
                        )}
                      >
                        <span>{ROLE_LABELS[r]}</span>
                        {r === role && <span className="pg-mono text-[10px]">ACTIVE</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Exam lifecycle ribbon (selected exam) */}
          <div className="border-t border-[var(--pg-border)] px-4 py-2 lg:px-8">
            <Stepper steps={lifecycleSteps} currentStepId={lifecycle} />
          </div>

          <DevControlsPanel
            chainStatus={chainStatus}
            role={role}
            onRoleChange={onRoleChange}
            activeCustodian={activeCustodian}
            onActiveCustodianChange={onActiveCustodianChange}
            activeCentre={activeCentre}
            onActiveCentreChange={onActiveCentreChange}
            activeExam={activeExam}
            onResetLocalState={onResetLocalState}
          />
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 lg:px-8">{children}</main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={commandItems} />
    </div>
  );
}
