// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import PlanPage from './page';

vi.mock('next/dynamic', () => ({
  default: (loader: () => Promise<{ default: unknown }>) => {
    let Component: React.ComponentType<Record<string, unknown>> | null = null;
    loader().then((mod) => { Component = mod.default as React.ComponentType<Record<string, unknown>>; });
    return function DynamicMock(props: Record<string, unknown>) {
      if (!Component) return null;
      return <Component {...props} />;
    };
  },
}));

vi.mock('@/components/map/Map', () => ({ default: () => <div data-testid="mock-leaflet-map" /> }));
vi.mock('@/components/map/MapboxMap', () => ({ default: () => <div data-testid="mock-mapbox-map" /> }));
vi.mock('@/components/map/MapLocateButton', () => ({ default: () => null }));
vi.mock('@/components/EVi', () => ({ default: () => null }));
vi.mock('@/components/trip/EViFab', () => ({ default: () => null }));
vi.mock('@/components/trip/EViMobileSheet', () => ({ default: () => null }));
vi.mock('@/components/trip/EViNudge', () => ({ default: () => null }));
vi.mock('@/components/feedback/FeedbackFAB', () => ({ default: () => null }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,') } }));

const CUSTOM_VEHICLE = JSON.stringify({
  brand: 'VinFast',
  model: 'VF 8',
  batteryCapacityKwh: 87.7,
  officialRangeKm: 471,
});

function makeStation(id: string, name: string, maxPowerKw: number) {
  return {
    id,
    name,
    address: 'Bao Loc, Lam Dong',
    province: 'Lam Dong',
    latitude: 11.54,
    longitude: 107.8,
    chargerTypes: '["DC"]',
    connectorTypes: '["CCS2"]',
    portCount: 4,
    maxPowerKw,
    stationType: 'PUBLIC',
    isVinFastOnly: true,
    operatingHours: '24/7',
    provider: 'VinFast',
  };
}

function makeRouteWithAlt() {
  return {
    tripId: 'trip-w4',
    startAddress: 'Ho Chi Minh City',
    endAddress: 'Da Lat',
    startCoord: { lat: 10.7769, lng: 106.7009 },
    endCoord: { lat: 11.9404, lng: 108.4583 },
    polyline: 'poly',
    totalDistanceKm: 300,
    totalDurationMin: 360,
    totalChargingTimeMin: 32,
    arrivalBatteryPercent: 40,
    warnings: [],
    batterySegments: [{ startBatteryPercent: 80, endBatteryPercent: 22, distanceKm: 180 }],
    chargingStops: [
      {
        selected: {
          station: makeStation('st-1', 'VinFast - Bao Loc', 150),
          detourDriveTimeSec: 300,
          estimatedChargeTimeMin: 32,
          totalStopTimeMin: 37,
          rank: 'best',
          score: 37,
        },
        alternatives: [
          {
            station: makeStation('st-2', "EverCharge - Đa R'Sác", 60),
            detourDriveTimeSec: 300,
            estimatedChargeTimeMin: 38,
            totalStopTimeMin: 43,
            rank: 'ok',
            score: 43,
          },
        ],
        distanceAlongRouteKm: 180,
        batteryPercentAtArrival: 22,
        batteryPercentAfterCharge: 80,
      },
    ],
  };
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.setItem('ev-desktop-tab', 'planTrip');
  localStorage.setItem('evoyage-locale', 'en');
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('plan page Wave 4 (#254, #255, #256, #265)', () => {
  it('preserves sender default rsf=0.8 over recipient localStorage when opening a shared link (#255)', async () => {
    localStorage.setItem('ev-planner-rsf', '0.65');
    const routeBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/route') {
        routeBodies.push(JSON.parse(init?.body as string));
        return Promise.resolve(new Response(JSON.stringify(makeRouteWithAlt()), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ vehicles: [] }), { status: 200 }));
    }));

    window.history.replaceState(
      null,
      '',
      `/plan?start=HCMC&end=Da%20Lat&slat=10.7769&slng=106.7009&elat=11.9404&elng=108.4583&cv=${encodeURIComponent(CUSTOM_VEHICLE)}`,
    );

    render(<PlanPage />);
    await waitFor(() => expect(routeBodies).toHaveLength(1));
    expect(routeBodies[0].rangeSafetyFactor).toBe(0.8);
  }, 20000);

  it('restores valid future departAt and flags expired departAt without auto-planning (#256)', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const routeBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/route') {
        routeBodies.push(JSON.parse(init?.body as string));
        return Promise.resolve(new Response(JSON.stringify(makeRouteWithAlt()), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ vehicles: [] }), { status: 200 }));
    }));

    window.history.replaceState(
      null,
      '',
      `/plan?start=HCMC&end=Da%20Lat&slat=10.7769&slng=106.7009&elat=11.9404&elng=108.4583&dep=${encodeURIComponent(tomorrow)}&cv=${encodeURIComponent(CUSTOM_VEHICLE)}`,
    );

    const { unmount } = render(<PlanPage />);
    await waitFor(() => expect(routeBodies).toHaveLength(1));
    expect(routeBodies[0].departAt).toBe(tomorrow);
    unmount();

    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    window.history.replaceState(
      null,
      '',
      `/plan?start=HCMC&end=Da%20Lat&slat=10.7769&slng=106.7009&elat=11.9404&elng=108.4583&dep=${encodeURIComponent(yesterday)}&cv=${encodeURIComponent(CUSTOM_VEHICLE)}`,
    );

    render(<PlanPage />);
    expect(await screen.findByText(/departure time in this shared link has passed/i)).toBeInTheDocument();
    expect(routeBodies).toHaveLength(1);
  }, 20000);

  it('re-applies altStops from shared link and shares the planned trip snapshot instead of unsubmitted edits (#254, #265)', async () => {
    const shortUrlPayloads: string[] = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/route') {
        return Promise.resolve(new Response(JSON.stringify(makeRouteWithAlt()), { status: 200 }));
      }
      if (url === '/api/short-url') {
        shortUrlPayloads.push(JSON.parse(init?.body as string).params as string);
        return Promise.resolve(new Response(JSON.stringify({ url: 'https://evoyage.duypham.me/s/AbC1234' }), { status: 201 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ vehicles: [] }), { status: 200 }));
    }));

    window.history.replaceState(
      null,
      '',
      `/plan?start=HCMC&end=Da%20Lat&slat=10.7769&slng=106.7009&elat=11.9404&elng=108.4583&alts=0:st-2&cv=${encodeURIComponent(CUSTOM_VEHICLE)}`,
    );

    render(<PlanPage />);
    await waitFor(() => expect(screen.getByText(/~6h38m incl\. 38m charging/)).toBeInTheDocument());

    // Edit destination input without re-calculating
    const destInput = screen.getByRole('combobox', { name: 'Destination' });
    fireEvent.change(destInput, { target: { value: 'Hanoi' } });

    // Share link must still point at Da Lat + alts=0:st-2
    fireEvent.click(await screen.findByRole('button', { name: 'Share trip' }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }));

    await waitFor(() => expect(shortUrlPayloads).toHaveLength(1));
    const shared = new URLSearchParams(shortUrlPayloads[0]!);
    expect(shared.get('end')).toBe('Da Lat');
    expect(shared.get('alts')).toBe('0:st-2');
    expect(shared.get('end')).not.toBe('Hanoi');
  }, 20000);

  it('switches desktop default eVi tab to planTrip when showing expired departAt and clears stale altStops on route change (#256, #265)', async () => {
    localStorage.removeItem('ev-desktop-tab');
    const routeBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/route') {
        routeBodies.push(JSON.parse(init?.body as string));
        return Promise.resolve(new Response(JSON.stringify(makeRouteWithAlt()), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ vehicles: [] }), { status: 200 }));
    }));

    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    window.history.replaceState(
      null,
      '',
      `/plan?start=HCMC&end=Da%20Lat&slat=10.7769&slng=106.7009&elat=11.9404&elng=108.4583&alts=0:st-missing&dep=${encodeURIComponent(yesterday)}&cv=${encodeURIComponent(CUSTOM_VEHICLE)}`,
    );

    render(<PlanPage />);
    expect(await screen.findByText(/departure time in this shared link has passed/i)).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Destination' }), { target: { value: 'Da Lat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calculate route' }));
    await waitFor(() => expect(routeBodies).toHaveLength(1));
    expect(screen.queryByText(/no longer available on the current route/i)).not.toBeInTheDocument();
  }, 20000);
});
