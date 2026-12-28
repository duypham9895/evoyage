// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import NearbyStations from './NearbyStations';
import { AA_NORMAL_TEXT, contrastRatio, textColorToken, tokenHex } from '@/lib/__tests__/wcag-contrast';

// ── Mocks ──

const translations: Record<string, string> = {
  nearby_title: 'Nearby Charging Stations',
  nearby_find: 'Find stations near me',
  nearby_empty_heading: 'Find charging stations near you',
  nearby_empty_use_location: 'Use my location',
  nearby_empty_or_search: 'Or search a location',
  nearby_empty_search_placeholder: 'Search city or address...',
  nearby_gps_denied_redirect: 'Try searching a location instead',
  nearby_searching: 'Searching...',
  nearby_no_results: 'No stations found within {{radius}} km',
  nearby_location_denied: 'Location access denied.',
  nearby_navigate: 'Navigate',
  nearby_radius: 'Search radius',
  nearby_filters: 'Filters',
  nearby_all_speeds: 'Any speed',
  nearby_connector_type: 'Connector',
  nearby_provider: 'Provider',
  nearby_km_away: '{{distance}} km away',
  nearby_ports: '{{count}} ports',
  nearby_results_count: '{{count}} stations found',
  nearby_active: 'Active',
  nearby_busy: 'Busy',
  nearby_inactive: 'Inactive',
  nearby_clear_filters: 'Clear filters',
  nearby_radius_fetch_error: "Couldn't load stations within {{radius}} km.",
  nearby_showing_last_loaded_radius: 'Showing last loaded results within {{radius}} km.',
  plan_calc_timeout_retry: 'Retry',
};

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    locale: 'en',
    t: (key: string, params?: Record<string, string | number>) => {
      let text = translations[key] ?? key;
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          text = text.replace(`{{${k}}}`, String(v));
        }
      }
      return text;
    },
  }),
}));

vi.mock('@/lib/haptics', () => ({
  hapticLight: vi.fn(),
}));

// Mock PlaceAutocomplete
vi.mock('@/components/trip/PlaceAutocomplete', () => ({
  default: ({ placeholder, value, onChange }: { placeholder: string; value: string; onChange: (v: string) => void }) => (
    <input
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      role="combobox"
    />
  ),
}));

// Mock useGeolocation
const mockRequestLocation = vi.fn();
const mockClearError = vi.fn();
let mockGeoState = {
  latitude: null as number | null,
  longitude: null as number | null,
  accuracy: null as number | null,
  loading: false,
  error: null as string | null,
};

vi.mock('@/hooks/useGeolocation', () => ({
  useGeolocation: () => ({
    ...mockGeoState,
    requestLocation: mockRequestLocation,
    clearError: mockClearError,
  }),
}));

// Mock fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

// Mock window.open
const mockWindowOpen = vi.fn();
Object.defineProperty(window, 'open', { value: mockWindowOpen, writable: true });

// ── Test Data ──

const MOCK_STATIONS = [
  {
    id: 'st-1',
    name: 'VinFast Thủ Đức',
    address: '123 Xa lộ Hà Nội, Thủ Đức, TP.HCM',
    province: 'TP.HCM',
    latitude: 10.802,
    longitude: 106.702,
    chargerTypes: ['DC'],
    connectorTypes: ['CCS2', 'CHAdeMO'],
    portCount: 4,
    maxPowerKw: 150,
    stationType: 'public' as const,
    isVinFastOnly: true,
    operatingHours: '24/7',
    provider: 'VinFast',
    chargingStatus: 'active',
    parkingFee: false,
  },
  {
    id: 'st-2',
    name: 'EverCharge Quận 2',
    address: '456 Đường Nguyễn Thị Định, Quận 2, TP.HCM',
    province: 'TP.HCM',
    latitude: 10.805,
    longitude: 106.710,
    chargerTypes: ['DC', 'AC'],
    connectorTypes: ['CCS2', 'Type 2'],
    portCount: 2,
    maxPowerKw: 60,
    stationType: 'public' as const,
    isVinFastOnly: false,
    operatingHours: '6:00 - 22:00',
    provider: 'EverCharge',
    chargingStatus: 'busy',
    parkingFee: true,
  },
];

