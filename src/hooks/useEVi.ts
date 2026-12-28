'use client';

import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { ChatMessage, EViParseResponse, NearbyStationInfo } from '@/lib/evi/types';
import { EVI_CONTEXT_MAX_CHARS, EVI_MESSAGE_MAX_CHARS } from '@/lib/evi/types';
import { trackEviMessage } from '@/lib/analytics';

// ── State Machine ──
type EViState = 'idle' | 'processing' | 'complete' | 'follow_up' | 'error';

// ── User Location ──
interface UserLocation {
  readonly lat: number;
  readonly lng: number;
  readonly address: string;
}

// ── Recent Trip (from localStorage) ──
interface RecentTrip {
  readonly start: string;
  readonly end: string;
  readonly vehicleName?: string | null;
}

// ── Hook Return Type ──
interface UseEViReturn {
  readonly state: EViState;
  readonly messages: readonly ChatMessage[];
  readonly lastResponse: EViParseResponse | null;
  readonly userLocation: UserLocation | null;
  readonly isFirstVisit: boolean;
  readonly recentTrips: readonly RecentTrip[];
  readonly followUpSuggestions: readonly string[];
  readonly isSuggestionsLoading: boolean;
  readonly sendMessage: (text: string, source?: 'text' | 'voice') => Promise<void>;
  readonly reset: () => void;
}

// ── Constants ──
const FIRST_VISIT_KEY = 'evi-first-visit';
const FIRST_VISIT_DONE = 'done';
const RECENT_TRIPS_KEY = 'ev-recent-trips';
const MAX_HISTORY = 10;
const MAX_CLIENT_RETRIES = 2;
const CLIENT_RETRY_DELAY_MS = 1000;
const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org/reverse';
const USER_AGENT = 'EVoyage/1.0 (https://evoyage.duypham.me)';

// ── Helpers ──

function buildHistoryPayload(
  messages: readonly ChatMessage[],
): readonly { role: 'user' | 'assistant'; content: string }[] {
  return messages
    .filter((m) => m.content.length <= EVI_MESSAGE_MAX_CHARS)
    .slice(-MAX_HISTORY)
    .map((m) => ({
      role: m.role,
      content: m.content,
    }));
}

function deriveState(response: EViParseResponse): EViState {
  if (response.error) return 'error';
  if (response.isStationSearch) return 'follow_up';
  if (response.isComplete) return 'complete';
  return 'follow_up';
}

function extractAssistantContent(response: EViParseResponse): string {
  return response.followUpQuestion ?? response.displayMessage;
}

function shouldFetchExploratorySuggestions(response: EViParseResponse): boolean {
  return !response.isComplete && !response.isStationSearch && response.followUpType === null;
}

// ── Hook ──

