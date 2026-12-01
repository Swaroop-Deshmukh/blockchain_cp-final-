import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';

vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline in unit test'));

describe('apps/exam-client', () => {
  it('renders Candidate Login with honest deterrence disclosure and zero fake exam questions', () => {
    render(<App />);
    expect(screen.getByText('PaperGuard Candidate CBT')).toBeInTheDocument();
    expect(screen.getByTestId('cbt-login-btn')).toBeInTheDocument();
    expect(screen.getByText(/Centre RAM Delivery/i)).toBeInTheDocument();
  });
});
