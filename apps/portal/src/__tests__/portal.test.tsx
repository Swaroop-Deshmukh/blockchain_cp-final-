import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@paperguard/ui';
import { PortalRoutes } from '../App.js';
import { DevControlsPanel } from '../components/DevControlsPanel.js';

// Mock RPC & API offline cleanly for unit test
vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline in unit test'));

function renderPortalAt(path = '/') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <PortalRoutes />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('apps/portal shell & Phase 4 views', () => {
  it('renders the HQ Dashboard without fake exam data, surfaces offline errors, and switches roles', async () => {
    renderPortalAt('/');
    expect(screen.getByRole('heading', { name: /Exam Board HQ/ })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('api-error-banner')).toBeInTheDocument();
      expect(screen.getByText('No exams anchored on chain yet')).toBeInTheDocument();
    });

    // Switch role to Print Operator and verify Print Station link appears
    fireEvent.click(screen.getByTestId('role-menu-trigger'));
    fireEvent.click(screen.getByRole('button', { name: /Print Operator/i }));
    expect(screen.getByText('Print Station')).toBeInTheDocument();
  });

  it('toggles dark/light theme and renders live Phase 5 routes with zero placeholders', () => {
    renderPortalAt('/exams/setup');
    expect(screen.getByText(/Board Operations/i)).toBeInTheDocument();
    expect(screen.queryByText(/Coming in Phase/i)).not.toBeInTheDocument();

    renderPortalAt('/audit/forensics');
    expect(screen.getByText('Auditor Forensics Lab')).toBeInTheDocument();
    expect(screen.queryByText(/Coming in Phase/i)).not.toBeInTheDocument();

    renderPortalAt('/public/status');
    expect(screen.getByText('Public Exam Verification Status')).toBeInTheDocument();

    renderPortalAt('/system');
    expect(screen.getByRole('heading', { name: /System Status/i })).toBeInTheDocument();

    // /system belongs to HQ, which opens in the light skin; the toggle switches it to dark
    const before = document.documentElement.getAttribute('data-theme');
    fireEvent.click(screen.getAllByTestId('theme-toggle')[0]!);
    expect(document.documentElement.getAttribute('data-theme')).toBe(
      before === 'light' ? 'dark' : 'light',
    );
  });

  it('restricts DevControlsPanel strictly to chainId 31337', () => {
    const qc = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <DevControlsPanel
            chainStatus={{
              connected: true,
              blockNumber: 10,
              chainId: 1,
              blockTimestampSec: 1700000000,
            }}
            role="board_admin"
            onRoleChange={() => {}}
            activeCustodian={1}
            onActiveCustodianChange={() => {}}
            activeCentre={0}
            onActiveCentreChange={() => {}}
            activeExam={null}
            onResetLocalState={() => {}}
          />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('dev-controls-bar')).not.toBeInTheDocument();

    rerender(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <DevControlsPanel
            chainStatus={{
              connected: true,
              blockNumber: 10,
              chainId: 31337,
              blockTimestampSec: 1700000000,
            }}
            role="board_admin"
            onRoleChange={() => {}}
            activeCustodian={1}
            onActiveCustodianChange={() => {}}
            activeCentre={0}
            onActiveCentreChange={() => {}}
            activeExam={null}
            onResetLocalState={() => {}}
          />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('dev-controls-bar')).toBeInTheDocument();
  });

  it('renders /styleguide with both Dark and Light showcase sections', () => {
    renderPortalAt('/styleguide');
    expect(screen.getByText('Control Room Surface (#04070A / #081017)')).toBeInTheDocument();
    expect(screen.getByText('Holographic HQ Surface (#EEF0F3)')).toBeInTheDocument();
  });
});
