import * as React from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useSearchParams,
} from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Role } from '@paperguard/shared';
import { ToastProvider, type ChainStatus } from '@paperguard/ui';
import { PortalShell } from './components/PortalShell.js';
import { PORTAL_NAV_ITEMS as _portalNavItems, workspaceForPath } from './config/navigation.js';
import { fetchEvents, fetchExams } from './lib/api.js';
import { getApiWsUrl, mapContractStateToLifecycle } from './lib/config.js';
import { AdminPage } from './pages/AdminPage.js';
import { AppLaunchPage } from './pages/AppLaunchPage.js';
import { CentreConsolePage } from './pages/CentreConsolePage.js';
import { CentreOpeningPage } from './pages/CentreOpeningPage.js';
import { KeyCeremonyPage } from './pages/KeyCeremonyPage.js';
import { LeakBountyBoardPage } from './pages/LeakBountyBoardPage.js';
import { LeakReportPage } from './pages/LeakReportPage.js';
import { ChainExplorerPage } from './pages/ChainExplorerPage.js';
import { CustodianConsolePage } from './pages/CustodianConsolePage.js';
import { ExamSetupPage } from './pages/ExamSetupPage.js';
import { ForensicsPage } from './pages/ForensicsPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { PublicStatusPage } from './pages/PublicStatusPage.js';
import { StyleguidePage } from './pages/StyleguidePage.js';
import { SystemStatusPage } from './pages/SystemStatusPage.js';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

