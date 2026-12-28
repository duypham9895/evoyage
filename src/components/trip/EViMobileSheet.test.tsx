// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import EViMobileSheet from './EViMobileSheet';

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    t: (key: string) =>
      key === 'evi_sheet_close' ? 'Đóng' :
      key === 'evi_sheet_title' ? 'eVi' :
      key,
  }),
}));

vi.mock('@/lib/haptics', () => ({
  hapticLight: vi.fn(),
}));

vi.mock('@/components/EVi', () => ({
  default: ({ isActive }: { isActive?: boolean }) => (
    <div data-testid="evi-stub" data-active={String(isActive)}>eVi content</div>
  ),
}));

describe('EViMobileSheet', () => {
  beforeEach(() => vi.clearAllMocks());

  const props = {
    onClose: vi.fn(),
    onTripParsed: vi.fn(),
    onPlanTrip: vi.fn(),
    onFindNearbyStations: vi.fn(),
    isPlanning: false,
  };

  it('renders the EVi child component when open', () => {
    render(<EViMobileSheet isOpen={true} {...props} />);
    expect(screen.getByTestId('evi-stub')).toBeInTheDocument();
  });

  it('hides the sheet via class (does not unmount child) when closed', () => {
    render(<EViMobileSheet isOpen={false} {...props} />);
    expect(screen.getByTestId('evi-stub')).toBeInTheDocument();
    const container = screen.getByTestId('evi-stub').closest('[role="dialog"]');
    expect(container?.className).toMatch(/hidden/);
  });

  it('tells EVi it is inactive while the sheet is closed, so it does not read location', () => {
    const { rerender } = render(<EViMobileSheet isOpen={false} {...props} />);
    expect(screen.getByTestId('evi-stub')).toHaveAttribute('data-active', 'false');
    rerender(<EViMobileSheet isOpen={true} {...props} />);
    expect(screen.getByTestId('evi-stub')).toHaveAttribute('data-active', 'true');
  });

  it('calls onClose when close button clicked', () => {
    const onClose = vi.fn();
    render(<EViMobileSheet {...props} isOpen={true} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose on Escape keypress when open', () => {
    const onClose = vi.fn();
    render(<EViMobileSheet {...props} isOpen={true} onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does NOT call onClose on Escape when closed', () => {
    const onClose = vi.fn();
    render(<EViMobileSheet {...props} isOpen={false} onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('traps Tab inside the open sheet and restores focus to the trigger on close (#247)', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    const trigger = document.createElement('button');
    trigger.setAttribute('data-evi-fab-trigger', 'true');
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender } = render(<EViMobileSheet {...props} isOpen={false} />);
    rerender(<EViMobileSheet {...props} isOpen={true} />);

    const closeBtn = screen.getByRole('button', { name: 'Đóng' });
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    rerender(<EViMobileSheet {...props} isOpen={false} />);
    expect(document.activeElement).toBe(trigger);

    trigger.remove();
    rafSpy.mockRestore();
  });
});
