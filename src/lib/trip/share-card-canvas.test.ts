// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  formatShareDuration,
  getShareStopInfo,
  renderShareCardToPngBlob,
} from './share-card-canvas';
import type { TripPlan } from '@/types';

const SAMPLE_PLAN = {
  tripId: 'trip-1',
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
        station: { name: 'Tram Km 45 <chiều đi>', maxPowerKw: 0 },
        estimatedChargeTimeMin: 32,
      },
    },
  ],
} as unknown as TripPlan;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('share-card-canvas', () => {
  it('formats durations and strips raw direction tags from station names', () => {
    expect(formatShareDuration(45, 'en')).toBe('45min');
    expect(formatShareDuration(45, 'vi')).toBe('45 phút');
    expect(formatShareDuration(120, 'en')).toBe('2h');
    expect(formatShareDuration(155, 'vi')).toBe('2h35m');
    expect(getShareStopInfo(SAMPLE_PLAN.chargingStops[0]!)).toEqual({
      name: 'Tram Km 45 (chiều đi)',
      powerKw: 0,
      chargeTimeMin: 32,
    });
  });

  it('draws route details onto a 2400x1260 2D canvas and omits 0kW for unknown specs', async () => {
    const fillText = vi.fn();
    const mockCtx = {
      scale: vi.fn(),
      fillRect: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      measureText: vi.fn(() => ({ width: 50 })),
      fillText,
      textBaseline: 'alphabetic',
      textAlign: 'left',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
    };

    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => mockCtx,
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })),
        } as unknown as HTMLCanvasElement;
      }
      return originalCreateElement(tag);
    });

    const blob = await renderShareCardToPngBlob(SAMPLE_PLAN, 'en');
    expect(blob.type).toBe('image/png');
    const renderedStrings = fillText.mock.calls.map((c) => String(c[0]));
    expect(renderedStrings.some((s) => s.includes('Ho Chi Minh City → Da Lat'))).toBe(true);
    expect(renderedStrings.some((s) => s.includes('300 km'))).toBe(true);
    expect(renderedStrings).toContain('32m');
    expect(renderedStrings.some((s) => s.includes('0kW'))).toBe(false);
    expect(renderedStrings).toContain('evoyage.duypham.me');
  });

  it('rejects cleanly when canvas 2D context is unavailable', async () => {
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        return { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;
      }
      return originalCreateElement(tag);
    });

    await expect(renderShareCardToPngBlob(SAMPLE_PLAN, 'en')).rejects.toThrow(
      'Canvas 2D context unavailable',
    );
  });
});
