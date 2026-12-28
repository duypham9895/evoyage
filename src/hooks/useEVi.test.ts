// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useEVi } from './useEVi';
import { EVI_CONTEXT_MAX_CHARS } from '@/lib/evi/types';

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

// Mock navigator.geolocation
const mockGetCurrentPosition = vi.fn();
const mockPermissionsQuery = vi.fn();
Object.defineProperty(navigator, 'geolocation', {
  value: { getCurrentPosition: mockGetCurrentPosition },
  writable: true,
});
Object.defineProperty(navigator, 'permissions', {
  value: { query: mockPermissionsQuery },
  writable: true,
});

function makeSuccessResponse(overrides: Partial<{
  isComplete: boolean;
  isStationSearch: boolean;
  followUpType: 'vehicle_pick' | 'location_input' | 'free_text' | null;
  followUpQuestion: string | null;
  suggestedOptions: readonly { label: string; vehicleId: string | null }[];
  displayMessage: string;
  stationSearchParams: { radiusKm: number; minPowerKw: number | null } | null;
}> = {}) {
  return {
    ok: true,
    json: () => Promise.resolve({
      isComplete: true,
      isStationSearch: false,
      followUpType: null,
      tripParams: {
        start: 'HCM',
        end: 'Đà Lạt',
        startLat: null,
        startLng: null,
        startSource: null,
        endLat: null,
        endLng: null,
        vehicleId: null,
        vehicleName: null,
        vehicleData: null,
        currentBattery: null,
        minArrival: null,
        rangeSafetyFactor: null,
      },
      followUpQuestion: null,
      followUpCount: 0,
      maxFollowUps: 2,
      suggestedOptions: [],
      displayMessage: 'HCM → Đà Lạt',
      error: null,
      ...overrides,
    }),
    text: () => Promise.resolve(''),
  };
}

beforeEach(() => {
  mockFetch.mockReset();
  mockPermissionsQuery.mockReset();
  mockGetCurrentPosition.mockReset();
  // By default permissions query rejects so geolocation is skipped
  mockPermissionsQuery.mockRejectedValue(new Error('not supported'));
  localStorage.clear();
});