export function PortalRoutes() {
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();
  const [role, setRole] = React.useState<Role>('board_admin');
  const [activeCustodian, setActiveCustodian] = React.useState<number>(() => {
    const q = Number(searchParams.get('custodian'));
    return q >= 1 && q <= 5 ? q : 1;
  });
  const [activeCentre, setActiveCentre] = React.useState<number>(() => {
    const q = Number(searchParams.get('centre'));
    return q >= 0 && q <= 2 ? q : 0;
  });
  const [custodianTokens, setCustodianTokens] = React.useState<
    Record<number, { nodeToken: string; apiToken: string }>
  >({});
  const [selectedExamId, setSelectedExamId] = React.useState<string | null>(null);

  // Each workspace opens in its own skin (HQ/Public light, operations dark); the toggle stores a
  // per-workspace override so a user's choice sticks where they made it.
  const location = useLocation();
  const workspace = workspaceForPath(location.pathname);
  const [themeOverrides, setThemeOverrides] = React.useState<Record<string, 'dark' | 'light'>>(
    () => {
      if (typeof window === 'undefined') return {};
      try {
        return JSON.parse(window.localStorage.getItem('pg-theme-overrides') ?? '{}') as Record<
          string,
          'dark' | 'light'
        >;
      } catch {
        return {};
      }
    },
  );
  const theme: 'dark' | 'light' = themeOverrides[workspace.id] ?? workspace.skin;
  const [chainStatus, setChainStatus] = React.useState<ChainStatus>({
    connected: false,
    blockNumber: null,
    chainId: null,
    blockTimestampSec: null,
  });

  React.useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const toggleTheme = React.useCallback(() => {
    setThemeOverrides((prev) => {
      const current = prev[workspace.id] ?? workspace.skin;
      const next = { ...prev, [workspace.id]: current === 'dark' ? 'light' : 'dark' } as Record<
        string,
        'dark' | 'light'
      >;
      window.localStorage.setItem('pg-theme-overrides', JSON.stringify(next));
      return next;
    });
  }, [workspace.id, workspace.skin]);

  // Real indexed exams & chain events from API + Postgres Indexer
  const examsQuery = useQuery({
    queryKey: ['exams'],
    queryFn: fetchExams,
    refetchInterval: 2500,
  });

  const eventsQuery = useQuery({
    queryKey: ['chain-events'],
    queryFn: () => fetchEvents(40),
    refetchInterval: 3000,
  });

  // WebSocket live event subscription to API (/ws)
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(getApiWsUrl());
      ws.onmessage = () => {
        void qc.invalidateQueries({ queryKey: ['exams'] });
        void qc.invalidateQueries({ queryKey: ['chain-events'] });
        void qc.invalidateQueries({ queryKey: ['custodian-status'] });
        void qc.invalidateQueries({ queryKey: ['centre-slots'] });
      };
    } catch {
      // fallback polling handles offline WS cleanly
    }
    return () => {
      try {
        ws?.close();
      } catch {
        // ignore close errors
      }
    };
  }, [qc]);

  const exams = React.useMemo(() => examsQuery.data ?? [], [examsQuery.data]);
  const effectiveSelectedId = React.useMemo(() => {
    if (selectedExamId && exams.some((e) => e.examId === selectedExamId)) {
      return selectedExamId;
    }
    return exams[0]?.examId ?? null;
  }, [exams, selectedExamId]);

  const activeExam = React.useMemo(
    () => exams.find((e) => e.examId === effectiveSelectedId) ?? null,
    [exams, effectiveSelectedId],
  );

  const handleCustodianSessionChange = React.useCallback(
    (custodianNumber: number, session: { nodeToken: string; apiToken: string } | null) => {
      setCustodianTokens((prev) => {
        const next = { ...prev };
        if (session) next[custodianNumber] = session;
        else delete next[custodianNumber];
        return next;
      });
    },
    [],
  );

  const handleResetLocalState = React.useCallback(() => {
    setCustodianTokens({});
    setSelectedExamId(null);
    setActiveCustodian(1);
    setActiveCentre(0);
    setRole('board_admin');
  }, []);

  return (
    <PortalShell
      role={role}
      onRoleChange={setRole}
      theme={theme}
      onToggleTheme={toggleTheme}
      lifecycle={mapContractStateToLifecycle(activeExam?.state)}
      chainStatus={chainStatus}
      onChainStatusChange={setChainStatus}
      exams={exams}
      selectedExamId={effectiveSelectedId}
      onSelectExam={setSelectedExamId}
      activeExam={activeExam}
      events={eventsQuery.data ?? []}
      activeCustodian={activeCustodian}
      onActiveCustodianChange={setActiveCustodian}
      activeCentre={activeCentre}
      onActiveCentreChange={setActiveCentre}
      onResetLocalState={handleResetLocalState}
    >
      <Routes>
        <Route
          path="/"
          element={
            <OverviewPage
              role={role}
              chainStatus={chainStatus}
              exams={exams}
              examsLoading={examsQuery.isLoading}
              examsError={examsQuery.error}
              activeExam={activeExam}
              onSelectExam={setSelectedExamId}
            />
          }
        />
        <Route path="/admin" element={<AdminPage activeExam={activeExam} />} />
        <Route
          path="/exams/setup"
          element={
            <ExamSetupPage
              chainStatus={chainStatus}
              exams={exams}
              onSelectExam={setSelectedExamId}
            />
          }
        />
        <Route
          path="/custody/approvals"
          element={
            <CustodianConsolePage
              chainStatus={chainStatus}
              activeExam={activeExam}
              activeCustodian={activeCustodian}
              onActiveCustodianChange={setActiveCustodian}
              custodianTokens={custodianTokens}
              onCustodianSessionChange={handleCustodianSessionChange}
            />
          }
        />
        <Route
          path="/centre/vault"
          element={
            <CentreConsolePage
              chainStatus={chainStatus}
              activeExam={activeExam}
              activeCentre={activeCentre}
              onActiveCentreChange={setActiveCentre}
            />
          }
        />
        <Route path="/v2/ceremony" element={<KeyCeremonyPage />} />
        <Route
          path="/centre/opening"
          element={<CentreOpeningPage defaultExamId={selectedExamId} />}
        />
        <Route path="/leaks/report" element={<LeakReportPage />} />
        <Route path="/leaks/board" element={<LeakBountyBoardPage />} />
        <Route path="/candidate/cbt" element={<AppLaunchPage mode="cbt" />} />
        <Route path="/print/station" element={<AppLaunchPage mode="print" />} />
        <Route path="/audit/forensics" element={<ForensicsPage activeExam={activeExam} />} />
        <Route path="/explorer" element={<ChainExplorerPage activeExam={activeExam} />} />
        <Route path="/public/status" element={<PublicStatusPage />} />
        <Route path="/system" element={<SystemStatusPage />} />
        <Route
          path="/styleguide"
          element={<StyleguidePage theme={theme} onToggleTheme={toggleTheme} />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </PortalShell>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <PortalRoutes />
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}
