// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import PlanPage from './page';

vi.mock('@/components/map/Map', () => ({ default: () => <div data-testid="leaflet-map" /> }));
vi.mock('@/components/map/MapboxMap', () => ({ default: () => <div data-testid="mapbox-map" /> }));

function setMobileMatchMedia() {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('PlanPage Wave 7 regressions', () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    window.history.replaceState(null, '', '/plan');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ vehicles: [], stations: [] }), { status: 200 })));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('swipes across all 5 mobile tabs including between Stations and Saved (#223)', () => {
    setMobileMatchMedia();
    render(<PlanPage />);

    const stationsTab = screen.getByRole('tab', { name: 'Trạm sạc' });
    const savedTab = screen.getByRole('tab', { name: 'Đã lưu' });
    fireEvent.click(stationsTab);
    expect(stationsTab).toHaveAttribute('aria-selected', 'true');

    const panel = screen.getByRole('tabpanel');
    fireEvent.touchStart(panel, { touches: [{ clientX: 250, clientY: 120 }] });
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 100, clientY: 120 }] });
    expect(savedTab).toHaveAttribute('aria-selected', 'true');

    const savedPanel = screen.getByRole('tabpanel');
    fireEvent.touchStart(savedPanel, { touches: [{ clientX: 100, clientY: 120 }] });
    fireEvent.touchEnd(savedPanel, { changedTouches: [{ clientX: 250, clientY: 120 }] });
    expect(stationsTab).toHaveAttribute('aria-selected', 'true');
  });

  it('localizes the PlaceAutocomplete GPS button aria-label in Vietnamese (#271)', () => {
    setMobileMatchMedia();
    render(<PlanPage />);
    expect(screen.getByRole('button', { name: 'Dùng vị trí hiện tại' })).toBeInTheDocument();
  });
});
