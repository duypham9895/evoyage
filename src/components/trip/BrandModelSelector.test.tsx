// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import BrandModelSelector from '@/components/trip/BrandModelSelector';
import vi_dict from '@/locales/vi.json';
import en_dict from '@/locales/en.json';

const mockLocaleState = { current: 'vi' as 'vi' | 'en' };
const dicts = { vi: vi_dict, en: en_dict } as const;

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    locale: mockLocaleState.current,
    toggleLocale: () => {},
    t: (key: string, params?: Record<string, string | number>) => {
      let raw = (dicts[mockLocaleState.current] as Record<string, string>)[key] ?? key;
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          raw = raw.replace(`{{${k}}}`, String(v));
        }
      }
      return raw;
    },
    tBi: (obj: { messageVi: string; messageEn: string }) =>
      mockLocaleState.current === 'vi' ? obj.messageVi : obj.messageEn,
  }),
}));

vi.mock('@/lib/haptics', () => ({
  hapticLight: () => {},
}));

describe('BrandModelSelector — input lock (spec: trip-calc-input-lock §3.1)', () => {
  beforeEach(() => {
    mockLocaleState.current = 'vi';
    // Mock /api/vehicles fetch — return one vehicle so the list renders.
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        vehicles: [
          {
            id: 'vf8',
            brand: 'VinFast',
            model: 'VF8',
            variant: null,
            officialRangeKm: 420,
            batteryCapacityKwh: 87.7,
            bodyType: 'SUV',
          },
        ],
      }),
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders all controls disabled when disabled=true', async () => {
    const onSelect = vi.fn();
    const onCustomCarClick = vi.fn();
    render(
      <BrandModelSelector
        selectedVehicle={null}
        onSelect={onSelect}
        onCustomCarClick={onCustomCarClick}
        disabled
      />,
    );

    // Tab switcher buttons (Vietnam / All EVs) — present immediately
    const vnTab = screen.getByRole('button', { name: /Xe tại VN|Vietnam/i });
    expect(vnTab).toBeDisabled();

    // Search input — disabled
    const searchInput = screen.getByPlaceholderText(/.+/);
    expect(searchInput).toBeDisabled();

    // Custom-car button — disabled
    await waitFor(() => {
      const customBtn = screen.getByText(/Thêm xe khác|Add unlisted vehicle/i);
      expect(customBtn).toBeDisabled();
    });

    // Vehicle list buttons — should also be disabled once loaded
    await waitFor(() => {
      const vehicleBtn = screen.getByText('VF8');
      expect(vehicleBtn.closest('button')).toBeDisabled();
    });
  });

  it('does not call onSelect when a disabled vehicle button is clicked', async () => {
    const onSelect = vi.fn();
    const onCustomCarClick = vi.fn();
    render(
      <BrandModelSelector
        selectedVehicle={null}
        onSelect={onSelect}
        onCustomCarClick={onCustomCarClick}
        disabled
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('VF8')).toBeInTheDocument();
    });

    const vehicleBtn = screen.getByText('VF8').closest('button');
    fireEvent.click(vehicleBtn!);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('renders controls enabled when disabled prop is omitted', async () => {
    render(
      <BrandModelSelector
        selectedVehicle={null}
        onSelect={vi.fn()}
        onCustomCarClick={vi.fn()}
      />,
    );

    const vnTab = screen.getByRole('button', { name: /Xe tại VN|Vietnam/i });
    expect(vnTab).not.toBeDisabled();
  });

  it('shows active custom vehicle summary with VinFast warning when customVehicle is selected (#227)', async () => {
    render(
      <BrandModelSelector
        selectedVehicle={null}
        customVehicle={{
          brand: 'TestCar',
          model: 'Q1',
          batteryCapacityKwh: 64,
          officialRangeKm: 420,
        }}
        onSelect={vi.fn()}
        onCustomCarClick={vi.fn()}
      />,
    );

    expect(screen.getByText('TestCar Q1')).toBeInTheDocument();
    expect(screen.getByText(/64 kWh/)).toBeInTheDocument();
    expect(screen.getByText(/420 km/)).toBeInTheDocument();
    expect(screen.getByText(vi_dict.vinfast_warning)).toBeInTheDocument();
  });

  it('ignores slow earlier search responses so stale results never overwrite newer ones (#230)', async () => {
    let resolveVf5: ((res: Response) => void) | undefined;
    const vf8Payload = {
      vehicles: [{ id: 'vf8-plus', brand: 'VinFast', model: 'VF 8', variant: 'Plus', officialRangeKm: 447, batteryCapacityKwh: 87.7, bodyType: 'SUV' }],
    };
    const vf5Payload = {
      vehicles: [{ id: 'vf5-plus', brand: 'VinFast', model: 'VF 5', variant: 'Plus', officialRangeKm: 326, batteryCapacityKwh: 37.2, bodyType: 'SUV' }],
    };

    global.fetch = vi.fn().mockImplementation((input: string | URL) => {
      const url = String(input);
      if (url.includes('q=VF+5') || url.includes('q=VF%205')) {
        return new Promise<Response>((resolve) => {
          resolveVf5 = resolve;
        });
      }
      if (url.includes('q=VF+8') || url.includes('q=VF%208')) {
        return Promise.resolve({
          ok: true,
          json: async () => vf8Payload,
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ vehicles: [] }),
      } as unknown as Response);
    }) as unknown as typeof fetch;

    render(
      <BrandModelSelector
        selectedVehicle={null}
        onSelect={vi.fn()}
        onCustomCarClick={vi.fn()}
      />,
    );

    const searchInput = screen.getByPlaceholderText(vi_dict.search_vehicles);
    fireEvent.change(searchInput, { target: { value: 'VF 5' } });
    await waitFor(() => expect(resolveVf5).toBeDefined());

    fireEvent.change(searchInput, { target: { value: 'VF 8' } });
    await waitFor(() => expect(screen.getByText('VF 8 Plus')).toBeInTheDocument());

    resolveVf5!({
      ok: true,
      json: async () => vf5Payload,
    } as unknown as Response);

    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByText('VF 8 Plus')).toBeInTheDocument();
    expect(screen.queryByText('VF 5 Plus')).not.toBeInTheDocument();
  });

  it('shows rate-limit message with retry countdown and allows retrying without losing search text (#231)', async () => {
    let calls = 0;
    global.fetch = vi.fn().mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'Retry-After': '30' }),
          json: async () => ({ error: 'Too many requests', retryAfter: 30 }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          vehicles: [{ id: 'vf8-plus', brand: 'VinFast', model: 'VF 8', variant: 'Plus', officialRangeKm: 447, batteryCapacityKwh: 87.7, bodyType: 'SUV' }],
        }),
      };
    }) as unknown as typeof fetch;

    render(
      <BrandModelSelector
        selectedVehicle={null}
        onSelect={vi.fn()}
        onCustomCarClick={vi.fn()}
      />,
    );

    const searchInput = screen.getByPlaceholderText(vi_dict.search_vehicles);
    fireEvent.change(searchInput, { target: { value: 'VF 8' } });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('30');
    expect(screen.queryByText(vi_dict.no_vehicles_found)).not.toBeInTheDocument();
    expect(searchInput).toHaveValue('VF 8');

    fireEvent.click(screen.getByRole('button', { name: vi_dict.plan_calc_timeout_retry }));
    await waitFor(() => expect(screen.getByText('VF 8 Plus')).toBeInTheDocument());
  });
});