// ── Tests ──

describe('NearbyStations', () => {
  beforeEach(() => {
    mockGeoState = {
      latitude: null,
      longitude: null,
      accuracy: null,
      loading: false,
      error: null,
    };
    mockFetch.mockReset();
    mockWindowOpen.mockReset();
    mockRequestLocation.mockReset();
    mockClearError.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders empty state heading when no location', () => {
    render(<NearbyStations />);
    expect(screen.getByText('Find charging stations near you')).toBeInTheDocument();
  });

  it('renders active title when location is available', () => {
    mockGeoState = { ...mockGeoState, latitude: 10.8, longitude: 106.7 };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ stations: [] }),
    } as unknown as Response);
    render(<NearbyStations />);
    expect(screen.getByText('Nearby Charging Stations')).toBeInTheDocument();
  });

  it('shows use location button when no location', () => {
    render(<NearbyStations />);
    const button = screen.getByText('Use my location');
    expect(button).toBeInTheDocument();
  });

  it('shows search-by-address in empty state', () => {
    render(<NearbyStations />);
    expect(screen.getByText('Or search a location')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search city or address...')).toBeInTheDocument();
  });

  it('calls requestLocation when use location button is clicked', () => {
    render(<NearbyStations />);
    fireEvent.click(screen.getByText('Use my location'));
    expect(mockRequestLocation).toHaveBeenCalledTimes(1);
  });

  it('shows GPS denied redirect message on geolocation error', () => {
    mockGeoState = { ...mockGeoState, error: 'permission_denied' };
    render(<NearbyStations />);
    expect(screen.getByText('Try searching a location instead')).toBeInTheDocument();
  });

  it('shows loading state while searching', () => {
    mockGeoState = { ...mockGeoState, loading: true };
    render(<NearbyStations />);
    expect(screen.getByText('Searching...')).toBeInTheDocument();
  });

  it('shows error message for geolocation denial', () => {
    mockGeoState = { ...mockGeoState, error: 'permission_denied' };
    render(<NearbyStations />);
    expect(screen.getByText('Location access denied.')).toBeInTheDocument();
  });

  it('renders station list when location is available', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    // Wait for stations to load
    await waitFor(() => {
      expect(screen.getByText('VinFast Thủ Đức')).toBeInTheDocument();
    });

    expect(screen.getByText('EverCharge Quận 2')).toBeInTheDocument();
  });

  it('displays station distance', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      // Distance should appear as "X.X km away"
      const distanceElements = screen.getAllByText(/km away/);
      expect(distanceElements.length).toBeGreaterThan(0);
    });
  });

  it('displays connector type pills', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getAllByText('CCS2').length).toBeGreaterThan(0);
    });
  });

  it('displays provider name', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('VinFast')).toBeInTheDocument();
      expect(screen.getByText('EverCharge')).toBeInTheDocument();
    });
  });

  it('shows persistent "Use my location" button when GPS is already resolved', async () => {
    // Regression: previously the locate-me CTA only rendered in the empty state,
    // so once GPS resolved the user had no visible re-locate control in the panel.
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: [] }),
    });

    render(<NearbyStations />);

    // Button must be visible inside the active panel (not just the empty state).
    const locateButton = await screen.findByText('Use my location');
    expect(locateButton).toBeInTheDocument();
  });

  it('calls onRequestLocation when locate-me button is clicked in active state', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: [] }),
    });
    const onRequestLocation = vi.fn();

    render(<NearbyStations onRequestLocation={onRequestLocation} />);

    const locateButton = await screen.findByText('Use my location');
    fireEvent.click(locateButton);
    expect(onRequestLocation).toHaveBeenCalledTimes(1);
  });

  it('shows radius selector with default 5 km', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: [] }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('2 km')).toBeInTheDocument();
      expect(screen.getByText('5 km')).toBeInTheDocument();
      expect(screen.getByText('10 km')).toBeInTheDocument();
      expect(screen.getByText('25 km')).toBeInTheDocument();
    });
  });

  it('refetches when radius changes', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ stations: [] }),
    });

    render(<NearbyStations />);

    // Wait for the radius selector to render (component leaves loading state).
    const tenKmButton = await screen.findByText('10 km');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    fireEvent.click(tenKmButton);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  it('opens Google Maps on navigate click', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('VinFast Thủ Đức')).toBeInTheDocument();
    });

    const navigateButtons = screen.getAllByText('Navigate');
    fireEvent.click(navigateButtons[0]);

    expect(mockWindowOpen).toHaveBeenCalledWith(
      expect.stringContaining('google.com/maps/dir'),
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('shows no results message when no stations in radius', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: [] }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('No stations found within 5 km')).toBeInTheDocument();
    });
  });

  it('shows filters panel when clicked', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('Filters')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Filters'));

    // Should show connector type and provider filter sections
    await waitFor(() => {
      expect(screen.getByText('Connector')).toBeInTheDocument();
      expect(screen.getByText('Provider')).toBeInTheDocument();
    });
  });

  it('filters by minimum charging speed', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('VinFast Thủ Đức')).toBeInTheDocument();
      expect(screen.getByText('EverCharge Quận 2')).toBeInTheDocument();
    });

    // Open filters
    fireEvent.click(screen.getByText('Filters'));

    // Click 100+ kW filter
    fireEvent.click(screen.getByText('100+ kW'));

    // Only the 150 kW station should remain
    expect(screen.getByText('VinFast Thủ Đức')).toBeInTheDocument();
    expect(screen.queryByText('EverCharge Quận 2')).not.toBeInTheDocument();
  });

  it('displays max power for each station', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('150 kW')).toBeInTheDocument();
      expect(screen.getByText('60 kW')).toBeInTheDocument();
    });
  });

  it('displays port count for each station', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('4 ports')).toBeInTheDocument();
      expect(screen.getByText('2 ports')).toBeInTheDocument();
    });
  });

  it('displays station status', async () => {
    mockGeoState = {
      latitude: 10.800,
      longitude: 106.700,
      accuracy: 50,
      loading: false,
      error: null,
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('Active')).toBeInTheDocument();
      expect(screen.getByText('Busy')).toBeInTheDocument();
    });
  });

  describe('status badge maps the API enum exactly', () => {
    const CENTER = { latitude: 10.800, longitude: 106.700, accuracy: 50, loading: false, error: null };

    async function renderWithStatus(chargingStatus: string | null) {
      mockGeoState = { ...CENTER };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ stations: [{ ...MOCK_STATIONS[0], chargingStatus }] }),
      });
      render(<NearbyStations />);
      await waitFor(() => {
        expect(screen.getByText('VinFast Thủ Đức')).toBeInTheDocument();
      });
    }

    // BUG(p1-nearby-stations-status-and-cap): 'inactive'.includes('active') so INACTIVE renders the green Active badge. See docs/bugs/2026-11-01-p1-nearby-stations-status-and-cap.md
    it('shows INACTIVE stations as Inactive, not Active', async () => {
      await renderWithStatus('INACTIVE');
      expect(screen.queryByText('Active')).not.toBeInTheDocument();
      expect(screen.getByText('Inactive')).toBeInTheDocument();
    });

    // BUG(p1-nearby-stations-status-and-cap): 'unavailable'.includes('available') so UNAVAILABLE renders the green Active badge. See docs/bugs/2026-11-01-p1-nearby-stations-status-and-cap.md
    it('shows UNAVAILABLE stations as Inactive, not Active', async () => {
      await renderWithStatus('UNAVAILABLE');
      expect(screen.queryByText('Active')).not.toBeInTheDocument();
      expect(screen.getByText('Inactive')).toBeInTheDocument();
    });

    // BUG(p1-nearby-stations-status-and-cap): a null status defaults to the green Active badge. See docs/bugs/2026-11-01-p1-nearby-stations-status-and-cap.md
    it('does not claim a station with no status is Active', async () => {
      await renderWithStatus(null);
      expect(screen.queryByText('Active')).not.toBeInTheDocument();
    });

    // Control: the uppercase enum for a working charger must still read Active (passes today).
    it('shows ACTIVE stations as Active', async () => {
      await renderWithStatus('ACTIVE');
      expect(screen.getByText('Active')).toBeInTheDocument();
    });
  });

  // BUG(D5-stations): station information text (address, power, ports, radius label, result count)
  // used --color-muted, 3.30:1 on the surface card. Fixed: text-secondary (DESIGN.md Decisions Log, D5).
  it('renders station information text with at least 4.5:1 contrast on the surface card (WCAG 1.4.3)', async () => {
    mockGeoState = { latitude: 10.800, longitude: 106.700, accuracy: 50, loading: false, error: null };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ stations: MOCK_STATIONS }),
    });

    render(<NearbyStations />);

    await waitFor(() => {
      expect(screen.getByText('150 kW')).toBeInTheDocument();
    });

    const surface = tokenHex('surface');
    const infoElements = [
      screen.getByText('150 kW').parentElement as HTMLElement, // details row: provider, power, ports
      screen.getByText('Thủ Đức, TP.HCM'), // truncated address
      screen.getByText('Search radius'),
      screen.getByText(/stations found/),
    ];
    for (const el of infoElements) {
      const fg = tokenHex(textColorToken(el.className));
      expect(contrastRatio(fg, surface)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
  });

  it('keeps active CHAdeMO filter chip removable after shrinking radius (#249)', async () => {
    mockGeoState = { latitude: 10.800, longitude: 106.700, accuracy: 50, loading: false, error: null };
    const farChademo = {
      ...MOCK_STATIONS[0],
      id: 'st-far',
      name: 'Far CHAdeMO',
      latitude: 10.834, // ~3.8 km north
      longitude: 106.700,
      connectorTypes: ['CHAdeMO'],
    };
    const nearCcs2 = {
      ...MOCK_STATIONS[1],
      id: 'st-near',
      name: 'Near CCS2',
      latitude: 10.805,
      longitude: 106.700,
      connectorTypes: ['CCS2'],
    };
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ stations: [nearCcs2, farChademo] }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ stations: [nearCcs2] }) });

    render(<NearbyStations />);
    await waitFor(() => expect(screen.getByText('Far CHAdeMO')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Filters'));
    fireEvent.click(screen.getByRole('button', { name: 'CHAdeMO' }));
    expect(screen.queryByText('Near CCS2')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '2 km' }));
    await waitFor(() => expect(screen.getByText('No stations found within 2 km')).toBeInTheDocument());

    const chademoChip = screen.getByRole('button', { name: 'CHAdeMO' });
    expect(chademoChip).toBeInTheDocument();
    fireEvent.click(chademoChip);
    expect(await screen.findByText('Near CCS2')).toBeInTheDocument();
  });

  it('shows retry banner and last-loaded radius disclosure when changing radius fails (#250)', async () => {
    mockGeoState = { latitude: 10.800, longitude: 106.700, accuracy: 50, loading: false, error: null };
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ stations: MOCK_STATIONS }) })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ stations: MOCK_STATIONS }) });

    render(<NearbyStations />);
    await waitFor(() => expect(screen.getByText('VinFast Thủ Đức')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '10 km' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load stations within 10 km.");
    expect(screen.getByText('Showing last loaded results within 5 km.')).toBeInTheDocument();
    expect(alert).not.toHaveTextContent('HTTP 503');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('reports filtered stations and loaded radius via onStationsChange (#251)', async () => {
    const onStationsChange = vi.fn();
    mockGeoState = { latitude: 10.800, longitude: 106.700, accuracy: 50, loading: false, error: null };
    const farStation = { ...MOCK_STATIONS[0], id: 'st-far', latitude: 10.834, longitude: 106.700 };
    const nearStation = { ...MOCK_STATIONS[1], id: 'st-near', latitude: 10.805, longitude: 106.700 };
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ stations: [nearStation, farStation] }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ stations: [nearStation] }) });

    render(<NearbyStations onStationsChange={onStationsChange} />);
    await waitFor(() => expect(onStationsChange).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 'st-near' }), expect.objectContaining({ id: 'st-far' })]), 5));

    fireEvent.click(screen.getByRole('button', { name: '2 km' }));
    await waitFor(() => {
      const lastCall = onStationsChange.mock.calls.at(-1);
      expect(lastCall?.[0]).toHaveLength(1);
      expect(lastCall?.[0][0].id).toBe('st-near');
      expect(lastCall?.[1]).toBe(2);
    });
  });
});