describe('useEVi', () => {
  describe('initial state', () => {
    it('state is idle', () => {
      const { result } = renderHook(() => useEVi());
      expect(result.current.state).toBe('idle');
    });

    it('messages is empty', () => {
      const { result } = renderHook(() => useEVi());
      expect(result.current.messages).toHaveLength(0);
    });

    it('lastResponse is null', () => {
      const { result } = renderHook(() => useEVi());
      expect(result.current.lastResponse).toBeNull();
    });

    it('isFirstVisit is true by default', () => {
      const { result } = renderHook(() => useEVi());
      expect(result.current.isFirstVisit).toBe(true);
    });

    it('isFirstVisit is false when localStorage has evi-first-visit = done', () => {
      localStorage.setItem('evi-first-visit', 'done');
      const { result } = renderHook(() => useEVi());
      expect(result.current.isFirstVisit).toBe(false);
    });

    it('followUpSuggestions is empty initially', () => {
      const { result } = renderHook(() => useEVi());
      expect(result.current.followUpSuggestions).toEqual([]);
    });

    it('isSuggestionsLoading is false initially', () => {
      const { result } = renderHook(() => useEVi());
      expect(result.current.isSuggestionsLoading).toBe(false);
    });
  });

  describe('sendMessage', () => {
    it('sets state to processing then complete on success', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse());

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.state).toBe('complete');
    });

    it('adds user message and assistant message to messages array', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({ displayMessage: 'HCM → Đà Lạt' }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.messages).toHaveLength(2);
      expect(result.current.messages[0]).toEqual({ role: 'user', content: 'Đi từ HCM đến Đà Lạt' });
      expect(result.current.messages[1]).toEqual({ role: 'assistant', content: 'HCM → Đà Lạt' });
    });

    it('sets state to error when fetch response is not ok', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        text: () => Promise.resolve('Internal Server Error'),
      });

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('test message');
      });

      expect(result.current.state).toBe('error');
    });

    it('sets state to error on fetch network failure', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('test message');
      });

      expect(result.current.state).toBe('error');
    });

    it('sets state to follow_up when response.isComplete is false', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'free_text',
        followUpQuestion: 'Bạn đi xe gì?',
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.state).toBe('follow_up');
    });

    it('uses followUpQuestion as assistant message content when present', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'free_text',
        followUpQuestion: 'Bạn đi xe gì?',
        displayMessage: 'HCM → Đà Lạt',
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.messages[1].content).toBe('Bạn đi xe gì?');
    });

    it('sets localStorage evi-first-visit to done on first successful complete', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({ isComplete: true }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(localStorage.getItem('evi-first-visit')).toBe('done');
    });

    it('sets lastResponse on success', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse());

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.lastResponse).not.toBeNull();
      expect(result.current.lastResponse?.isComplete).toBe(true);
    });
  });

  describe('reset', () => {
    it('clears messages and sets state to idle', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse());

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.messages).toHaveLength(2);

      act(() => {
        result.current.reset();
      });

      expect(result.current.messages).toHaveLength(0);
      expect(result.current.state).toBe('idle');
    });

    it('clears lastResponse', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse());

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.lastResponse).not.toBeNull();

      act(() => {
        result.current.reset();
      });

      expect(result.current.lastResponse).toBeNull();
    });

    it('keeps followUpSuggestions empty after resetting a required prompt', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'vehicle_pick',
        followUpQuestion: 'Bạn đi xe gì?',
        suggestedOptions: [{ label: 'VinFast VF 8 Plus', vehicleId: 'vf8-plus' }],
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.followUpSuggestions).toEqual([]);

      act(() => {
        result.current.reset();
      });

      expect(result.current.followUpSuggestions).toEqual([]);
      expect(result.current.isSuggestionsLoading).toBe(false);
    });
  });

  describe('followUpSuggestions', () => {
    it('does not fetch suggestions during vehicle_pick follow-up state', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'vehicle_pick',
        followUpQuestion: 'Bạn đi xe gì?',
        suggestedOptions: [{ label: 'VinFast VF 8 Plus', vehicleId: 'vf8-plus' }],
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(result.current.state).toBe('follow_up');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.current.followUpSuggestions).toEqual([]);
      expect(result.current.isSuggestionsLoading).toBe(false);
    });

    it('does not fetch suggestions after complete state', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({ isComplete: true }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt VF8 pin 80');
      });

      expect(result.current.state).toBe('complete');
      // Only the parse endpoint should have been called, not suggestions
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.current.followUpSuggestions).toEqual([]);
    });

    it('keeps suggestions cleared when sending a vehicle answer', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'vehicle_pick',
        followUpQuestion: 'Bạn đi xe gì?',
        suggestedOptions: [{ label: 'VinFast VF 8 Plus', vehicleId: 'vf8-plus' }],
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);

      mockFetch.mockResolvedValueOnce(makeSuccessResponse({ isComplete: true }));

      await act(async () => {
        await result.current.sendMessage('VF 8 Plus');
      });

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(result.current.followUpSuggestions).toEqual([]);
    });

    it('does not fetch suggestions during location_input follow-up state', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'location_input',
        followUpQuestion: 'Bạn xuất phát từ đâu?',
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.current.isSuggestionsLoading).toBe(false);
      expect(result.current.followUpSuggestions).toEqual([]);
      expect(result.current.state).toBe('follow_up');
    });

    it('does not fetch suggestions during free_text follow-up state', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'free_text',
        followUpQuestion: 'Bạn có thể nói rõ hơn không?',
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.current.isSuggestionsLoading).toBe(false);
      expect(result.current.followUpSuggestions).toEqual([]);
    });

    it('asks for suggestions in the locale current at send time, not at mount time', async () => {
      const { result, rerender } = renderHook(
        ({ locale }: { locale: 'vi' | 'en' }) => useEVi(locale),
        { initialProps: { locale: 'vi' } },
      );

      // User switches the language after the hook has mounted.
      rerender({ locale: 'en' });

      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: null,
        followUpQuestion: 'Where would you like to go?',
      }));
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ suggestions: [] }),
      });

      await act(async () => {
        await result.current.sendMessage('Suggest a weekend trip');
      });

      const suggestionsCall = mockFetch.mock.calls.find(
        (call) => call[0] === '/api/evi/suggestions',
      );
      expect(suggestionsCall).toBeDefined();
      expect(JSON.parse(suggestionsCall![1].body).locale).toBe('en');
    });
  });

  describe('ref sync (purity/refs compliance)', () => {
    it('uses userLocation resolved after mount on the next send', async () => {
      mockGetCurrentPosition.mockImplementation(
        (resolve: (pos: { coords: { latitude: number; longitude: number } }) => void) => {
          resolve({ coords: { latitude: 10.1, longitude: 106.2 } });
        },
      );
      mockFetch.mockImplementation((url: string) => {
        if (typeof url === 'string' && url.includes('nominatim')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ display_name: 'Some Address' }),
          });
        }
        return Promise.resolve(makeSuccessResponse());
      });

      const { result } = renderHook(() => useEVi());

      await waitFor(() => expect(result.current.userLocation).not.toBeNull());

      await act(async () => {
        await result.current.sendMessage('test message');
      });

      const parseCall = mockFetch.mock.calls.find((call) => call[0] === '/api/evi/parse');
      expect(parseCall).toBeDefined();
      const body = JSON.parse(parseCall![1].body);
      expect(body.userLocation).not.toBeNull();
      expect(body.userLocation).toEqual({ lat: 10.1, lng: 106.2 });
    });

    it('second send carries the first response in history', async () => {
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        followUpType: 'free_text',
        followUpQuestion: 'Bạn đi xe gì?',
        displayMessage: 'HCM → Đà Lạt',
      }));

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi từ HCM đến Đà Lạt');
      });

      mockFetch.mockResolvedValueOnce(makeSuccessResponse({ isComplete: true }));

      await act(async () => {
        await result.current.sendMessage('VF 8 Plus');
      });

      expect(mockFetch).toHaveBeenCalledTimes(2);
      const secondBody = JSON.parse(mockFetch.mock.calls[1][1].body);

      // messagesRef: history on the 2nd call reflects the 1st call's
      // user+assistant turn (built from messagesRef.current before the 2nd
      // user message is appended).
      expect(secondBody.history).toEqual([
        { role: 'user', content: 'Đi từ HCM đến Đà Lạt' },
        { role: 'assistant', content: 'Bạn đi xe gì?' },
      ]);

      // lastResponseRef: the 1st response had no tripParams.vehicleId, so
      // previousVehicleId stays null.
      expect(secondBody.previousVehicleId).toBeNull();
    });

    it('caps echoed place and vehicle names at EVI_CONTEXT_MAX_CHARS so the server never rejects them', async () => {
      const longName = 'Đường rất dài, '.repeat(40);
      const first = makeSuccessResponse({ isComplete: false, followUpType: null });
      const firstJson = await first.json();
      mockFetch.mockResolvedValueOnce({
        ...first,
        json: () => Promise.resolve({
          ...firstJson,
          tripParams: { ...firstJson.tripParams, start: longName, end: longName, vehicleName: longName },
        }),
      });
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ suggestions: [] }) });

      const { result } = renderHook(() => useEVi());

      await act(async () => {
        await result.current.sendMessage('Đi chơi xa');
      });

      mockFetch.mockResolvedValueOnce(makeSuccessResponse({ isComplete: true }));

      await act(async () => {
        await result.current.sendMessage('VF 8 Plus');
      });

      const suggestionsCall = mockFetch.mock.calls.find((call) => call[0] === '/api/evi/suggestions');
      const tripContext = JSON.parse(suggestionsCall![1].body).tripContext;
      expect(tripContext.start).toHaveLength(EVI_CONTEXT_MAX_CHARS);
      expect(tripContext.end).toHaveLength(EVI_CONTEXT_MAX_CHARS);
      expect(tripContext.vehicleName).toHaveLength(EVI_CONTEXT_MAX_CHARS);

      const parseCalls = mockFetch.mock.calls.filter((call) => call[0] === '/api/evi/parse');
      const accumulated = JSON.parse(parseCalls[1][1].body).accumulatedParams;
      expect(accumulated.start).toHaveLength(EVI_CONTEXT_MAX_CHARS);
      expect(accumulated.end).toHaveLength(EVI_CONTEXT_MAX_CHARS);
    });
  });

  describe('geolocation gating (privacy)', () => {
    function grantGps() {
      mockPermissionsQuery.mockResolvedValue({ state: 'granted' });
      mockGetCurrentPosition.mockImplementation((resolve: PositionCallback) =>
        resolve({ coords: { latitude: 10.77, longitude: 106.7 } } as GeolocationPosition),
      );
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ display_name: 'Quận 1, TP.HCM' }),
      });
    }

    it('does not read GPS or call Nominatim while eVi is not active (sheet closed)', async () => {
      grantGps();
      renderHook(() => useEVi('vi', false));
      // Let any pending microtasks (permission query) settle
      await act(async () => {
        await Promise.resolve();
      });
      expect(mockPermissionsQuery).not.toHaveBeenCalled();
      expect(mockGetCurrentPosition).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('reads GPS and reverse-geocodes via Nominatim once eVi becomes active', async () => {
      grantGps();
      const { result, rerender } = renderHook(
        ({ active }: { active: boolean }) => useEVi('vi', active),
        { initialProps: { active: false } },
      );
      expect(mockGetCurrentPosition).not.toHaveBeenCalled();

      rerender({ active: true });

      await waitFor(() => {
        expect(result.current.userLocation).toEqual({
          lat: 10.77,
          lng: 106.7,
          address: 'Quận 1, TP.HCM',
        });
      });
      expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);
      expect(String(mockFetch.mock.calls[0][0])).toContain('nominatim.openstreetmap.org/reverse');
    });

    it('defaults to active (desktop tab mounts eVi only when shown)', async () => {
      grantGps();
      const { result } = renderHook(() => useEVi('vi'));
      await waitFor(() => {
        expect(result.current.userLocation).not.toBeNull();
      });
    });
  });

  describe('Wave 5 regressions (#240, #241, #243, #246)', () => {
    it('forwards radiusKm/minPowerKw and filters station search results + shows summary (#240, #241)', async () => {
      mockGetCurrentPosition.mockImplementation((onSuccess) => {
        onSuccess({ coords: { latitude: 10.77, longitude: 106.7 } });
      });
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ display_name: 'District 1' }) })
        .mockResolvedValueOnce(makeSuccessResponse({
          isComplete: false,
          isStationSearch: true,
          stationSearchParams: { radiusKm: 2, minPowerKw: 150 },
          displayMessage: 'Đang tìm trạm sạc gần bạn...',
        }))
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({
            stations: [
              { station: { id: 'ok', name: 'Fast 150', maxPowerKw: 150, provider: 'VinFast', latitude: 10.771, longitude: 106.701, connectorTypes: ['CCS2'] }, distanceKm: 1.0, isCompatible: true },
              { station: { id: 'slow', name: 'Slow 120', maxPowerKw: 120, provider: 'VinFast', latitude: 10.772, longitude: 106.702, connectorTypes: ['CCS2'] }, distanceKm: 1.2, isCompatible: true },
              { station: { id: 'far', name: 'Far 200', maxPowerKw: 200, provider: 'VinFast', latitude: 10.81, longitude: 106.75, connectorTypes: ['CCS2'] }, distanceKm: 4.8, isCompatible: true },
            ],
          }),
        });

      const { result } = renderHook(() => useEVi('en', true));
      await waitFor(() => expect(result.current.userLocation).not.toBeNull());

      await act(async () => {
        await result.current.sendMessage('Find 150kW chargers within 2km');
      });

      const nearbyCall = mockFetch.mock.calls.find((c) => c[0] === '/api/stations/nearby');
      expect(nearbyCall).toBeDefined();
      expect(JSON.parse(nearbyCall![1].body)).toMatchObject({ radiusKm: 2, minPowerKw: 150 });
      expect(result.current.lastResponse?.nearbyStations?.map((s) => s.name)).toEqual(['Fast 150']);
      expect(result.current.messages.at(-1)?.content).toContain('Found 1 matching charging station');
    });

    it('replaces stuck searching copy when GPS is denied or stations API fails (#241)', async () => {
      mockGetCurrentPosition.mockImplementation((_ok, onErr) => onErr({ code: 1 }));
      mockFetch.mockResolvedValueOnce(makeSuccessResponse({
        isComplete: false,
        isStationSearch: true,
        displayMessage: 'Đang tìm trạm sạc gần bạn...',
      }));

      const { result } = renderHook(() => useEVi('en', true));
      await act(async () => {
        await result.current.sendMessage('Stations near me');
      });
      expect(result.current.messages.at(-1)?.content).toMatch(/Could not access your current location/i);
    });

    it('rejects >500-char messages without poisoning subsequent history (#243)', async () => {
      const { result } = renderHook(() => useEVi('en', true));
      await act(async () => {
        await result.current.sendMessage('a'.repeat(501));
      });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(result.current.messages.at(-1)?.content).toMatch(/500 characters/i);

      mockFetch.mockResolvedValueOnce(makeSuccessResponse({ isComplete: true }));
      await act(async () => {
        await result.current.sendMessage('HCMC to Da Lat, VF 5');
      });
      const parseCall = mockFetch.mock.calls.find((c) => c[0] === '/api/evi/parse');
      const payload = JSON.parse(parseCall![1].body);
      expect(payload.history.every((m: { content: string }) => m.content.length <= 500)).toBe(true);
    });

    it('localizes HTTP 429 rate-limit message with retryAfter seconds in EN (#246)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '30' }),
        json: () => Promise.resolve({ error: 'Too many requests', retryAfter: 30 }),
      });

      const { result } = renderHook(() => useEVi('en', true));
      await act(async () => {
        await result.current.sendMessage('Hello');
      });
      expect(result.current.state).toBe('error');
      expect(result.current.messages.at(-1)?.content).toBe('Too many requests. Please try again in 30 seconds.');
    });
  });
});
