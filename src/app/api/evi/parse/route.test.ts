import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { MinimaxTripExtractionResult } from '@/lib/evi/types';

// ── Mocks ──

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 }),
  getClientIp: vi.fn().mockReturnValue('127.0.0.1'),
  eviLimiter: null,
}));

vi.mock('@/lib/evi/minimax-client', () => ({
  parseTrip: vi.fn(),
}));

vi.mock('@/lib/geo/nominatim', () => ({
  searchPlaces: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    eVVehicle: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock('@/lib/vietnam-models', () => ({
  VIETNAM_MODELS: [
    { id: 'vf8-plus', brand: 'VinFast', model: 'VF 8', variant: 'Plus', batteryCapacityKwh: 87.7, officialRangeKm: 471, availableInVietnam: true },
    { id: 'vf5-plus', brand: 'VinFast', model: 'VF 5', variant: 'Plus', batteryCapacityKwh: 37.23, officialRangeKm: 326, availableInVietnam: true },
  ],
}));

const MOCK_VF8 = {
  id: 'vf8-plus',
  brand: 'VinFast',
  model: 'VF 8',
  variant: 'Plus',
  batteryCapacityKwh: 87.7,
  officialRangeKm: 471,
  availableInVietnam: true,
};

const MOCK_VF5 = {
  id: 'vf5-plus',
  brand: 'VinFast',
  model: 'VF 5',
  variant: 'Plus',
  batteryCapacityKwh: 37.23,
  officialRangeKm: 326,
  availableInVietnam: true,
};

// ── Imports (after mocks) ──

import { POST } from './route';
import { parseTrip } from '@/lib/evi/minimax-client';
import { searchPlaces } from '@/lib/geo/nominatim';
import { checkRateLimit } from '@/lib/rate-limit';
import { prisma } from '@/lib/prisma';

const mockParseTrip = vi.mocked(parseTrip);
const mockSearchPlaces = vi.mocked(searchPlaces);
const mockCheckRateLimit = vi.mocked(checkRateLimit);
const mockFindMany = vi.mocked(prisma.eVVehicle.findMany);

// ── Helpers ──

function createRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost:3000/api/evi/parse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function baseTripExtraction(overrides: Partial<MinimaxTripExtractionResult> = {}): MinimaxTripExtractionResult {
  return {
    startLocation: null,
    endLocation: null,
    vehicleBrand: null,
    vehicleModel: null,
    currentBatteryPercent: null,
    isTripRequest: true,
    isStationSearch: false,
    stationSearchParams: null,
    isOutsideVietnam: false,
    missingFields: [],
    followUpQuestion: null,
    confidence: 0.9,
    ...overrides,
  };
}

// ── Tests ──

describe('POST /api/evi/parse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
    mockSearchPlaces.mockResolvedValue([]);
    mockFindMany.mockResolvedValue([]);
  });

  it('returns complete trip for a one-shot parse', { timeout: 15000 }, async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
      currentBatteryPercent: 85,
    }));

    mockSearchPlaces.mockResolvedValue([
      { placeId: 1, displayName: 'Đà Lạt, Lâm Đồng', lat: 11.94, lng: 108.45, type: 'city' },
    ]);

    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Đi Đà Lạt, VF8, pin 85%',
      history: [],
      userLocation: { lat: 10.77, lng: 106.70 },
    }));

    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.isComplete).toBe(true);
    expect(data.tripParams.endLat).toBe(11.94);
    expect(data.tripParams.endLng).toBe(108.45);
    expect(data.tripParams.vehicleData).toBeTruthy();
    expect(data.tripParams.vehicleName).toContain('VF 8');
    expect(data.tripParams.currentBattery).toBe(85);
    expect(data.error).toBeNull();
  });

  it('bounds the reverse-geocode request and still answers when it aborts', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      startLocation: null,
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
    }));
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const originalFetch = global.fetch;
    const fetchMock = vi.fn().mockRejectedValue(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const res = await POST(createRequest({
        message: 'Đi Đà Lạt bằng VF8',
        history: [],
        userLocation: { lat: 10.77, lng: 106.70 },
      }));

      // Nominatim is free and throttled; an untimed reverse geocode can stall
      // the whole 60s budget and turn the main eVi flow into a gateway error.
      expect(fetchMock).toHaveBeenCalledOnce();
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      expect(init.signal).toBeInstanceOf(AbortSignal);

      // The driver still gets a usable answer — coordinates from geolocation,
      // just without the readable address.
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.tripParams.startLat).toBe(10.77);
      expect(data.tripParams.startLng).toBe(106.70);
      expect(data.tripParams.start).toBeNull();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('returns vehicle_pick follow-up when vehicle is missing and multiple matches', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: null,
      missingFields: ['vehicle'],
      followUpQuestion: 'Bạn đi xe gì?',
    }));

    // DB returns multiple vehicles
    mockFindMany.mockResolvedValue([MOCK_VF8 as never, MOCK_VF5 as never]);

    const res = await POST(createRequest({
      message: 'Đi Đà Lạt bằng VinFast',
      history: [],
      userLocation: { lat: 10.77, lng: 106.70 },
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.followUpType).toBe('vehicle_pick');
    expect(data.suggestedOptions.length).toBeGreaterThan(0);
    expect(data.suggestedOptions[0]).toHaveProperty('label');
    expect(data.suggestedOptions[0]).toHaveProperty('vehicleId');
  });

  it('returns default vehicle_pick options when vehicle is missing with no brand or model', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: 'Đà Lạt',
      vehicleBrand: null,
      vehicleModel: null,
      missingFields: ['vehicle'],
      followUpQuestion: 'Bạn đang lái xe điện dòng nào vậy?',
    }));

    const res = await POST(createRequest({
      message: 'Kế hoạch đi Đà Lạt ngày mai',
      history: [],
      userLocation: { lat: 10.77, lng: 106.70 },
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.followUpType).toBe('vehicle_pick');
    expect(data.followUpQuestion).toBe('Bạn đang lái xe điện dòng nào vậy?');
    expect(data.suggestedOptions).toEqual([
      { label: 'VinFast VF 8 Plus', vehicleId: 'vf8-plus' },
      { label: 'VinFast VF 5 Plus', vehicleId: 'vf5-plus' },
    ]);
  });

  it('returns location_input follow-up when start location is missing and no userLocation', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      startLocation: null,
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
      missingFields: ['start_location'],
      followUpQuestion: 'Bạn xuất phát từ đâu?',
    }));

    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Đi Đà Lạt bằng VF8',
      history: [],
      userLocation: null,
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.followUpType).toBe('location_input');
    expect(data.followUpQuestion).toBe('Bạn xuất phát từ đâu?');
  });

  it('uses GPS start for exact current-location follow-up without calling the LLM', async () => {
    mockSearchPlaces.mockResolvedValue([
      {
        placeId: 1,
        displayName: 'Thành phố Đà Lạt, Lâm Đồng, Việt Nam',
        lat: 11.9404,
        lng: 108.4583,
        type: 'city',
      },
    ]);

    const res = await POST(createRequest({
      message: 'từ vị trí hiện tại',
      history: [
        { role: 'user', content: 'Kế hoạch đi Đà Lạt ngày mai' },
        { role: 'assistant', content: 'Bạn muốn xuất phát từ đâu ạ?' },
      ],
      userLocation: { lat: 10.804067355, lng: 106.7142873 },
      previousVehicleId: null,
      accumulatedParams: {
        start: null,
        end: 'Thành phố Đà Lạt, Phường Xuân Trường - Đà Lạt, Tỉnh Lâm Đồng, Việt Nam',
        vehicleBrand: null,
        vehicleModel: null,
        currentBattery: 80,
      },
    }));

    expect(res.status).toBe(200);
    const data = await res.json();

    expect(mockParseTrip).not.toHaveBeenCalled();
    expect(data.error).toBeNull();
    expect(data.followUpType).toBe('vehicle_pick');
    expect(data.suggestedOptions.length).toBeGreaterThan(0);
    expect(data.tripParams.startSource).toBe('geolocation');
    expect(data.tripParams.startLat).toBe(10.804067355);
    expect(data.tripParams.startLng).toBe(106.7142873);
    expect(data.tripParams.end).toBe('Thành phố Đà Lạt, Lâm Đồng, Việt Nam');
    expect(data.tripParams.currentBattery).toBe(80);
  });

  it.each(['ở đây', 'current location', 'here'])('uses GPS start for current-location phrase %s', async (message) => {
    const res = await POST(createRequest({
      message,
      history: [
        { role: 'user', content: 'Plan a trip to Đà Lạt tomorrow' },
        { role: 'assistant', content: 'Where are you starting from?' },
      ],
      userLocation: { lat: 10.804067355, lng: 106.7142873 },
      accumulatedParams: {
        start: null,
        end: 'Đà Lạt',
        vehicleBrand: null,
        vehicleModel: null,
        currentBattery: 75,
      },
    }));

    const data = await res.json();

    expect(mockParseTrip).not.toHaveBeenCalled();
    expect(data.tripParams.startSource).toBe('geolocation');
    expect(data.tripParams.end).toBe('Đà Lạt');
    expect(data.tripParams.currentBattery).toBe(75);
  });

  it('keeps the LLM path for current-location text when userLocation is missing', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      startLocation: null,
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
      missingFields: ['start_location'],
      followUpQuestion: 'Bạn xuất phát từ đâu?',
    }));
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'từ vị trí hiện tại',
      history: [],
      userLocation: null,
      accumulatedParams: {
        start: null,
        end: 'Đà Lạt',
        vehicleBrand: null,
        vehicleModel: null,
        currentBattery: 80,
      },
    }));

    const data = await res.json();

    expect(mockParseTrip).toHaveBeenCalledOnce();
    expect(data.followUpType).toBe('location_input');
  });

  it('keeps the LLM path for current-location text when accumulated destination is missing', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      startLocation: null,
      endLocation: 'Đà Lạt',
      missingFields: ['vehicle'],
      followUpQuestion: 'Bạn đang lái xe điện gì?',
    }));

    const res = await POST(createRequest({
      message: 'current location',
      history: [],
      userLocation: { lat: 10.804067355, lng: 106.7142873 },
      accumulatedParams: {
        start: null,
        end: null,
        vehicleBrand: null,
        vehicleModel: null,
        currentBattery: 80,
      },
    }));

    const data = await res.json();

    expect(mockParseTrip).toHaveBeenCalledOnce();
    expect(data.followUpType).toBe('vehicle_pick');
    expect(data.suggestedOptions.length).toBeGreaterThan(0);
  });

  it('returns non-trip message when input is not a trip request', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      isTripRequest: false,
      followUpQuestion: 'Bạn muốn đi đâu? Hãy mô tả chuyến đi của bạn.',
    }));

    const res = await POST(createRequest({
      message: 'Thời tiết hôm nay thế nào?',
      history: [],
      userLocation: null,
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.followUpType).toBe('free_text');
    expect(data.displayMessage).toContain('mô tả chuyến đi');
  });

  it('returns outside-Vietnam message when destination is abroad', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      isOutsideVietnam: true,
      endLocation: 'Bangkok',
    }));

    const res = await POST(createRequest({
      message: 'Đi Bangkok',
      history: [],
      userLocation: null,
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.displayMessage).toContain('Việt Nam');
  });

  it('returns station-search response for charging-station parse', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      isTripRequest: false,
      isStationSearch: true,
      stationSearchParams: { radiusKm: 10, minPowerKw: 60 },
      followUpQuestion: 'Đang tìm trạm sạc gần bạn...',
    }));

    const res = await POST(createRequest({
      message: 'Tìm trạm sạc gần đây',
      history: [],
      userLocation: { lat: 10.77, lng: 106.70 },
    }));

    const data = await res.json();

    expect(mockParseTrip).toHaveBeenCalledOnce();
    expect(data.isStationSearch).toBe(true);
    expect(data.followUpType).toBeNull();
    expect(data.displayMessage).toBe('Đang tìm trạm sạc gần bạn...');
  });

  it('returns 503 when Minimax API fails', async () => {
    mockParseTrip.mockRejectedValue(new Error('Minimax API timeout'));

    const res = await POST(createRequest({
      message: 'Đi Đà Lạt',
      history: [],
      userLocation: null,
    }));

    expect(res.status).toBe(503);
    const data = await res.json();
    expect(data.error).toBe('service_unavailable');
  });

  it('returns 429 when rate limited', async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 30 });

    const res = await POST(createRequest({
      message: 'Đi Đà Lạt',
      history: [],
      userLocation: null,
    }));

    expect(res.status).toBe(429);
    const data = await res.json();
    expect(data.error).toBe('Too many requests');
    expect(data.retryAfter).toBe(30);
  });

  it('returns 400 for invalid request body', async () => {
    const req = new NextRequest('http://localhost:3000/api/evi/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const res = await POST(req);

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe('Invalid request');
  });

  it('returns 400 when message exceeds max length', async () => {
    const longMessage = 'a'.repeat(501);

    const res = await POST(createRequest({
      message: longMessage,
      history: [],
      userLocation: null,
    }));

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe('Invalid request');
  });

  it('returns 400 without calling the LLM when an accumulated context string is oversized', async () => {
    const res = await POST(createRequest({
      message: 'Đi Đà Lạt',
      accumulatedParams: { end: 'x'.repeat(301) },
    }));

    expect(res.status).toBe(400);
    expect(mockParseTrip).not.toHaveBeenCalled();
  });

  it('returns 400 instead of echoing an out-of-range battery through the current-location shortcut', async () => {
    const res = await POST(createRequest({
      message: 'từ vị trí hiện tại',
      userLocation: { lat: 10.8, lng: 106.7 },
      accumulatedParams: { end: 'Đà Lạt', vehicleBrand: 'VinFast', vehicleModel: 'VF 8 Plus', currentBattery: 5000 },
    }));

    expect(res.status).toBe(400);
    expect(mockParseTrip).not.toHaveBeenCalled();
  });

  it('runs vehicle resolution and end-location geocoding in parallel', async () => {
    const calls: string[] = [];
    let unblockFindMany: (val: unknown[]) => void = () => {};
    const unblockSearchPlaces: Array<(val: unknown[]) => void> = [];

    mockFindMany.mockImplementation(() => {
      calls.push('findMany');
      return new Promise<never[]>((resolve) => {
        unblockFindMany = resolve as (val: unknown[]) => void;
      }) as never;
    });
    mockSearchPlaces.mockImplementation(() => {
      calls.push('searchPlaces');
      return new Promise((resolve) => {
        unblockSearchPlaces.push(resolve as (val: unknown[]) => void);
      }) as never;
    });

    mockParseTrip.mockResolvedValue(baseTripExtraction({
      startLocation: 'Saigon',
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
    }));

    const responsePromise = POST(createRequest({
      message: 'Đi Đà Lạt bằng VF8',
      history: [],
      userLocation: { lat: 10.77, lng: 106.70 },
    }));

    // Yield to let both async calls fire — if sequential, only the first would
    // have started by now because neither has been allowed to resolve yet.
    await new Promise((r) => setTimeout(r, 30));

    expect(calls).toContain('findMany');
    expect(calls).toContain('searchPlaces');

    // Resolve all pending promises so the request can finish
    unblockFindMany([]);
    while (unblockSearchPlaces.length > 0) {
      unblockSearchPlaces.shift()!([]);
    }
    await responsePromise;
  });

  it('defaults battery to 80 when currentBatteryPercent is null', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
      currentBatteryPercent: null,
    }));

    mockSearchPlaces.mockResolvedValue([
      { placeId: 1, displayName: 'Đà Lạt, Lâm Đồng', lat: 11.94, lng: 108.45, type: 'city' },
    ]);

    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Đi Đà Lạt bằng VF8',
      history: [],
      userLocation: { lat: 10.77, lng: 106.70 },
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(true);
    expect(data.tripParams.currentBattery).toBe(80);
  });

  it('asks for the destination instead of completing when endLocation is missing', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: null,
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
      missingFields: ['end_location'],
    }));
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Tôi lái VF 8 Plus',
      history: [],
      userLocation: { lat: 21.0, lng: 105.8 },
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(['location_input', 'free_text']).toContain(data.followUpType);
    expect(data.displayMessage).not.toMatch(/^Đã hiểu!/);
  });

  it('asks again instead of completing when the destination cannot be geocoded', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: 'Nơi không tồn tại xyz',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
    }));
    mockSearchPlaces.mockResolvedValue([]);
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Đi Nơi không tồn tại xyz bằng VF8',
      history: [],
      userLocation: { lat: 21.0, lng: 105.8 },
    }));

    const data = await res.json();

    expect(data.tripParams.endLat).toBeNull();
    expect(data.isComplete).toBe(false);
    expect(['location_input', 'free_text']).toContain(data.followUpType);
  });

  it('names the destination it could not find and keeps the raw text', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: 'Nơi không tồn tại xyz',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
      followUpQuestion: 'Câu hỏi khác của LLM',
    }));
    mockSearchPlaces.mockResolvedValue([]);
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Đi Nơi không tồn tại xyz bằng VF8',
      history: [],
      userLocation: { lat: 21.0, lng: 105.8 },
    }));

    const data = await res.json();

    expect(data.followUpType).toBe('free_text');
    expect(data.followUpQuestion).toContain('Nơi không tồn tại xyz');
    expect(data.displayMessage).toBe(data.followUpQuestion);
    expect(data.tripParams.end).toBe('Nơi không tồn tại xyz');
  });

  it('asks for the destination when geocoding the destination throws', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: 'Đà Lạt',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
    }));
    mockSearchPlaces.mockRejectedValue(new Error('nominatim down'));
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Đi Đà Lạt bằng VF8',
      history: [],
      userLocation: { lat: 21.0, lng: 105.8 },
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.followUpType).toBe('free_text');
  });

  it('asks for the vehicle before the destination when both are missing', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: null,
      missingFields: ['vehicle', 'end_location'],
    }));

    const res = await POST(createRequest({
      message: 'Lên kế hoạch chuyến đi',
      history: [],
      userLocation: { lat: 21.0, lng: 105.8 },
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.followUpType).toBe('vehicle_pick');
  });

  it('asks for the start before the destination when both are missing and GPS is off', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      endLocation: null,
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
      missingFields: ['start_location', 'end_location'],
    }));
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);

    const res = await POST(createRequest({
      message: 'Tôi lái VF 8 Plus',
      history: [],
      userLocation: null,
    }));

    const data = await res.json();

    expect(data.isComplete).toBe(false);
    expect(data.followUpType).toBe('location_input');
  });

  it('prefers explicit startLocation geocoding over browser GPS userLocation (#238)', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      startLocation: 'Ho Chi Minh City',
      endLocation: 'Da Lat',
      vehicleBrand: 'VinFast',
      vehicleModel: 'VF 8',
    }));
    mockFindMany.mockResolvedValue([MOCK_VF8 as never]);
    mockSearchPlaces.mockImplementation(async (q: string) => {
      if (q.includes('Ho Chi Minh')) {
        return [{ placeId: 1, displayName: 'Ho Chi Minh City', lat: 10.7769, lng: 106.7009, type: 'city' }];
      }
      return [{ placeId: 2, displayName: 'Da Lat', lat: 11.9404, lng: 108.4583, type: 'city' }];
    });

    const res = await POST(createRequest({
      message: 'Từ TP.HCM đi Đà Lạt với VF 8',
      history: [],
      userLocation: { lat: 21.0285, lng: 105.8542 },
    }));
    const data = await res.json();
    expect(data.tripParams.startSource).toBe('parsed');
    expect(data.tripParams.startLat).toBe(10.7769);
    expect(data.tripParams.startLng).toBe(106.7009);
  });

  it('forwards stationSearchParams in station-search responses (#240)', async () => {
    mockParseTrip.mockResolvedValue(baseTripExtraction({
      isTripRequest: false,
      isStationSearch: true,
      stationSearchParams: { radiusKm: 2, minPowerKw: 150 },
    }));

    const res = await POST(createRequest({
      message: 'Tìm trạm 150 kW trong 2 km',
      history: [],
      userLocation: { lat: 10.77, lng: 106.7 },
    }));
    const data = await res.json();
    expect(data.isStationSearch).toBe(true);
    expect(data.stationSearchParams).toEqual({ radiusKm: 2, minPowerKw: 150 });
  });
});
