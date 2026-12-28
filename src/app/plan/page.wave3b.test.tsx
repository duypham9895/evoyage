// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import PlanPage from './page';
import { searchPlaces } from '@/lib/geo/nominatim';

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
vi.mock('@/lib/geo/nominatim', () => ({
  searchPlaces: vi.fn().mockResolvedValue([]),
  reverseGeocode: vi.fn().mockResolvedValue(''),
}));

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
    tripId: 'trip-alt-1',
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
  process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN = 'pk.test_token';
  window.history.replaceState(null, '', `/plan?cv=${encodeURIComponent(CUSTOM_VEHICLE)}`);
});

afterEach(() => {
  cleanup();
  delete process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('plan page Wave 3B (#257, #258, #259, #263, #266, #267)', () => {
  it('enables calculate when loop trip is toggled ON before start is picked (#257)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ vehicles: [] }), { status: 200 })));
    vi.mocked(searchPlaces).mockResolvedValue([
      { placeId: 10, displayName: 'Ho Chi Minh City, Vietnam', lat: 10.7769, lng: 106.7009, type: 'city' },
    ]);

    render(<PlanPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Round trip/i }));

    const startInput = screen.getByRole('combobox', { name: 'Starting point' });
    fireEvent.change(startInput, { target: { value: 'Ho Chi Minh' } });
    const option = await screen.findByRole('option', { name: /Ho Chi Minh/i });
    fireEvent.click(option.querySelector('button') ?? option);

    expect(screen.getByRole('button', { name: 'Calculate route' })).not.toBeDisabled();
  }, 20000);

  it('restores original one-way destination and coordinates when toggling loop trip ON then OFF (#258)', async () => {
    const routeBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/route') {
        routeBodies.push(JSON.parse(init?.body as string));
        return Promise.resolve(new Response(JSON.stringify(makeRouteWithAlt()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }));
      }
      return Promise.resolve(new Response(JSON.stringify({ vehicles: [] }), { status: 200 }));
    }));

    render(<PlanPage />);
    const sampleChip = await screen.findByRole('button', { name: /District 1, HCMC → Da Lat/i });
    fireEvent.click(sampleChip);

    const endInputBefore = screen.getByRole('combobox', { name: 'Destination' }) as HTMLInputElement;
    expect(endInputBefore.value).toBe('Da Lat');

    fireEvent.click(screen.getByRole('button', { name: /Round trip/i }));
    expect(screen.queryByRole('combobox', { name: 'Destination' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Return to District 1, HCMC/i }));
    expect((screen.getByRole('combobox', { name: 'Destination' }) as HTMLInputElement).value).toBe('Da Lat');
    fireEvent.click(screen.getByRole('button', { name: 'Calculate route' }));

    await waitFor(() => expect(routeBodies).toHaveLength(1));
    expect(routeBodies[0].end).toBe('Da Lat');
    expect(routeBodies[0].endLat).toBe(11.9404);
    expect(routeBodies[0].endLng).toBe(108.4583);
  }, 20000);

  it('resolves typed waypoints before calling /api/route and blocks with error when unresolved (#259)', async () => {
    const routeBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/route') {
        routeBodies.push(JSON.parse(init?.body as string));
        return Promise.resolve(new Response(JSON.stringify(makeRouteWithAlt()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }));
      }
      return Promise.resolve(new Response(JSON.stringify({ vehicles: [] }), { status: 200 }));
    }));
    vi.mocked(searchPlaces).mockResolvedValue([]);

    render(<PlanPage />);
    fireEvent.click(await screen.findByRole('button', { name: /District 1, HCMC → Da Lat/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add a stop/i }));

    const wpInput = screen.getByRole('combobox', { name: /Search for a place/i });
    fireEvent.change(wpInput, { target: { value: 'Unknown Place XYZ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calculate route' }));

    await waitFor(() => {
      expect(screen.getByText(/Unknown Place XYZ/)).toBeInTheDocument();
    });
    expect(routeBodies).toHaveLength(0);

    vi.mocked(searchPlaces).mockResolvedValueOnce([
      { placeId: 99, displayName: 'Bao Loc, Lam Dong, Vietnam', lat: 11.54, lng: 107.8, type: 'city' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Calculate route' }));

    await waitFor(() => expect(routeBodies).toHaveLength(1));
    expect(routeBodies[0].waypoints).toEqual([
      { lat: 11.54, lng: 107.8, name: 'Unknown Place XYZ' },
    ]);
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('evoyage-notebook-v1') ?? '[]');
      expect(saved).toHaveLength(1);
      expect(saved[0].waypoints).toEqual([
        { lat: 11.54, lng: 107.8, name: 'Unknown Place XYZ' },
      ]);
    });
  }, 20000);

  it('updates total charging time when selecting a slower alternative station (#263)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => {
      if (url === '/api/route') {
        return Promise.resolve(new Response(JSON.stringify(makeRouteWithAlt()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }));
      }
      return Promise.resolve(new Response(JSON.stringify({ vehicles: [] }), { status: 200 }));
    }));

    render(<PlanPage />);
    fireEvent.click(await screen.findByRole('button', { name: /District 1, HCMC → Da Lat/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Calculate route' }));

    await screen.findByText(/~6h32m incl\. 32m charging/);
    fireEvent.click(screen.getByRole('button', { name: 'Expand details' }));
    fireEvent.click(screen.getByRole('option', { name: /Đa R'Sác/ }));

    await waitFor(() => {
      expect(screen.getByText(/~6h38m incl\. 38m charging/)).toBeInTheDocument();
    });
  }, 20000);

  it('restores saved coordinates from recent trips and blocks legacy entries without coordinates in Mapbox mode (#266, #267)', async () => {
    localStorage.setItem('ev-recent-trips', JSON.stringify([
      {
        start: 'HCMC',
        end: 'Vung Tau',
        startCoords: { lat: 10.7769, lng: 106.7009 },
        endCoords: { lat: 10.346, lng: 107.0843 },
        timestamp: Date.now(),
      },
      {
        start: 'Legacy Start',
        end: 'Legacy End',
        timestamp: Date.now() - 1000,
      },
    ]));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ vehicles: [] }), { status: 200 })));

    const { unmount } = render(<PlanPage />);
    fireEvent.click(await screen.findByRole('button', { name: /^HCMC → Vung Tau$/i }));
    expect(screen.getByRole('button', { name: 'Calculate route' })).not.toBeDisabled();
    unmount();

    render(<PlanPage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Legacy Start → Legacy End$/i }));
    expect(screen.getByRole('button', { name: 'Calculate route' })).toBeDisabled();
    expect(screen.getByText(/Select both locations from the suggestions/i)).toBeInTheDocument();
  }, 20000);
});
