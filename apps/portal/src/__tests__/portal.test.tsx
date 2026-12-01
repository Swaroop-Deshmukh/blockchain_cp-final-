import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@paperguard/ui';
import { PortalRoutes } from '../App.js';

// Mock RPC offline cleanly for unit test
vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline in unit test'));

function renderPortalAt(path = '/') {
  const qc = new QueryClient();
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

describe('apps/portal shell', () => {
  it('renders Mission Control without fake exam data and switches roles', () => {
    renderPortalAt('/');
    expect(screen.getByText('PaperGuard Mission Control')).toBeInTheDocument();
    expect(screen.getByText('No exams anchored on chain yet')).toBeInTheDocument();

    // Switch role to Print Operator and verify Print Station link appears
    fireEvent.click(screen.getByTestId('role-menu-trigger'));
    fireEvent.click(screen.getByRole('button', { name: /Print Operator/i }));
    expect(screen.getByText('Print Station')).toBeInTheDocument();
  });

  it('toggles dark/light theme and displays Coming in Phase N placeholders', () => {
    renderPortalAt('/exams/setup');
    expect(screen.getByText('Exam Setup & Lock — Coming in Phase 2')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('theme-toggle'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('renders /styleguide with both Dark and Light showcase sections', () => {
    renderPortalAt('/styleguide');
    expect(screen.getByText('Dark Surface (#0B0D0F / #12161A)')).toBeInTheDocument();
    expect(screen.getByText('Light Surface (#FAF8F4)')).toBeInTheDocument();
  });
});
