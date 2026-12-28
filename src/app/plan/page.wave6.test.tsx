// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import PlanPage from './page';

vi.mock('@/components/map/Map', () => ({ default: () => <div data-testid="leaflet-map" /> }));
vi.mock('@/components/map/MapboxMap', () => ({ default: () => <div data-testid="mapbox-map" /> }));

function setMobileMatchMedia(isMobile: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: isMobile ? query.includes('max-width') : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('PlanPage Wave 6 regressions', () => {
  beforeEach(() => {
    localStorage.clear();
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    window.history.replaceState(null, '', '/plan');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('aborts notebook re-plan instead of falling back to the form vehicle on 503 (#252)', async () => {
    setMobileMatchMedia(false);
    localStorage.setItem('ev-desktop-tab', 'notebook');
    localStorage.setItem('evoyage-notebook-v1', JSON.stringify([{
      id: 'trip-vf8',
      savedAt: '2026-12-14T00:00:00.000Z',
      lastViewedAt: '2026-12-14T00:00:00.000Z',
      pinned: false,
      start: 'TP.HCM',
      end: 'Đà Lạt',
      startCoords: { lat: 10.77, lng: 106.7 },
      endCoords: { lat: 11.94, lng: 108.45 },
      waypoints: [],
      isLoopTrip: false,
      vehicleId: 'vf8-plus',
      vehicleName: 'VinFast VF 8 Plus',
      customVehicle: null,
      currentBattery: 80,
      minArrival: 15,
      rangeSafetyFactor: 0.8,
      departAt: null,
      dismissedPrecautionaryStops: [],
    }]));

    const routeCalls: string[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/route')) {
        routeCalls.push(url);
        return new Response('{}', { status: 200 });
      }
      if (url.includes('/api/vehicles?id=vf8-plus')) {
        return new Response(JSON.stringify({ error: 'Unavailable' }), { status: 503 });
      }
      return new Response(JSON.stringify({ vehicles: [] }), { status: 200 });
    }));

    render(<PlanPage />);
    const openBtn = await screen.findByRole('button', { name: 'Mở lại' });
    fireEvent.click(openBtn);

    expect(await screen.findByText(/Không tải được thông tin xe VinFast VF 8 Plus/)).toBeInTheDocument();
    expect(routeCalls).toHaveLength(0);
  });

  it('aborts notebook re-plan on confirmed 404 even when selectedVehicle already matches (#252)', async () => {
    setMobileMatchMedia(false);
    localStorage.setItem('ev-desktop-tab', 'notebook');
    localStorage.setItem('evoyage-notebook-v1', JSON.stringify([{
      id: 'trip-vf8-404',
      savedAt: '2026-12-14T00:00:00.000Z',
      lastViewedAt: '2026-12-14T00:00:00.000Z',
      pinned: false,
      start: 'TP.HCM',
      end: 'Đà Lạt',
      startCoords: { lat: 10.77, lng: 106.7 },
      endCoords: { lat: 11.94, lng: 108.45 },
      waypoints: [],
      isLoopTrip: false,
      vehicleId: 'vf8-plus',
      vehicleName: 'VinFast VF 8 Plus',
      customVehicle: null,
      currentBattery: 80,
      minArrival: 15,
      rangeSafetyFactor: 0.8,
      departAt: null,
      dismissedPrecautionaryStops: [],
    }]));

    const routeCalls: string[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/route')) {
        routeCalls.push(url);
        return new Response('{}', { status: 200 });
      }
      if (url.includes('/api/vehicles?id=vf8-plus')) {
        return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
      }
      return new Response(JSON.stringify({ vehicles: [] }), { status: 200 });
    }));

    render(<PlanPage />);
    const openBtn = await screen.findByRole('button', { name: 'Mở lại' });
    fireEvent.click(openBtn);

    expect(await screen.findByText(/Xe không còn trong eVoyage/)).toBeInTheDocument();
    expect(routeCalls).toHaveLength(0);
  });

  it('requests geolocation only once on mobile Stations tab after denial (#248)', async () => {
    vi.useFakeTimers();
    setMobileMatchMedia(true);
    const getCurrentPosition = vi.fn((_ok: PositionCallback, err?: PositionErrorCallback) => {
      err?.({ code: 1, message: 'denied', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ vehicles: [], stations: [] }), { status: 200 })));

    render(<PlanPage />);
    fireEvent.click(screen.getByRole('tab', { name: /Trạm sạc/i }));

    await act(async () => {
      vi.advanceTimersByTime(2_500);
    });
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  });
});