export function useEVi(locale: 'vi' | 'en' = 'vi', active = true): UseEViReturn {
  const [state, setState] = useState<EViState>('idle');
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [lastResponse, setLastResponse] = useState<EViParseResponse | null>(null);
  const [userLocation, setUserLocation] = useState<UserLocation | null>(null);
  const [followUpSuggestions, setFollowUpSuggestions] = useState<readonly string[]>([]);
  const [isSuggestionsLoading, setIsSuggestionsLoading] = useState(false);

  // Track active suggestions request to avoid stale updates
  const suggestionsAbortRef = useRef<AbortController | null>(null);

  const [isFirstVisit] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return localStorage.getItem(FIRST_VISIT_KEY) !== FIRST_VISIT_DONE;
  });

  const [recentTrips] = useState<readonly RecentTrip[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_TRIPS_KEY) ?? '[]');
      if (!Array.isArray(saved)) return [];
      return saved
        .filter(
          (t: unknown): t is RecentTrip =>
            typeof t === 'object' &&
            t !== null &&
            typeof (t as Record<string, unknown>).start === 'string' &&
            typeof (t as Record<string, unknown>).end === 'string',
        )
        .slice(0, 3);
    } catch {
      return [];
    }
  });

  // Refs to avoid stale closures in sendMessage. Synced in a layout effect
  // (not during render) so React doesn't warn about mutating refs while
  // rendering; useLayoutEffect (not useEffect) guarantees these run before
  // any other passive effect in the same commit, including the voice-send
  // effect in EVi.tsx that reads `sendMessage` right after a render.
  const messagesRef = useRef(messages);
  const userLocationRef = useRef(userLocation);
  const lastResponseRef = useRef(lastResponse);
  const localeRef = useRef(locale);
  useLayoutEffect(() => {
    messagesRef.current = messages;
    userLocationRef.current = userLocation;
    lastResponseRef.current = lastResponse;
    localeRef.current = locale;
  });

  // ── Geolocation (once eVi is active, i.e. visible to the user) ──
  useEffect(() => {
    if (!active || userLocationRef.current) return;
    let cancelled = false;

    async function fetchLocation() {
      if (!navigator.geolocation) return;

      try {
        const permissionStatus = await navigator.permissions.query({
          name: 'geolocation',
        });
        if (permissionStatus.state === 'denied') return;
        // 'granted' → proceed silently; 'prompt' → browser will ask user
      } catch {
        // permissions API not supported — still try geolocation
      }

      try {
        const position = await new Promise<GeolocationPosition>(
          (resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, {
              enableHighAccuracy: false,
              timeout: 10_000,
              maximumAge: 300_000, // 5 min cache
            });
          },
        );

        if (cancelled) return;

        const { latitude: lat, longitude: lng } = position.coords;

        const url = `${NOMINATIM_BASE}?lat=${lat}&lon=${lng}&format=json&accept-language=vi&zoom=16`;
        const res = await fetch(url, {
          headers: { 'User-Agent': USER_AGENT },
        });

        if (!res.ok || cancelled) return;

        const data = await res.json();
        const address: string = data.display_name ?? '';

        if (!cancelled) {
          setUserLocation({ lat, lng, address });
        }
      } catch {
        // geolocation or reverse-geocode failed — leave null
      }
    }

    fetchLocation();

    return () => {
      cancelled = true;
    };
  }, [active]);

  // ── fetchSuggestions (non-blocking, fire-and-forget) ──
  const fetchSuggestions = useCallback((
    allMessages: readonly ChatMessage[],
    response: EViParseResponse,
  ): void => {
    // Cancel any in-flight suggestions request
    suggestionsAbortRef.current?.abort();
    const controller = new AbortController();
    suggestionsAbortRef.current = controller;

    setIsSuggestionsLoading(true);
    setFollowUpSuggestions([]);

    const tripContext = response.tripParams
      ? {
          start: response.tripParams.start?.slice(0, EVI_CONTEXT_MAX_CHARS) ?? null,
          end: response.tripParams.end?.slice(0, EVI_CONTEXT_MAX_CHARS) ?? null,
          vehicleName: response.tripParams.vehicleName?.slice(0, EVI_CONTEXT_MAX_CHARS) ?? null,
          currentBattery: response.tripParams.currentBattery,
          isComplete: response.isComplete,
        }
      : null;

    const payload = {
      messages: allMessages.slice(-MAX_HISTORY).map(m => ({
        role: m.role,
        content: m.content,
      })),
      tripContext,
      locale: localeRef.current,
    };

    fetch('/api/evi/suggestions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
      .then(res => {
        if (!res.ok) return { suggestions: [] };
        return res.json();
      })
      .then(data => {
        if (!controller.signal.aborted && Array.isArray(data.suggestions)) {
          setFollowUpSuggestions(data.suggestions);
        }
      })
      .catch(() => {
        // Aborted or network error — silently ignore
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsSuggestionsLoading(false);
        }
      });
  }, []);

  // ── sendMessage ──
  const sendMessage = useCallback(async (text: string, source: 'text' | 'voice' = 'text'): Promise<void> => {
    const isEn = localeRef.current === 'en';
    // Guard oversized input before touching history so subsequent turns stay valid (#243)
    if (text.length > EVI_MESSAGE_MAX_CHARS) {
      const limitMsg: ChatMessage = {
        role: 'assistant',
        content: isEn
          ? `Messages are limited to ${EVI_MESSAGE_MAX_CHARS} characters. Please shorten your message and try again.`
          : `Tin nhắn tối đa ${EVI_MESSAGE_MAX_CHARS} ký tự. Vui lòng rút gọn nội dung rồi gửi lại nhé.`,
      };
      setMessages([...messagesRef.current, limitMsg]);
      return;
    }

    const userMsg: ChatMessage = { role: 'user', content: text };
    const updatedMessages = [...messagesRef.current, userMsg];

    // Telemetry — fire before the network call so we capture every attempted
    // send even if the upstream parse fails. `trackEviMessage` is gated server-
    // side (no-op in dev/test) so this is safe under the test environment.
    trackEviMessage(source);

    // Clear suggestions when user sends a new message
    setFollowUpSuggestions([]);
    setIsSuggestionsLoading(false);
    suggestionsAbortRef.current?.abort();

    setMessages(updatedMessages);
    setState('processing');

    const locationPayload = userLocationRef.current
      ? { lat: userLocationRef.current.lat, lng: userLocationRef.current.lng }
      : null;

    // Build accumulated params from the last successful response
    const prevParams = lastResponseRef.current?.tripParams;
    const accumulatedParams = prevParams
      ? {
          start: prevParams.start?.slice(0, EVI_CONTEXT_MAX_CHARS) ?? null,
          end: prevParams.end?.slice(0, EVI_CONTEXT_MAX_CHARS) ?? null,
          vehicleBrand: prevParams.vehicleData?.brand ?? null,
          vehicleModel: prevParams.vehicleData
            ? `${prevParams.vehicleData.model}${prevParams.vehicleData.variant ? ` ${prevParams.vehicleData.variant}` : ''}`
            : null,
          currentBattery: prevParams.currentBattery,
        }
      : null;

    const requestBody = JSON.stringify({
      message: text,
      history: buildHistoryPayload(messagesRef.current),
      userLocation: locationPayload,
      previousVehicleId: lastResponseRef.current?.tripParams?.vehicleId ?? null,
      accumulatedParams,
    });

    // Auto-retry on transient failures (503, network errors)
    let lastRes: Response | null = null;
    for (let attempt = 0; attempt <= MAX_CLIENT_RETRIES; attempt++) {
      try {
        lastRes = await fetch('/api/evi/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: requestBody,
        });

        // Success or non-retryable error (400, 429) — stop retrying
        if (lastRes.ok || (lastRes.status !== 503 && lastRes.status !== 502)) {
          break;
        }
      } catch {
        // Network error — retry
        lastRes = null;
      }

      // Wait before retrying
      if (attempt < MAX_CLIENT_RETRIES) {
        await new Promise(resolve => setTimeout(resolve, CLIENT_RETRY_DELAY_MS * (attempt + 1)));
      }
    }

    try {
      if (!lastRes) {
        throw new Error('Network error after retries');
      }

      if (!lastRes.ok) {
        let friendlyMessage = isEn
          ? 'Sorry, something went wrong. Please try again.'
          : 'Xin lỗi, đã có lỗi xảy ra. Vui lòng thử lại.';
        const errorJson = await lastRes.json().catch(() => null);
        if (lastRes.status === 429) {
          const headerRetry = Number(lastRes.headers.get('Retry-After'));
          const bodyRetry = typeof errorJson?.retryAfter === 'number' && Number.isFinite(errorJson.retryAfter)
            ? errorJson.retryAfter
            : NaN;
          const retrySec = Number.isFinite(bodyRetry) && bodyRetry > 0
            ? Math.ceil(bodyRetry)
            : (Number.isFinite(headerRetry) && headerRetry > 0 ? Math.ceil(headerRetry) : null);
          friendlyMessage = retrySec !== null
            ? (isEn
                ? `Too many requests. Please try again in ${retrySec} seconds.`
                : `Bạn đang gửi yêu cầu quá nhanh. Vui lòng thử lại sau ${retrySec} giây.`)
            : (isEn
                ? 'Too many requests. Please try again in a moment.'
                : 'Bạn đang gửi yêu cầu quá nhanh. Vui lòng thử lại sau ít phút.');
        } else if (!isEn && typeof errorJson?.displayMessage === 'string' && errorJson.displayMessage.trim()) {
          friendlyMessage = errorJson.displayMessage;
        } else if (isEn && typeof errorJson?.displayMessageEn === 'string' && errorJson.displayMessageEn.trim()) {
          friendlyMessage = errorJson.displayMessageEn;
        }
        const errorMsg: ChatMessage = {
          role: 'assistant',
          content: friendlyMessage,
        };
        setMessages([...updatedMessages, errorMsg]);
        setState('error');
        return;
      }

      let response: EViParseResponse = await lastRes.json();

      // Handle station search — forward parsed radius/power filters and always end loading (#240, #241)
      if (response.isStationSearch) {
        const radiusKm = response.stationSearchParams?.radiusKm ?? 5;
        const minPowerKw = response.stationSearchParams?.minPowerKw ?? null;
        let loc = userLocationRef.current;

        if (!loc && typeof navigator !== 'undefined' && navigator.geolocation) {
          try {
            let denied = false;
            try {
              const perm = await navigator.permissions?.query({ name: 'geolocation' });
              if (perm?.state === 'denied') denied = true;
            } catch {
              // permissions API unsupported
            }
            if (!denied) {
              const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
                navigator.geolocation.getCurrentPosition(resolve, reject, {
                  enableHighAccuracy: false,
                  timeout: 4_000,
                  maximumAge: 300_000,
                });
              });
              loc = { lat: pos.coords.latitude, lng: pos.coords.longitude, address: '' };
              setUserLocation(loc);
            }
          } catch {
            loc = null;
          }
        }

        if (!loc) {
          response = {
            ...response,
            nearbyStations: [],
            followUpQuestion: null,
            displayMessage: isEn
              ? 'Could not access your current location. Enable location access or switch to the Stations tab to search by address.'
              : 'Không thể lấy vị trí hiện tại của bạn. Vui lòng bật quyền định vị hoặc chuyển sang tab Trạm sạc để tìm theo địa chỉ.',
          };
        } else {
          try {
            const stationRes = await fetch('/api/stations/nearby', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                latitude: loc.lat,
                longitude: loc.lng,
                radiusKm,
                ...(minPowerKw != null ? { minPowerKw } : {}),
                vehicleId: lastResponseRef.current?.tripParams?.vehicleId ?? null,
                currentBattery: lastResponseRef.current?.tripParams?.currentBattery ?? null,
              }),
            });

            if (!stationRes.ok) {
              const stationErrorMsg: ChatMessage = {
                role: 'assistant',
                content: isEn
                  ? 'Could not load nearby stations right now. Please try again or open the Stations tab.'
                  : 'Không thể tải danh sách trạm sạc lúc này. Vui lòng thử lại sau hoặc mở tab Trạm sạc.',
              };
              setMessages([...updatedMessages, stationErrorMsg]);
              setState('error');
              return;
            }

            const stationData = await stationRes.json();
            const mapped: readonly NearbyStationInfo[] = (stationData.stations ?? []).map(
              (s: Record<string, unknown>) => {
                const st = (s.station as Record<string, unknown>) ?? {};
                const lat = st.latitude as number;
                const lng = st.longitude as number;
                return {
                  id: typeof st.id === 'string' ? st.id : `${lat}-${lng}`,
                  name: (st.name as string) ?? '',
                  address: typeof st.address === 'string' ? st.address : undefined,
                  distanceKm: s.distanceKm as number,
                  maxPowerKw: (st.maxPowerKw as number) ?? 0,
                  connectorTypes: (st.connectorTypes as readonly string[]) ?? [],
                  provider: (st.provider as string) ?? '',
                  isCompatible: s.isCompatible as boolean,
                  estimatedChargeTimeMin: (s.estimatedChargeTimeMin as number) ?? null,
                  chargingStatus: (st.chargingStatus as string) ?? null,
                  latitude: lat,
                  longitude: lng,
                };
              },
            );
            const filtered = mapped.filter(
              (s) => s.distanceKm <= radiusKm && (minPowerKw == null || s.maxPowerKw >= minPowerKw),
            );
            const powerLabelVi = minPowerKw ? ` (từ ${minPowerKw} kW)` : '';
            const powerLabelEn = minPowerKw ? ` (${minPowerKw}+ kW)` : '';
            const summary = filtered.length > 0
              ? (isEn
                  ? `Found ${filtered.length} matching charging station${filtered.length === 1 ? '' : 's'} within ${radiusKm} km${powerLabelEn}:`
                  : `Tìm thấy ${filtered.length} trạm sạc phù hợp trong bán kính ${radiusKm} km${powerLabelVi}:`)
              : (isEn
                  ? `No charging stations found within ${radiusKm} km${powerLabelEn}. Try a wider radius or a lower power filter.`
                  : `Không tìm thấy trạm sạc nào trong bán kính ${radiusKm} km${minPowerKw ? ` đạt từ ${minPowerKw} kW trở lên` : ''}. Bạn thử mở rộng bán kính hoặc giảm mức công suất nhé.`);
            response = {
              ...response,
              nearbyStations: filtered,
              followUpQuestion: null,
              displayMessage: summary,
            };
          } catch {
            const stationErrorMsg: ChatMessage = {
              role: 'assistant',
              content: isEn
                ? 'Could not load nearby stations right now. Please try again or open the Stations tab.'
                : 'Không thể tải danh sách trạm sạc lúc này. Vui lòng thử lại sau hoặc mở tab Trạm sạc.',
            };
            setMessages([...updatedMessages, stationErrorMsg]);
            setState('error');
            return;
          }
        }
      }

      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: extractAssistantContent(response),
      };

      const finalMessages = [...updatedMessages, assistantMsg];
      setMessages(finalMessages);
      setLastResponse(response);

      const nextState = deriveState(response);
      setState(nextState);

      if (nextState === 'complete') {
        try {
          localStorage.setItem(FIRST_VISIT_KEY, FIRST_VISIT_DONE);
        } catch {
          // localStorage unavailable — ignore
        }
      }

      // Exploratory suggestions ask next questions; slot-filling prompts need exact answers.
      if (nextState === 'follow_up' && shouldFetchExploratorySuggestions(response)) {
        fetchSuggestions(finalMessages, response);
      }
    } catch {
      const errorMsg: ChatMessage = {
        role: 'assistant',
        content: isEn
          ? 'Unable to reach the network. Please check your connection and try again.'
          : 'Không thể kết nối mạng. Vui lòng kiểm tra kết nối và thử lại.',
      };
      setMessages([...updatedMessages, errorMsg]);
      setState('error');
    }
  }, [fetchSuggestions]);

  // ── reset ──
  const reset = useCallback((): void => {
    setMessages([]);
    setState('idle');
    setLastResponse(null);
    setFollowUpSuggestions([]);
    setIsSuggestionsLoading(false);
    suggestionsAbortRef.current?.abort();
  }, []);

  return {
    state,
    messages,
    lastResponse,
    userLocation,
    isFirstVisit,
    recentTrips,
    followUpSuggestions,
    isSuggestionsLoading,
    sendMessage,
    reset,
  };
}
