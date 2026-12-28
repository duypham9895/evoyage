// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import FeedbackFAB from './FeedbackFAB';

// Mock dependencies
vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    t: (key: string) => key === 'feedback_title' ? 'Feedback' : key,
  }),
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false, // desktop by default
}));

vi.mock('@/lib/haptics', () => ({
  hapticLight: vi.fn(),
}));

// Mock next/dynamic to just return the component directly
vi.mock('next/dynamic', () => ({
  default: (loader: () => Promise<{ default: unknown }>) => {
    let Component: React.ComponentType<Record<string, unknown>> | null = null;
    loader().then((mod) => { Component = mod.default as React.ComponentType<Record<string, unknown>>; });
    // Return a wrapper that renders the loaded component
    return function DynamicMock(props: Record<string, unknown>) {
      if (!Component) return null;
      return <Component {...props} />;
    };
  },
}));

// Mock FeedbackModal
vi.mock('./FeedbackModal', () => ({
  default: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => (
    isOpen ? <div data-testid="feedback-modal"><button onClick={onClose}>Close</button></div> : null
  ),
}));

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

describe('FeedbackFAB', () => {
  beforeEach(() => {
    localStorage.clear();
    setViewport(1440, 900);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // T22: Renders with CSS default position (no inline style until drag)
  it('T22: renders at default position on mount', () => {
    render(<FeedbackFAB />);
    const button = screen.getByRole('button', { name: /feedback/i });
    expect(button).toBeDefined();
    // Default: CSS handles positioning, no inline style for position
    expect(button.className).toContain('fixed');
    expect(button.className).toContain('z-[800]');
  });

  // T23: Click opens modal
  it('T23: click (no drag) opens feedback modal', () => {
    render(<FeedbackFAB />);
    const button = screen.getByRole('button', { name: /feedback/i });

    fireEvent.click(button);

    expect(screen.getByTestId('feedback-modal')).toBeDefined();
  });

  it('T25: hides floating button while modal is open and notifies onOpenChange (#235)', () => {
    const onOpenChange = vi.fn();
    render(<FeedbackFAB onOpenChange={onOpenChange} />);
    const button = screen.getByRole('button', { name: /feedback/i });

    // Open modal
    fireEvent.click(button);
    expect(screen.getByTestId('feedback-modal')).toBeDefined();
    expect(screen.queryByRole('button', { name: /feedback/i })).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    // Close modal
    fireEvent.click(screen.getByText('Close'));
    expect(screen.queryByTestId('feedback-modal')).toBeNull();
    expect(screen.getByRole('button', { name: /feedback/i })).toBeDefined();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  // T26: aria-label is present
  it('T26: aria-label is set to feedback title', () => {
    render(<FeedbackFAB />);
    const button = screen.getByRole('button', { name: /feedback/i });
    expect(button.getAttribute('aria-label')).toBe('Feedback');
  });

  // T27: Pulse animation works
  it('T27: pulse animation shows on first visit', () => {
    render(<FeedbackFAB />);
    const button = screen.getByRole('button', { name: /feedback/i });
    // Pulse should be active since evoyage-feedback-seen is not set
    expect(button.className).toContain('animate-');
  });

  // T28: stationContext prop passes through
  it('T28: stationContext prop is accepted without error', () => {
    const ctx = { stationId: 'station-1', stationName: 'Test Station' };
    expect(() => render(<FeedbackFAB stationContext={ctx} />)).not.toThrow();
  });

  // T24: drag support class present
  it('T24: button has touch-none class for drag support', () => {
    render(<FeedbackFAB />);
    const button = screen.getByRole('button', { name: /feedback/i });
    expect(button.className).toContain('touch-none');
  });

  // P05-fab-cover: hidden while the mobile sheet is at full snap
  it('does not render the button when hidden', () => {
    render(<FeedbackFAB hidden />);
    expect(screen.queryByRole('button', { name: /feedback/i })).toBeNull();
  });

  it('still opens the modal from the evoyage:open-feedback event while hidden', () => {
    render(<FeedbackFAB hidden />);
    act(() => {
      window.dispatchEvent(new Event('evoyage:open-feedback'));
    });
    expect(screen.getByTestId('feedback-modal')).toBeDefined();
  });

  it('does not open modal when click fires immediately after a drag', () => {
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
    render(<FeedbackFAB />);
    const button = screen.getByRole('button', { name: /feedback/i });

    fireEvent.pointerDown(button, { pointerId: 1, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(button, { pointerId: 1, clientX: 120, clientY: 200 });
    fireEvent.pointerUp(button, { pointerId: 1, clientX: 120, clientY: 200 });
    fireEvent.click(button);

    expect(screen.queryByTestId('feedback-modal')).toBeNull();
  });

  // T29: dragging FAB to a Y that would cover MapLocateButton snaps it above
  it('T29: snap-to-right pushes FAB above MapLocateButton zone on desktop', () => {
    // jsdom lacks setPointerCapture; stub it on every element to avoid TypeError
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();

    const VH = 900;
    const VW = 1440;
    setViewport(VW, VH);

    render(<FeedbackFAB />);
    const button = screen.getByRole('button', { name: /feedback/i });

    // Default CSS position has zero rect in jsdom — start drag from a known origin
    const startX = 100;
    const startY = 100;
    // Target Y inside the MapLocateButton zone: bottom-20 = 80px from bottom,
    // so locate occupies y ∈ [VH-124, VH-80]. Pick mid-zone Y = 786.
    const targetY = VH - 100; // 800 — clearly inside locate zone
    const targetX = VW - 30;  // right side, will snap to right edge

    fireEvent.pointerDown(button, { pointerId: 1, clientX: startX, clientY: startY });
    fireEvent.pointerMove(button, { pointerId: 1, clientX: targetX, clientY: targetY });
    fireEvent.pointerUp(button, { pointerId: 1, clientX: targetX, clientY: targetY });

    // Wait one rAF tick — snapToEdge defers state via requestAnimationFrame
    return new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        const saved = JSON.parse(localStorage.getItem('evoyage-fab-position') || 'null');
        expect(saved).not.toBeNull();
        expect(saved.edge).toBe('right');
        // Locate zone bottom = VH - 80 = 820. FAB top must be above locate top (VH-124=776) minus gap.
        // Expected snapY = clamp(776 - 20 - 44) = 712
        expect(saved.y).toBeLessThanOrEqual(776 - 20 - 44 + 1);
        resolve();
      });
    });
  });
});
