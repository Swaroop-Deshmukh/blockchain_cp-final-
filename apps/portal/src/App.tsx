import * as React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Role } from '@paperguard/shared';
import { ToastProvider, type ChainStatus } from '@paperguard/ui';
import { PortalShell } from './components/PortalShell.js';
import { PORTAL_NAV_ITEMS } from './config/navigation.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { PhasePlaceholderPage } from './pages/PhasePlaceholderPage.js';
import { StyleguidePage } from './pages/StyleguidePage.js';

const queryClient = new QueryClient();

export function PortalRoutes() {
  const [role, setRole] = React.useState<Role>('board_admin');
  const [theme, setTheme] = React.useState<'dark' | 'light'>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('pg-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    }
    return 'dark';
  });
  const [chainStatus, setChainStatus] = React.useState<ChainStatus>({
    connected: false,
    blockNumber: null,
    chainId: null,
    blockTimestampSec: null,
  });

  React.useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('pg-theme', theme);
  }, [theme]);

  const toggleTheme = React.useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const placeholderRoutes = PORTAL_NAV_ITEMS.filter((item) => item.phase !== undefined);

  return (
    <PortalShell
      role={role}
      onRoleChange={setRole}
      theme={theme}
      onToggleTheme={toggleTheme}
      lifecycle="draft"
      chainStatus={chainStatus}
      onChainStatusChange={setChainStatus}
    >
      <Routes>
        <Route path="/" element={<OverviewPage role={role} chainStatus={chainStatus} />} />
        <Route
          path="/styleguide"
          element={<StyleguidePage theme={theme} onToggleTheme={toggleTheme} />}
        />
        {placeholderRoutes.map((item) => (
          <Route
            key={item.id}
            path={item.path}
            element={
              <PhasePlaceholderPage title={item.label} phase={item.phase!} summary={item.summary} />
            }
          />
        ))}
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
