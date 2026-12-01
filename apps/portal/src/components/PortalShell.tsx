import * as React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, ChevronDown, Command, Menu, Moon, Shield, Sun, UserCheck, X } from 'lucide-react';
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
  Button,
  ChainBadge,
  CommandPalette,
  Stepper,
  cn,
  type ChainStatus,
  type CommandItem,
} from '@paperguard/ui';
import { PORTAL_NAV_ITEMS } from '../config/navigation.js';
import type { ApiChainEvent, ApiExamRecord } from '../lib/api.js';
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

const lifecycleSteps = LIFECYCLE_STATES.map((s) => ({
  id: s,
  label: LIFECYCLE_LABELS[s],
}));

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

  const visibleNav = React.useMemo(
    () => PORTAL_NAV_ITEMS.filter((item) => item.roles.includes(role)),
    [role],
  );

  const commandItems: CommandItem[] = React.useMemo(
    () => [
      ...PORTAL_NAV_ITEMS.map((item) => ({
        id: `nav-${item.id}`,
        label: item.label,
        group: item.phase ? `Phase ${item.phase}` : 'Active',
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
    <div className="flex h-full flex-col justify-between p-4">
      <div className="space-y-6">
        <Link
          to="/"
          onClick={() => setSidebarOpen(false)}
          className="flex items-center gap-2.5 px-2 py-1 rounded-md focus-visible:outline-2 focus-visible:outline-[var(--pg-emerald)]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--pg-emerald-border)] bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)]">
            <Shield className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-[var(--pg-text)]">
              PaperGuard
            </div>
            <div className="pg-mono text-[10px] uppercase tracking-wider text-[var(--pg-muted)]">
              Leak-Resistant
            </div>
          </div>
        </Link>

        <nav aria-label="Role navigation" className="space-y-1">
          <div className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--pg-muted)]">
            {ROLE_LABELS[role]} Workspace
          </div>
          {visibleNav.map((item) => {
            const active = location.pathname === item.path;
            return (
              <Link
                key={item.id}
                to={item.path}
                onClick={() => setSidebarOpen(false)}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs font-medium transition-colors',
                  active
                    ? 'bg-[var(--pg-surface-elevated)] text-[var(--pg-text)] border border-[var(--pg-border-strong)]'
                    : 'text-[var(--pg-muted)] hover:text-[var(--pg-text)] hover:bg-[var(--pg-surface-elevated)] border border-transparent',
                )}
              >
                <span className="truncate">{item.label}</span>
                {item.phase && (
                  <span className="pg-mono text-[10px] rounded border border-[var(--pg-border)] px-1.5 py-0.5 text-[var(--pg-muted)] shrink-0">
                    P{item.phase}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="rounded-lg border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] p-3 space-y-2">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-[var(--pg-muted)]">Security Model</span>
          <Badge tone="emerald">BN254 / t=3</Badge>
        </div>
        <p className="text-[11px] text-[var(--pg-muted)] leading-relaxed">
          Leak-resistant &amp; leak-traceable custody. Keys reconstruct in centre memory only.
        </p>
      </div>
    </div>
  );

  return (
    <div className="pg-theme-root pg-grid-bg min-h-screen flex w-full max-w-full overflow-x-hidden">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-[var(--pg-border)] bg-[var(--pg-surface)]">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-68 max-w-[85vw] border-r border-[var(--pg-border)] bg-[var(--pg-surface)]">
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
        {/* Top Bar */}
        <header className="sticky top-0 z-30 border-b border-[var(--pg-border)] bg-[var(--pg-surface)]/95 backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-6">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                aria-label="Open navigation menu"
                onClick={() => setSidebarOpen(true)}
                className="inline-flex lg:hidden items-center justify-center rounded-md border border-[var(--pg-border)] p-1.5 text-[var(--pg-text)] hover:bg-[var(--pg-surface-elevated)] cursor-pointer"
              >
                <Menu className="h-4 w-4" aria-hidden="true" />
              </button>

              {/* Exam selector (real indexed exams) */}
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
                  className="h-8 max-w-[190px] sm:max-w-[260px] rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs text-[var(--pg-text)] focus:outline-2 focus:outline-[var(--pg-emerald)]"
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
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPaletteOpen(true)}
                aria-label="Open command palette"
                className="hidden sm:inline-flex"
              >
                <Command className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Commands</span>
                <kbd className="pg-mono text-[10px] text-[var(--pg-muted)] ml-1">Ctrl+K</kbd>
              </Button>

              <button
                type="button"
                aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                data-testid="theme-toggle"
                onClick={onToggleTheme}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] text-[var(--pg-text)] hover:border-[var(--pg-muted)] cursor-pointer"
              >
                {theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>

              {/* Notifications */}
              <div className="relative">
                <button
                  type="button"
                  aria-label="Notifications"
                  aria-expanded={notifOpen}
                  onClick={() => {
                    setNotifOpen((v) => !v);
                    setRoleMenuOpen(false);
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] text-[var(--pg-text)] hover:border-[var(--pg-muted)] cursor-pointer"
                >
                  <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-72 rounded-lg border border-[var(--pg-border-strong)] bg-[var(--pg-surface)] p-3 shadow-xl z-50">
                    <div className="flex items-center justify-between pb-2 border-b border-[var(--pg-border)]">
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
                      <ul className="max-h-56 overflow-y-auto divide-y divide-[var(--pg-border)] mt-1">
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
                            <div className="pg-mono text-[10px] text-[var(--pg-muted)] truncate">
                              {ev.txHash}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* User / Role Menu */}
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
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--pg-border)] bg-[var(--pg-surface-elevated)] px-2.5 text-xs font-medium text-[var(--pg-text)] hover:border-[var(--pg-muted)] cursor-pointer"
                >
                  <UserCheck
                    className="h-3.5 w-3.5 text-[var(--pg-emerald-text)]"
                    aria-hidden="true"
                  />
                  <span className="hidden md:inline">{ROLE_LABELS[role]}</span>
                  <ChevronDown className="h-3 w-3 text-[var(--pg-muted)]" aria-hidden="true" />
                </button>
                {roleMenuOpen && (
                  <div className="absolute right-0 mt-2 w-48 rounded-lg border border-[var(--pg-border-strong)] bg-[var(--pg-surface)] p-1 shadow-xl z-50">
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
                          'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-left cursor-pointer',
                          r === role
                            ? 'bg-[var(--pg-emerald-bg)] text-[var(--pg-emerald-text)] font-medium'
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

          {/* Lifecycle Stepper Ribbon */}
          <div className="border-t border-[var(--pg-border)] bg-[var(--pg-bg)]/70 px-4 py-2 lg:px-6">
            <Stepper steps={lifecycleSteps} currentStepId={lifecycle} />
          </div>

          {/* Dev Controls (chainId 31337 ONLY) */}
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

        {/* Page Content */}
        <main className="flex-1 px-4 py-6 lg:px-8 max-w-7xl w-full mx-auto">{children}</main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={commandItems} />
    </div>
  );
}
