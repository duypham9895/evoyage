'use client';

import { useState, useCallback, useEffect, useRef, useMemo, useSyncExternalStore } from 'react';
import { z } from 'zod';
import dynamic from 'next/dynamic';
import { hapticLight } from '@/lib/haptics';
import { isUsableMapboxToken } from '@/lib/map/mapbox-token';
import { trackTripPlanned, trackDeparturePicked, trackTripReplannedFromNotebook } from '@/lib/analytics';
import { createNotebookStore, type SavedTrip } from '@/lib/trip/notebook-store';
import TripNotebook, { type TripNotebookI18n } from '@/components/trip/TripNotebook';
import { LocaleProvider } from '@/lib/locale';
import { useLocale } from '@/lib/locale';
import LocaleTitleSync from '@/components/LocaleTitleSync';
import { MapModeProvider, useMapMode } from '@/lib/map-mode';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useDesktopSidebarTab } from '@/hooks/useDesktopSidebarTab';
import { useUrlState, parseUrlState, buildSearchParams, type UrlTripState } from '@/hooks/useUrlState';
import { applyAlternativeSelection, applySavedAltStops } from '@/lib/trip/alt-stop-selection';
import { usePrecautionaryStopInteractions } from '@/hooks/usePrecautionaryStopInteractions';
import { onStationHighlight } from '@/lib/events/station-events';
import Header from '@/components/layout/Header';
import ErrorBanner from '@/components/layout/ErrorBanner';
import TripInput, { type RecentTripEntry } from '@/components/trip/TripInput';
import SampleTripChips, { type SampleTripPick } from '@/components/trip/SampleTripChips';
import BrandModelSelector from '@/components/trip/BrandModelSelector';
import AddCustomVehicle from '@/components/trip/AddCustomVehicle';
import BatteryStatusPanel from '@/components/trip/BatteryStatusPanel';
import DepartureTimePicker from '@/components/trip/DepartureTimePicker';
import TripSummary from '@/components/trip/TripSummary';
import ShareButton from '@/components/trip/ShareButton';
import EVi from '@/components/EVi';
import EViFab from '@/components/trip/EViFab';
import EViMobileSheet from '@/components/trip/EViMobileSheet';
import EViNudge from '@/components/trip/EViNudge';
import NearbyStations, { type RadiusKm } from '@/components/NearbyStations';
import type { EViTripParams } from '@/lib/evi/types';
import { useGeolocation } from '@/hooks/useGeolocation';
import MapLocateButton from '@/components/map/MapLocateButton';
import FeedbackFAB from '@/components/feedback/FeedbackFAB';
import MobileBottomSheet from '@/components/layout/MobileBottomSheet';
import MobileTabBar, { MOBILE_TAB_ORDER, type MobileTab } from '@/components/layout/MobileTabBar';
import DesktopTabBar from '@/components/layout/DesktopTabBar';
import type { EVVehicleData, CustomVehicleInput, TripPlan, ChargingStationData } from '@/types';
import type { RankedStation } from '@/types';
import { searchPlaces, type NominatimResult } from '@/lib/geo/nominatim';
import type { WaypointData } from '@/components/trip/WaypointInput';
import {
  DEFAULT_RANGE_SAFETY_FACTOR,
  DEFAULT_CURRENT_BATTERY,
  DEFAULT_MIN_ARRIVAL,
} from '@/types';

// Both map components must be loaded client-side only (use window/document)
const LeafletMap = dynamic(() => import('@/components/map/Map'), { ssr: false });
const MapboxMap = dynamic(() => import('@/components/map/MapboxMap'), { ssr: false });

// No external store to subscribe to — these just give useSyncExternalStore a
// "same value during SSR and the first client render, real value after" flag.
function subscribeNoop(): () => void {
  return () => {};
}

function getGeolocationSupportedSnapshot(): boolean {
  return typeof navigator !== 'undefined' && 'geolocation' in navigator;
}

function getGeolocationSupportedServerSnapshot(): boolean {
  return false;
}

function HomeContent() {
  const { mode } = useMapMode();
  const hasMapboxToken = isUsableMapboxToken(process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN);
  const activeMapMode = hasMapboxToken ? mode : 'osm';
  const { t, locale } = useLocale();
  const isMobile = useIsMobile();

  // Geolocation (lifted — shared between MapLocateButton and NearbyStations)
  const geo = useGeolocation();
  // Hydration-safe geolocation feature detection: `useSyncExternalStore`
  // renders `false` during SSR and the first client render (its server
  // snapshot), then the real value once React checks the client snapshot
  // after mount. Prevents the "server rendered HTML didn't match the
  // client" warning that fires when the button conditionally renders.
  const geolocationSupported = useSyncExternalStore(
    subscribeNoop,
    getGeolocationSupportedSnapshot,
    getGeolocationSupportedServerSnapshot,
  );
  const [nearbyStations, setNearbyStations] = useState<readonly (ChargingStationData & { distanceKm: number })[] | null>(null);
  const [nearbyRadiusKm, setNearbyRadiusKm] = useState<RadiusKm>(5);
  const [hasManualNearbyLocation, setHasManualNearbyLocation] = useState(false);
  const mobileStationsAutoGeoAttemptedRef = useRef(false);
  const handleStationsFound = useCallback((stations: readonly (ChargingStationData & { distanceKm: number })[]) => {
    setNearbyStations(stations);
  }, []);
  const handleNearbyPanelStationsChange = useCallback(
    (stations: readonly (ChargingStationData & { distanceKm: number })[]) => {
      setNearbyStations(stations);
    },
    [],
  );

  // Mobile tab state
  const [activeTab, setActiveTab] = useState<MobileTab>('route');
  const [isEViOpen, setIsEViOpen] = useState(false);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);

  // Trip inputs
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');

  // Store coordinates from Nominatim for Google mode
  const [startCoords, setStartCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [endCoords, setEndCoords] = useState<{ lat: number; lng: number } | null>(null);

  // Waypoints
  const [waypoints, setWaypoints] = useState<WaypointData[]>([]);
  const [isLoopTrip, setIsLoopTrip] = useState(false);
  const preLoopDestinationRef = useRef<{ end: string; endCoords: { lat: number; lng: number } | null } | null>(null);

  // Vehicle
  const [selectedVehicle, setSelectedVehicle] = useState<EVVehicleData | null>(null);
  const [customVehicle, setCustomVehicle] = useState<CustomVehicleInput | null>(null);
  const [showCustomForm, setShowCustomForm] = useState(false);

  // Battery
  const [currentBattery, setCurrentBattery] = useState(DEFAULT_CURRENT_BATTERY);
  const [minArrival, setMinArrival] = useState(DEFAULT_MIN_ARRIVAL);
  const [rangeSafetyFactor, setRangeSafetyFactor] = useState(DEFAULT_RANGE_SAFETY_FACTOR);
  /** Phase 2 — ISO 8601 departure time, or null for "now". */
  const [departAt, setDepartAtRaw] = useState<string | null>(null);
  const setDepartAt = useCallback((next: string | null) => {
    setDepartAtRaw(next);
    if (next) {
      const leadHours = (new Date(next).getTime() - Date.now()) / 3_600_000;
      trackDeparturePicked(leadHours);
    }
  }, []);

  /** Phase 5 — saved-trip notebook (localStorage). One instance per page lifetime. */
  const notebook = useMemo(() => createNotebookStore(), []);

  /** Phase 5 — TripNotebook i18n. Memoised so the child doesn't re-render on every page render. */
  const notebookI18n: TripNotebookI18n = useMemo(() => ({
    heading: t('notebook_heading' as Parameters<typeof t>[0]),
    empty: t('notebook_empty' as Parameters<typeof t>[0]),
    replan: t('notebook_replan' as Parameters<typeof t>[0]),
    pin: t('notebook_pin' as Parameters<typeof t>[0]),
    unpin: t('notebook_unpin' as Parameters<typeof t>[0]),
    remove: t('notebook_remove' as Parameters<typeof t>[0]),
    vehicleMissing: t('notebook_vehicle_missing' as Parameters<typeof t>[0]),
    savedAgo: t('notebook_saved_ago' as Parameters<typeof t>[0], { when: '{{when}}' }),
    formatRelative: (iso: string) => {
      const diffMin = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
      if (diffMin < 1) return t('notebook_relative_just_now' as Parameters<typeof t>[0]);
      if (diffMin < 60) return t('notebook_relative_minutes' as Parameters<typeof t>[0], { count: String(diffMin) });
      const diffHr = Math.floor(diffMin / 60);
      if (diffHr < 24) return t('notebook_relative_hours' as Parameters<typeof t>[0], { count: String(diffHr) });
      return t('notebook_relative_days' as Parameters<typeof t>[0], { count: String(Math.floor(diffHr / 24)) });
    },
  }), [t]);

  // Trip result
  const [tripPlan, setTripPlan] = useState<TripPlan | null>(null);
  const tripPlanResetKey = tripPlan
    ? (tripPlan.tripId ?? `${tripPlan.startAddress}|${tripPlan.endAddress}|${tripPlan.polyline}`)
    : null;
  const [activeNotebookEntryId, setActiveNotebookEntryId] = useState<string | null>(null);
  const planningNotebookEntryIdRef = useRef<string | null>(null);
  const tripId = tripPlan?.tripId;
  const initialDismissedStopIds = useMemo(() => {
    if (!tripId || !activeNotebookEntryId) return [];
    const savedTrip = notebook.list().find((entry) => entry.id === activeNotebookEntryId);
    if (!savedTrip) return [];
    return savedTrip.dismissedPrecautionaryStops
      .filter((pair) => pair.tripId === tripId)
      .map((pair) => pair.stationId);
  }, [activeNotebookEntryId, notebook, tripId]);
  const stopInteractionPlanKey = tripPlanResetKey
    ? `${tripPlanResetKey}|${activeNotebookEntryId ?? 'scratch'}`
    : null;
  const precautionaryStopInteractions = usePrecautionaryStopInteractions(stopInteractionPlanKey, {
    initialDismissedStopIds,
  });
  const [isPlanning, setIsPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareNoticeKey, setShareNoticeKey] = useState<'share_departure_expired' | 'share_alt_station_unavailable' | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [isSlowPlanning, setIsSlowPlanning] = useState(false);

  // In-flight calc tracking — for Cancel + timeout fallback
  const planAbortRef = useRef<AbortController | null>(null);
  const planTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const planSlowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const routeResultRef = useRef<HTMLDivElement>(null);
  const [routeResultScrollTrigger, setRouteResultScrollTrigger] = useState(0);
  const TRIP_CALC_SLOW_MS = 8_000;
  const TRIP_CALC_ABORT_MS = 25_000;

  const requestRouteResultScroll = useCallback(() => {
    setRouteResultScrollTrigger((value) => value + 1);
  }, []);

  const clearPlanTimers = useCallback(() => {
    if (planSlowTimerRef.current) {
      clearTimeout(planSlowTimerRef.current);
      planSlowTimerRef.current = null;
    }
    if (planTimeoutRef.current) {
      clearTimeout(planTimeoutRef.current);
      planTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!activeNotebookEntryId || !tripPlan?.tripId) return;
    notebook.setDismissedPrecautionaryStops(
      activeNotebookEntryId,
      tripPlan.tripId,
      [...precautionaryStopInteractions.dismissedStopIds],
    );
  }, [activeNotebookEntryId, notebook, precautionaryStopInteractions.dismissedStopIds, tripPlan?.tripId]);

  // Auto-snap bottom sheet to half when results load
  const [bottomSheetSnap, setBottomSheetSnap] = useState<{ point: 'peek' | 'half' | 'full'; trigger: number } | undefined>(undefined);
  // Settled snap reported by the sheet. Mobile FABs sit just above the half
  // snap, so at full they would cover the sheet content — hide them there.
  const [sheetSnapPoint, setSheetSnapPoint] = useState<'peek' | 'half' | 'full'>('half');
  const hideMobileFabs = sheetSnapPoint === 'full';

  // URL state sync
  const { syncToUrl } = useUrlState();
  const [pendingUrlAutoPlan, setPendingUrlAutoPlan] = useState(false);
  const [pendingUrlDepartAt, setPendingUrlDepartAt] = useState<string | null>(null);
  const urlAutoPlanConsumedRef = useRef(false);
  const [selectedAltStops, setSelectedAltStops] = useState<Readonly<Record<number, string>>>({});
  const [pendingAltStops, setPendingAltStops] = useState<Readonly<Record<number, string>>>({});
  const clearAltStops = useCallback(() => {
    setSelectedAltStops({});
    setPendingAltStops({});
  }, []);
  const [plannedShareParams, setPlannedShareParams] = useState('');
  const plannedUrlStateRef = useRef<UrlTripState | null>(null);

  // Load state: URL params take priority, then localStorage fallback.
  // SSR-unsafe (reads window.location / localStorage), so it can't run in an
  // initializer. `isClient` is false during SSR and the first client render
  // (hydration-safe), then true once React checks the real client snapshot;
  // the one-shot `restoredFromUrl` flag makes the render-time adjustment
  // below run exactly once, the same way the old `useEffect(() => {...}, [])`
  // did. The one real side effect here — fetching a vehicle by ID — stays in
  // its own effect since render must stay free of network calls.
  const isClient = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const [restoredFromUrl, setRestoredFromUrl] = useState(false);
  if (isClient && !restoredFromUrl) {
    setRestoredFromUrl(true);

    const urlState = parseUrlState();
    const hasUrlParams = Object.keys(urlState).length > 0;

    // Restore from URL if present
    if (hasUrlParams) {
      if (urlState.start) setStart(urlState.start);
      if (urlState.end) setEnd(urlState.end);
      if (urlState.startLat != null && urlState.startLng != null) {
        setStartCoords({ lat: urlState.startLat, lng: urlState.startLng });
      }
      if (urlState.endLat != null && urlState.endLng != null) {
        setEndCoords({ lat: urlState.endLat, lng: urlState.endLng });
      }
      if (urlState.waypoints) setWaypoints([...urlState.waypoints]);
      if (urlState.isLoopTrip) setIsLoopTrip(true);
      if (urlState.currentBattery != null) setCurrentBattery(urlState.currentBattery);
      if (urlState.minArrival != null) setMinArrival(urlState.minArrival);
      if (urlState.rangeSafetyFactor != null) setRangeSafetyFactor(urlState.rangeSafetyFactor);
      if (urlState.departAt) {
        setPendingUrlDepartAt(urlState.departAt);
      }
      if (urlState.altStops && Object.keys(urlState.altStops).length > 0) {
        setSelectedAltStops(urlState.altStops);
        setPendingAltStops(urlState.altStops);
      }
      if (urlState.customVehicle) {
        setCustomVehicle(urlState.customVehicle);
        setSelectedVehicle(null);
      }

      const hasCompleteCoords = Boolean(
        urlState.start &&
        (urlState.isLoopTrip ? true : urlState.end) &&
        urlState.startLat != null &&
        urlState.startLng != null &&
        (urlState.isLoopTrip || (urlState.endLat != null && urlState.endLng != null)),
      );
      if (hasCompleteCoords && (urlState.customVehicle || urlState.vehicleId)) {
        setPendingUrlAutoPlan(true);
      }
    }

    // localStorage fallback (only when opening /plan without shared URL params;
    // omitted rsf in a shared link means the sender used the 0.8 default — #255)
    if (!hasUrlParams) {
      const savedRSF = localStorage.getItem('ev-planner-rsf');
      if (savedRSF) {
        const val = parseFloat(savedRSF);
        if (!isNaN(val) && val >= 0.5 && val <= 1.0) {
          setRangeSafetyFactor(val);
        }
      }
    }

    if (!hasUrlParams) {
      const savedCustom = localStorage.getItem('ev-planner-custom-vehicle');
      if (savedCustom) {
        const customSchema = z.object({
          brand: z.string().min(1).max(100),
          model: z.string().min(1).max(100),
          batteryCapacityKwh: z.number().positive().max(300),
          officialRangeKm: z.number().positive().max(2000),
          chargingTimeDC_10to80_min: z.number().positive().optional(),
          chargingPortType: z.string().optional(),
        });
        try {
          const result = customSchema.safeParse(JSON.parse(savedCustom));
          if (result.success) {
            setCustomVehicle(result.data);
          }
        } catch { /* ignore invalid JSON */ }
      }
    }
  }

  // Fetch vehicle by ID from the URL — the one genuine side effect of the
  // restore above, kept in an effect (network I/O can't run during render).
  useEffect(() => {
    const urlState = parseUrlState();
    if (!urlState.vehicleId) return;
    fetch(`/api/vehicles?id=${encodeURIComponent(urlState.vehicleId)}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data) {
          setSelectedVehicle(data);
          setCustomVehicle(null);
        } else {
          urlAutoPlanConsumedRef.current = true;
          setPendingUrlAutoPlan(false);
          clearAltStops();
        }
      })
      .catch(() => {
        urlAutoPlanConsumedRef.current = true;
        setPendingUrlAutoPlan(false);
        clearAltStops();
      });
  }, [clearAltStops]);

  // Sync state → URL whenever inputs change
  useEffect(() => {
    if (!restoredFromUrl) return;
    syncToUrl({
      start,
      end,
      startLat: startCoords?.lat ?? null,
      startLng: startCoords?.lng ?? null,
      endLat: endCoords?.lat ?? null,
      endLng: endCoords?.lng ?? null,
      waypoints,
      isLoopTrip,
      vehicleId: selectedVehicle?.id ?? null,
      customVehicle,
      currentBattery,
      minArrival,
      rangeSafetyFactor,
      departAt,
      altStops: selectedAltStops,
    });
  }, [restoredFromUrl, start, end, startCoords, endCoords, waypoints, isLoopTrip, selectedVehicle, customVehicle, currentBattery, minArrival, rangeSafetyFactor, departAt, selectedAltStops, syncToUrl]);

  // Persist RSF to localStorage
  const handleRSFChange = useCallback((val: number) => {
    setRangeSafetyFactor(val);
    localStorage.setItem('ev-planner-rsf', val.toString());
  }, []);

  // Save custom vehicle
  const handleSaveCustomVehicle = useCallback((vehicle: CustomVehicleInput) => {
    urlAutoPlanConsumedRef.current = true;
    setCustomVehicle(vehicle);
    setSelectedVehicle(null);
    localStorage.setItem('ev-planner-custom-vehicle', JSON.stringify(vehicle));
  }, []);

  // Select DB vehicle (clears custom)
  const handleSelectVehicle = useCallback((vehicle: EVVehicleData | null) => {
    urlAutoPlanConsumedRef.current = true;
    setSelectedVehicle(vehicle);
    setCustomVehicle(null);
  }, []);

  // Capture coordinates from Nominatim selection
  const handleStartSelect = useCallback((result: NominatimResult) => {
    const coords = { lat: result.lat, lng: result.lng };
    setStartCoords(coords);
    if (isLoopTrip) {
      setEndCoords(coords);
    }
  }, [isLoopTrip]);

  const handleEndSelect = useCallback((result: NominatimResult) => {
    setEndCoords({ lat: result.lat, lng: result.lng });
  }, []);

  // Desktop sidebar: tab switcher (eVi chat vs Plan Trip vs Stations)
  const { activeTab: desktopSidebarTab, setTab: handleDesktopTabChange, isHydrated: desktopTabHydrated } = useDesktopSidebarTab();

  // Auto-trigger planning after eVi fills the form. A counter (not a boolean
  // flag) so the effect below can tell "a new request came in" from "the
  // same request re-rendered" without itself calling setState.
  const [autoPlanRequestId, setAutoPlanRequestId] = useState(0);
  const lastHandledAutoPlanRequestIdRef = useRef(0);

  // eVi discoverability nudge — fires once per session after 90s on /plan
  // with no input, OR when the user attempts to plan with invalid state.
  const [showEviNudge, setShowEviNudge] = useState(false);

  const handleOpenEviFromNudge = useCallback(() => {
    setShowEviNudge(false);
    setIsEViOpen(true);
    handleDesktopTabChange('evi');
  }, [handleDesktopTabChange]);

  const handleDismissEviNudge = useCallback(() => {
    setShowEviNudge(false);
  }, []);

  // eVi: AI fills form state from parsed trip
  const fillFormFromEVi = useCallback((params: EViTripParams) => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    const isExplicitLoop = Boolean(params.start && params.end && params.start === params.end);
    if ((params.start || params.end) && !isExplicitLoop) {
      preLoopDestinationRef.current = null;
      setIsLoopTrip(false);
    }
    if (params.start) {
      setStart(params.start);
      setStartCoords(
        params.startLat != null && params.startLng != null
          ? { lat: params.startLat, lng: params.startLng }
          : null,
      );
    } else if (params.startLat != null && params.startLng != null) {
      setStartCoords({ lat: params.startLat, lng: params.startLng });
    }
    if (params.end) {
      setEnd(params.end);
      setEndCoords(
        params.endLat != null && params.endLng != null
          ? { lat: params.endLat, lng: params.endLng }
          : null,
      );
    } else if (params.endLat != null && params.endLng != null) {
      setEndCoords({ lat: params.endLat, lng: params.endLng });
    }
    if (params.vehicleData) {
      setSelectedVehicle(params.vehicleData);
      setCustomVehicle(null);
    }
    if (params.currentBattery != null) setCurrentBattery(params.currentBattery);
    if (params.minArrival != null) setMinArrival(params.minArrival);
    if (params.rangeSafetyFactor != null) setRangeSafetyFactor(params.rangeSafetyFactor);
  }, [clearAltStops]);

  // "Edit" — fill form and expand sheet so user can see & modify inputs
  const handleTripParsed = useCallback((params: EViTripParams) => {
    fillFormFromEVi(params);
    setIsEViOpen(false);
    setActiveTab('route');
    handleDesktopTabChange('planTrip'); // Desktop: switch sidebar to form view so user can edit inputs
    setBottomSheetSnap({ point: 'half', trigger: Date.now() });
  }, [fillFormFromEVi]);

  // "Plan Trip" — fill form and auto-trigger route planning
  const handleEViPlanTrip = useCallback((params: EViTripParams) => {
    fillFormFromEVi(params);
    setIsEViOpen(false);
    setActiveTab('route');
    handleDesktopTabChange('planTrip'); // Desktop: switch sidebar to form view so TripSummary is visible
    setBottomSheetSnap({ point: 'full', trigger: Date.now() });
    setAutoPlanRequestId((id) => id + 1);
  }, [fillFormFromEVi]);

  // "Back to eVi" — return to chat from trip detail view
  const handleBackToChat = useCallback(() => {
    setIsEViOpen(true);
    handleDesktopTabChange('evi');
  }, [handleDesktopTabChange]);

  // "Find nearby stations" — switch to stations tab on both mobile and desktop
  const handleFindNearbyStations = useCallback(() => {
    setIsEViOpen(false);
    setActiveTab('stations');
    handleDesktopTabChange('stations');
    setBottomSheetSnap({ point: 'half', trigger: Date.now() });
  }, [handleDesktopTabChange]);

  useEffect(() => {
    if (routeResultScrollTrigger === 0) return;

    const target = routeResultRef.current;
    if (!target) return;

    const frame = window.requestAnimationFrame(() => {
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
      });
      setRouteResultScrollTrigger(0);
    });

    return () => window.cancelAnimationFrame(frame);
  }, [routeResultScrollTrigger, activeTab, desktopSidebarTab]);

  // Pre-fill both inputs and verified coordinates from a sample-trip chip.
  const handleSampleTripPick = useCallback((trip: SampleTripPick) => {
    hapticLight();
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    preLoopDestinationRef.current = null;
    setIsLoopTrip(false);
    setStart(trip.start);
    setEnd(trip.end);
    setStartCoords({ lat: trip.startCoords.lat, lng: trip.startCoords.lng });
    setEndCoords({ lat: trip.endCoords.lat, lng: trip.endCoords.lng });
  }, [clearAltStops]);

  const handleRecentTripSelect = useCallback((trip: RecentTripEntry) => {
    hapticLight();
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    preLoopDestinationRef.current = null;
    setIsLoopTrip(false);
    setStart(trip.start);
    setEnd(trip.end);
    setStartCoords(trip.startCoords ? { lat: trip.startCoords.lat, lng: trip.startCoords.lng } : null);
    setEndCoords(trip.endCoords ? { lat: trip.endCoords.lat, lng: trip.endCoords.lng } : null);
  }, [clearAltStops]);

  // Clear coords when text input changes manually
  const handleStartChange = useCallback((value: string) => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    setStart(value);
    setStartCoords(null);
    if (isLoopTrip) {
      setEnd(value);
      setEndCoords(null);
    }
  }, [isLoopTrip, clearAltStops]);

  const handleEndChange = useCallback((value: string) => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    setEnd(value);
    setEndCoords(null);
  }, [clearAltStops]);

  // Waypoint handlers
  const handleAddWaypoint = useCallback((afterIndex: number) => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    setWaypoints(prev => {
      const next = [...prev];
      next.splice(afterIndex + 1, 0, { name: '', coords: null });
      return next;
    });
  }, [clearAltStops]);

  const handleRemoveWaypoint = useCallback((index: number) => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    setWaypoints(prev => prev.filter((_, i) => i !== index));
  }, [clearAltStops]);

  const handleUpdateWaypoint = useCallback((index: number, name: string, coords: { lat: number; lng: number } | null) => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    setWaypoints(prev => prev.map((wp, i) => i === index ? { name, coords } : wp));
  }, [clearAltStops]);

  const handleReorderWaypoints = useCallback((fromIndex: number, toIndex: number) => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    setWaypoints(prev => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, [clearAltStops]);

  const handleToggleLoop = useCallback(() => {
    urlAutoPlanConsumedRef.current = true;
    clearAltStops();
    if (!isLoopTrip) {
      preLoopDestinationRef.current = { end, endCoords };
      setEnd(start);
      setEndCoords(startCoords);
      setIsLoopTrip(true);
      return;
    }
    const previous = preLoopDestinationRef.current;
    preLoopDestinationRef.current = null;
    setEnd(previous?.end ?? '');
    setEndCoords(previous?.endCoords ?? null);
    setIsLoopTrip(false);
  }, [isLoopTrip, start, startCoords, end, endCoords, clearAltStops]);

  // Swipe gesture handlers for mobile tab switching across all 5 tabs (#223)
  const handleSwipeLeft = useCallback(() => {
    hapticLight();
    setActiveTab((prev) => {
      const idx = MOBILE_TAB_ORDER.indexOf(prev);
      return idx >= 0 && idx < MOBILE_TAB_ORDER.length - 1 ? MOBILE_TAB_ORDER[idx + 1]! : prev;
    });
  }, []);

  const handleSwipeRight = useCallback(() => {
    hapticLight();
    setActiveTab((prev) => {
      const idx = MOBILE_TAB_ORDER.indexOf(prev);
      return idx > 0 ? MOBILE_TAB_ORDER[idx - 1]! : prev;
    });
  }, []);

  // Plan trip — POST to /api/route
  const handlePlanTrip = useCallback(async () => {
    // Read and clear the notebook attribution first, so no early return below
    // can leak it into the next unrelated plan.
    const sourceNotebookEntryId = planningNotebookEntryIdRef.current;
    planningNotebookEntryIdRef.current = null;
    const effectiveEnd = isLoopTrip ? start : end;
    const effectiveEndCoords = isLoopTrip ? startCoords : endCoords;
    if (!start || !effectiveEnd) {
      setError(t('route_error_missing_locations'));
      return;
    }
    if (!selectedVehicle && !customVehicle) {
      setError(t('route_error_missing_vehicle'));
      return;
    }
    // Idempotent: ignore re-entry while a calc is in flight (defense in depth
    // — UI also locks inputs, but EVi or other entry points could still call).
    if (planAbortRef.current) return;

    setActiveTab('route');
    handleDesktopTabChange('planTrip');
    setBottomSheetSnap({ point: 'full', trigger: Date.now() });
    requestRouteResultScroll();

    const controller = new AbortController();
    planAbortRef.current = controller;

    setIsPlanning(true);
    setError(null);
    setShareNoticeKey(null);
    setTimedOut(false);
    setIsSlowPlanning(false);
    // Note: do NOT clear tripPlan here — keep previous result visible so Cancel
    // / timeout can revert without destroying the user's last good plan.

    planSlowTimerRef.current = setTimeout(() => {
      setIsSlowPlanning(true);
    }, TRIP_CALC_SLOW_MS);

    planTimeoutRef.current = setTimeout(() => {
      // Timeout fallback: abort + surface a "try again" message.
      controller.abort();
      planAbortRef.current = null;
      clearPlanTimers();
      setIsPlanning(false);
      setIsSlowPlanning(false);
      setTimedOut(true);
    }, TRIP_CALC_ABORT_MS);

    try {
      let resolvedStartCoords = startCoords;
      if (!resolvedStartCoords && start.trim()) {
        try {
          const matches = await searchPlaces(start.trim(), controller.signal);
          if (planAbortRef.current !== controller) return;
          if (matches.length > 0) {
            resolvedStartCoords = { lat: matches[0]!.lat, lng: matches[0]!.lng };
            setStartCoords(resolvedStartCoords);
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
        }
      }

      let resolvedEndCoords = isLoopTrip ? resolvedStartCoords : effectiveEndCoords;
      if (!isLoopTrip && !resolvedEndCoords && effectiveEnd.trim()) {
        try {
          const matches = await searchPlaces(effectiveEnd.trim(), controller.signal);
          if (planAbortRef.current !== controller) return;
          if (matches.length > 0) {
            resolvedEndCoords = { lat: matches[0]!.lat, lng: matches[0]!.lng };
            setEndCoords(resolvedEndCoords);
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
        }
      } else if (isLoopTrip) {
        resolvedEndCoords = resolvedStartCoords;
      }

      if (activeMapMode === 'mapbox' && (!resolvedStartCoords || !resolvedEndCoords)) {
        clearPlanTimers();
        planAbortRef.current = null;
        setIsPlanning(false);
        setIsSlowPlanning(false);
        setError(t('plan_disabled_select_locations'));
        return;
      }

      const resolvedWaypoints: WaypointData[] = [];
      let waypointsUpdated = false;
      for (const wp of waypoints) {
        const trimmed = wp.name.trim();
        if (!trimmed) {
          resolvedWaypoints.push(wp);
          continue;
        }
        if (wp.coords) {
          resolvedWaypoints.push(wp);
          continue;
        }
        let matches: readonly NominatimResult[] = [];
        try {
          matches = await searchPlaces(trimmed, controller.signal);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          matches = [];
        }
        if (planAbortRef.current !== controller) return;
        if (matches.length === 0) {
          clearPlanTimers();
          planAbortRef.current = null;
          setIsPlanning(false);
          setIsSlowPlanning(false);
          setError(t('waypoints_unresolved_error', { name: trimmed }));
          return;
        }
        waypointsUpdated = true;
        resolvedWaypoints.push({ name: wp.name, coords: { lat: matches[0].lat, lng: matches[0].lng } });
      }
      if (waypointsUpdated) {
        setWaypoints(resolvedWaypoints);
      }

      const response = await fetch('/api/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          start,
          end: effectiveEnd,
          startLat: resolvedStartCoords?.lat,
          startLng: resolvedStartCoords?.lng,
          endLat: resolvedEndCoords?.lat,
          endLng: resolvedEndCoords?.lng,
          vehicleId: selectedVehicle?.id ?? null,
          customVehicle: selectedVehicle ? null : customVehicle,
          currentBatteryPercent: currentBattery,
          minArrivalPercent: minArrival,
          rangeSafetyFactor,
          provider: activeMapMode === 'mapbox' ? 'mapbox' : 'osrm',
          ...(departAt ? { departAt } : {}),
          waypoints: resolvedWaypoints
            .filter(wp => wp.coords && wp.name.trim())
            .map(wp => ({
              lat: wp.coords!.lat,
              lng: wp.coords!.lng,
              name: wp.name,
            })),
        }),
      });

      if (!response.ok) {
        // Read the body only once the status is known bad, and tolerate a
        // non-JSON body (gateway HTML, empty 500). Parsing first turned every
        // such failure into a raw SyntaxError in the error banner.
        const errorBody = await response.json().catch(() => null);
        const nonEmpty = (v: unknown): string | null =>
          typeof v === 'string' && v.trim().length > 0 ? v : null;
        if (response.status === 429) {
          const headerRetry = Number(response.headers.get('Retry-After'));
          const bodyRetry = typeof errorBody?.retryAfter === 'number' && Number.isFinite(errorBody.retryAfter)
            ? errorBody.retryAfter
            : NaN;
          const rawRetry = Number.isFinite(bodyRetry) && bodyRetry > 0
            ? bodyRetry
            : (Number.isFinite(headerRetry) && headerRetry > 0 ? headerRetry : null);
          if (rawRetry !== null) {
            throw new Error(t('route_error_rate_limited_retry', { seconds: String(Math.ceil(rawRetry)) }));
          }
          const rateLimitError = locale === 'en'
            ? (nonEmpty(errorBody?.error_en) ?? nonEmpty(errorBody?.error))
            : (nonEmpty(errorBody?.error_vi) ?? nonEmpty(errorBody?.error));
          throw new Error(rateLimitError ?? t('route_error_rate_limited'));
        }
        const apiError = locale === 'en'
          ? (nonEmpty(errorBody?.error_en) ?? nonEmpty(errorBody?.error))
          : (nonEmpty(errorBody?.error_vi) ?? nonEmpty(errorBody?.error));
        throw new Error(apiError ?? t('route_error_calc_failed'));
      }

      const data = await response.json();

      // Stale-fetch guard: if the in-flight controller was cancelled or replaced
      // while this fetch was resolving, don't apply its data. The AbortSignal
      // normally rejects the fetch first, but a network proxy or mocked fetch
      // could still resolve after abort — never let stale data clobber state.
      if (planAbortRef.current !== controller) return;

      const altOverridesToApply = pendingAltStops;
      if (Object.keys(altOverridesToApply).length > 0) {
        setPendingAltStops({});
      }

      const appliedAlt = Object.keys(altOverridesToApply).length > 0
        ? applySavedAltStops(data as TripPlan, altOverridesToApply)
        : { plan: data as TripPlan, missingCount: 0 };

      const activeAltStops = Object.keys(altOverridesToApply).length > 0
        ? Object.fromEntries(
            Object.entries(altOverridesToApply).filter(([idx, stId]) => {
              const stop = appliedAlt.plan.chargingStops[Number.parseInt(idx, 10)];
              return Boolean(stop && 'selected' in stop && stop.selected.station.id === stId);
            }),
          )
        : {};

      const snapshotState: UrlTripState = {
        start,
        end: effectiveEnd,
        startLat: resolvedStartCoords?.lat ?? null,
        startLng: resolvedStartCoords?.lng ?? null,
        endLat: resolvedEndCoords?.lat ?? null,
        endLng: resolvedEndCoords?.lng ?? null,
        waypoints: resolvedWaypoints,
        isLoopTrip,
        vehicleId: selectedVehicle?.id ?? null,
        customVehicle,
        currentBattery,
        minArrival,
        rangeSafetyFactor,
        departAt,
        altStops: activeAltStops,
      };
      plannedUrlStateRef.current = snapshotState;
      setSelectedAltStops(activeAltStops);
      setPlannedShareParams(buildSearchParams(snapshotState).toString());

      setTripPlan(appliedAlt.plan);
      if (appliedAlt.missingCount > 0) {
        setShareNoticeKey('share_alt_station_unavailable');
      }
      setNearbyStations(null);
      requestRouteResultScroll();
      // Analytics: a coarse distance bucket only — no city text, no coords.
      try {
        trackTripPlanned((data as TripPlan).totalDistanceKm);
      } catch { /* analytics never breaks the flow */ }
      // Auto-expand bottom sheet fully and switch to route tab to show charging details
      setActiveTab('route');
      setBottomSheetSnap({ point: 'full', trigger: Date.now() });
      // Save to recent trips
      try {
        const recentTrip = {
          start,
          end: effectiveEnd,
          startCoords: resolvedStartCoords,
          endCoords: resolvedEndCoords,
          vehicleId: selectedVehicle?.id ?? null,
          vehicleName: selectedVehicle ? `${selectedVehicle.brand} ${selectedVehicle.model}` : null,
          timestamp: Date.now(),
        };
        const saved = JSON.parse(localStorage.getItem('ev-recent-trips') ?? '[]');
        const updated = [recentTrip, ...saved.filter((t: { start: string; end: string }) => t.start !== start || t.end !== effectiveEnd)].slice(0, 5);
        localStorage.setItem('ev-recent-trips', JSON.stringify(updated));
      } catch { /* localStorage unavailable */ }

      // Phase 5 — persist into the notebook (richer schema, dedup-aware)
      try {
        if (sourceNotebookEntryId) {
          notebook.touch(sourceNotebookEntryId);
          setActiveNotebookEntryId(sourceNotebookEntryId);
        } else {
          const savedTrip = notebook.save({
            start,
            end: effectiveEnd,
            startCoords: resolvedStartCoords ?? undefined,
            endCoords: resolvedEndCoords ?? undefined,
            waypoints: resolvedWaypoints
              .filter((wp) => wp.coords && wp.name.trim())
              .map((wp) => ({ lat: wp.coords!.lat, lng: wp.coords!.lng, name: wp.name })),
            isLoopTrip,
            vehicleId: selectedVehicle?.id ?? null,
            vehicleName: selectedVehicle ? `${selectedVehicle.brand} ${selectedVehicle.model}` : null,
            customVehicle,
            currentBattery,
            minArrival,
            rangeSafetyFactor,
            departAt,
          });
          setActiveNotebookEntryId(savedTrip.id);
        }
      } catch {
        if (!sourceNotebookEntryId) setActiveNotebookEntryId(null);
        /* notebook never breaks the planning flow */
      }
    } catch (err) {
      // Aborted (Cancel or timeout): the abort path already set state — no-op here.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : t('route_error_unknown'));
    } finally {
      // Only clear if THIS calc is still the active one. A late response from a
      // previously-aborted calc must not overwrite the new in-flight calc's state.
      if (planAbortRef.current === controller) {
        clearPlanTimers();
        planAbortRef.current = null;
        setIsPlanning(false);
        setIsSlowPlanning(false);
      }
    }
  }, [start, end, startCoords, endCoords, selectedVehicle, customVehicle, currentBattery, minArrival, rangeSafetyFactor, activeMapMode, waypoints, isLoopTrip, departAt, pendingAltStops, notebook, clearPlanTimers, t, locale, handleDesktopTabChange, requestRouteResultScroll]);

  // Phase 5 — Re-plan from a saved trip in the notebook. Loads every saved
  // param into page state, bumps lastViewedAt, and triggers handlePlanTrip
  // (always re-fetches — never serves a stale plan because conditions like
  // traffic/popularity/holiday may have changed since the original plan).
  const handleReplanFromNotebook = useCallback(
    async (trip: SavedTrip) => {
      // Re-plan is the user's latest action: cancel any in-flight calc so the
      // saved trip actually runs instead of being swallowed by the re-entry guard.
      if (planAbortRef.current) {
        planAbortRef.current.abort();
        planAbortRef.current = null;
        clearPlanTimers();
        setIsPlanning(false);
        setIsSlowPlanning(false);
      }
      planningNotebookEntryIdRef.current = trip.id;
      clearAltStops();
      setStart(trip.start);
      setEnd(trip.end);
      setStartCoords(trip.startCoords ?? null);
      setEndCoords(trip.endCoords ?? null);
      setWaypoints(
        trip.waypoints.map((wp) => ({
          name: wp.name ?? '',
          coords: { lat: wp.lat, lng: wp.lng },
        })),
      );
      preLoopDestinationRef.current = null;
      setIsLoopTrip(trip.isLoopTrip);
      setCurrentBattery(trip.currentBattery);
      setMinArrival(trip.minArrival);
      setRangeSafetyFactor(trip.rangeSafetyFactor);
      setDepartAtRaw(trip.departAt); // skip the picker tracker — this is system-driven, not user choice
      // Vehicle: try to fetch fresh data so naming/efficiency stays in sync.
      // Never silently fall back to the form's unrelated vehicle (#252).
      // Confirmed 404 fails closed even when selectedVehicle already holds that id.
      if (trip.vehicleId) {
        const response = await fetch(`/api/vehicles?id=${encodeURIComponent(trip.vehicleId)}`).catch(() => null);
        if (response?.status === 404) {
          planningNotebookEntryIdRef.current = null;
          setSelectedVehicle(null);
          setCustomVehicle(null);
          setError(t('notebook_vehicle_missing'));
          return;
        }
        const data = response?.ok ? await response.json().catch(() => null) : null;
        if (data && data.id === trip.vehicleId) {
          setSelectedVehicle(data);
          setCustomVehicle(null);
        } else if (selectedVehicle?.id === trip.vehicleId) {
          setCustomVehicle(null);
        } else {
          planningNotebookEntryIdRef.current = null;
          setSelectedVehicle(null);
          setCustomVehicle(null);
          setError(t('notebook_replan_vehicle_load_failed', { vehicle: trip.vehicleName ?? trip.vehicleId }));
          return;
        }
      } else if (trip.customVehicle) {
        setCustomVehicle(trip.customVehicle);
        setSelectedVehicle(null);
      } else {
        setSelectedVehicle(null);
        setCustomVehicle(null);
      }
      notebook.touch(trip.id);
      const daysSinceSaved = (Date.now() - new Date(trip.savedAt).getTime()) / (24 * 60 * 60 * 1000);
      trackTripReplannedFromNotebook(daysSinceSaved);
      setAutoPlanRequestId((id) => id + 1);
    },
    [notebook, clearPlanTimers, clearAltStops, selectedVehicle, t],
  );

  // Notebook vehicle label: read it from the saved trip, not from the current
  // selection. Entries saved before vehicleName was stored are looked up by id;
  // "vehicle missing" shows only after /api/vehicles confirms a 404.
  const [lookedUpVehicleNames, setLookedUpVehicleNames] = useState<Readonly<Record<string, string | null>>>({});
  const requestedVehicleIdsRef = useRef(new Set<string>());
  const isNotebookOpen = activeTab === 'notebook' || desktopSidebarTab === 'notebook';
  useEffect(() => {
    if (!isNotebookOpen) return;
    notebook.list().forEach(({ vehicleId: id, vehicleName }) => {
      if (!id || vehicleName || requestedVehicleIdsRef.current.has(id)) return;
      requestedVehicleIdsRef.current.add(id);
      fetch(`/api/vehicles?id=${encodeURIComponent(id)}`)
        .then(async (response) => {
          if (response.status === 404) return null;
          const data = response.ok ? await response.json() : null;
          if (!data?.brand || !data?.model) throw new Error('unresolved');
          return `${data.brand} ${data.model}`;
        })
        .then((name) => setLookedUpVehicleNames((prev) => ({ ...prev, [id]: name })))
        .catch(() => { /* unknown, not missing: leave the label blank */ });
    });
  }, [isNotebookOpen, notebook]);

  const resolveNotebookVehicleName = useCallback(
    (trip: SavedTrip): string | null => {
      if (!trip.vehicleId) {
        return trip.customVehicle ? `${trip.customVehicle.brand} ${trip.customVehicle.model}` : null;
      }
      if (trip.vehicleName) return trip.vehicleName;
      if (selectedVehicle?.id === trip.vehicleId) return `${selectedVehicle.brand} ${selectedVehicle.model}`;
      if (trip.vehicleId in lookedUpVehicleNames) return lookedUpVehicleNames[trip.vehicleId];
      return '';
    },
    [selectedVehicle, lookedUpVehicleNames],
  );

  // Cancel an in-flight calculation — reverts to previous tripPlan (if any).
  const handleCancelPlanTrip = useCallback(() => {
    if (planAbortRef.current) {
      planAbortRef.current.abort();
      planAbortRef.current = null;
    }
    clearPlanTimers();
    setIsPlanning(false);
    setIsSlowPlanning(false);
    setTimedOut(false);
  }, [clearPlanTimers]);

  // Dismiss timeout banner (after Retry click or X)
  const handleDismissTimeout = useCallback(() => {
    setTimedOut(false);
  }, []);

  // Cleanup on unmount — avoid leaked state updates from stale fetches
  useEffect(() => {
    return () => {
      planAbortRef.current?.abort();
      clearPlanTimers();
    };
  }, [clearPlanTimers]);

  // Auto-plan after eVi fills form (state updates need a render cycle)
  useEffect(() => {
    if (autoPlanRequestId !== lastHandledAutoPlanRequestIdRef.current) {
      lastHandledAutoPlanRequestIdRef.current = autoPlanRequestId;
      handlePlanTrip();
    }
  }, [autoPlanRequestId, handlePlanTrip]);

  // Validate restored departAt outside render (Date.now is impure) (#256)
  useEffect(() => {
    if (!restoredFromUrl || !pendingUrlDepartAt) return;
    const ts = Date.parse(pendingUrlDepartAt);
    const nowMs = Date.now();
    const graceMs = 5 * 60_000;
    const maxFutureMs = 7 * 24 * 60 * 60 * 1000 + graceMs;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingUrlDepartAt(null);
    if (!Number.isNaN(ts) && ts >= nowMs - graceMs && ts <= nowMs + maxFutureMs) {
      setDepartAtRaw(pendingUrlDepartAt);
    } else {
      urlAutoPlanConsumedRef.current = true;
      setPendingUrlAutoPlan(false);
      clearAltStops();
      setActiveTab('route');
      handleDesktopTabChange('planTrip');
      setShareNoticeKey('share_departure_expired');
    }
  }, [restoredFromUrl, pendingUrlDepartAt, clearAltStops, handleDesktopTabChange]);

  // One-shot auto-plan for complete shared links once vehicle state resolves (#218)
  useEffect(() => {
    if (!restoredFromUrl || !pendingUrlAutoPlan || pendingUrlDepartAt || urlAutoPlanConsumedRef.current) return;
    if (!selectedVehicle && !customVehicle) return;
    urlAutoPlanConsumedRef.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingUrlAutoPlan(false);
    setAutoPlanRequestId((id) => id + 1);
  }, [restoredFromUrl, pendingUrlAutoPlan, pendingUrlDepartAt, selectedVehicle, customVehicle]);

  // eVi nudge trigger 1: 90s on /plan with empty start AND end fields.
  // The nudge component itself respects sessionStorage — we only flip the
  // local "shouldShow" flag here.
  useEffect(() => {
    if (start || end) return; // user is engaged, no nudge
    // Skip the timer if the nudge has already fired this session
    try {
      if (typeof window !== 'undefined' && window.sessionStorage.getItem('evi_nudge_shown') === '1') {
        return;
      }
    } catch {
      // sessionStorage unavailable — proceed; the component will fail-gracefully
    }
    const timer = setTimeout(() => {
      setShowEviNudge(true);
    }, 90_000);
    return () => clearTimeout(timer);
  }, [start, end]);

  // Handle alternative station selection: swap selected ↔ clicked alternative immutably
  const handleSelectAlternativeStation = useCallback(
    (stopIndex: number, station: RankedStation) => {
      setTripPlan((prev) => (prev ? applyAlternativeSelection(prev, stopIndex, station) : prev));
      const nextAltStops = { ...selectedAltStops, [stopIndex]: station.station.id };
      setSelectedAltStops(nextAltStops);
      if (plannedUrlStateRef.current) {
        const updatedSnapshot: UrlTripState = {
          ...plannedUrlStateRef.current,
          altStops: nextAltStops,
        };
        plannedUrlStateRef.current = updatedSnapshot;
        setPlannedShareParams(buildSearchParams(updatedSnapshot).toString());
      }
      setNearbyStations(null);
    },
    [selectedAltStops],
  );

  const activeVehicle = selectedVehicle ?? customVehicle;
  const effectiveEnd = isLoopTrip ? start : end;
  const hasRequiredRouteCoords = activeMapMode !== 'mapbox' || (
    startCoords != null && (isLoopTrip ? startCoords != null : endCoords != null)
  );
  const canPlan = Boolean(start && effectiveEnd && activeVehicle && hasRequiredRouteCoords && !isPlanning);

  // Shared controls content
  const disabledReason = !start || !effectiveEnd
    ? t('plan_disabled_route')
    : !activeVehicle
      ? t('plan_disabled_vehicle')
      : !hasRequiredRouteCoords
        ? t('plan_disabled_select_locations')
      : null;

  // Trigger 2: tap on disabled Plan-Trip area = signal of frustration → show nudge.
  // Wrapper div catches pointerDown even when the inner button is disabled
  // (disabled buttons don't fire click events).
  const handlePlanWrapperPointerDown = useCallback(() => {
    if (canPlan || isPlanning) return;
    try {
      if (typeof window !== 'undefined' && window.sessionStorage.getItem('evi_nudge_shown') === '1') {
        return;
      }
    } catch {
      // fall through and show the nudge anyway
    }
    setShowEviNudge(true);
  }, [canPlan, isPlanning]);

  const planButton = isPlanning ? (
    // Cancel button replaces Plan button while a calc is in flight (per spec §3.3)
    <button
      onClick={handleCancelPlanTrip}
      className="w-full py-3.5 rounded-xl font-bold font-[family-name:var(--font-heading)] text-base transition-all border border-[var(--color-surface-hover)] text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)] active:scale-[0.98]"
    >
      <span className="flex items-center justify-center gap-2">
        <span className="w-4 h-4 border-2 border-[var(--color-foreground)] border-t-transparent rounded-full animate-spin" />
        {t('plan_calculating_label')} · {t('plan_cancel')}
      </span>
    </button>
  ) : (
    <div onPointerDown={handlePlanWrapperPointerDown}>
      <button
        onClick={handlePlanTrip}
        disabled={!canPlan}
        title={disabledReason ?? undefined}
        className={`w-full py-3.5 rounded-xl font-bold font-[family-name:var(--font-heading)] text-base transition-all ${
          canPlan
            ? 'bg-[var(--color-accent)] text-[var(--color-background)] hover:opacity-90 active:scale-[0.98]'
            : 'bg-[var(--color-surface-hover)] text-[var(--color-muted)] cursor-not-allowed opacity-60'
        }`}
      >
        {t('plan_trip_button')}
      </button>
      {!canPlan && disabledReason && (
        <p className="text-xs text-[var(--color-text-secondary)] text-center mt-1.5">{disabledReason}</p>
      )}
    </div>
  );

  const visibleError = error ?? (shareNoticeKey ? t(shareNoticeKey) : null);
  const errorDisplay = visibleError ? (
    <div className="p-3 bg-[var(--color-danger)]/10 text-[var(--color-danger)] rounded-lg text-sm">
      {visibleError}
    </div>
  ) : null;

  const slowPlanningBanner = isSlowPlanning && isPlanning ? (
    <div className="p-3 bg-[var(--color-info)]/10 border border-[var(--color-info)]/30 rounded-lg text-sm text-[var(--color-info)]">
      {t('plan_calc_slow_message')}
    </div>
  ) : null;

  // Timeout banner — shown after TRIP_CALC_ABORT_MS elapses without response.
  // Retry triggers a fresh planTrip; dismiss closes the banner without retrying.
  const timeoutBanner = timedOut ? (
    <div className="p-3 bg-[var(--color-warn)]/10 border border-[var(--color-warn)]/30 rounded-lg text-sm text-[var(--color-warn)] flex items-center justify-between gap-3">
      <span className="flex-1">{t('plan_calc_timeout_message')}</span>
      <div className="flex gap-2 flex-shrink-0">
        <button
          onClick={() => { handleDismissTimeout(); handlePlanTrip(); }}
          className="px-3 py-1.5 rounded-lg bg-[var(--color-warn)] text-[var(--color-background)] text-xs font-semibold hover:opacity-90 transition-opacity"
        >
          {t('plan_calc_timeout_retry')}
        </button>
        <button
          onClick={handleDismissTimeout}
          className="px-2 py-1.5 rounded-lg text-[var(--color-warn)] hover:bg-[var(--color-warn)]/10 transition-colors text-xs"
          aria-label={t('plan_cancel')}
        >
          ✕
        </button>
      </div>
    </div>
  ) : null;

  // Waypoint markers for map components
  const waypointMarkers = waypoints
    .filter(wp => wp.coords)
    .map((wp, i) => ({
      lat: wp.coords!.lat,
      lng: wp.coords!.lng,
      label: String(i + 1),
    }));

  // User location for map markers
  const userLocationForMap = geo.latitude != null && geo.longitude != null
    ? { lat: geo.latitude, lng: geo.longitude }
    : null;

  // Show highlighted eVi station on map even before Stations tab opened, and uncover map on mobile (#242)
  useEffect(() => {
    return onStationHighlight((payload) => {
      setIsEViOpen(false);
      if (isMobile) {
        setBottomSheetSnap({ point: 'peek', trigger: Date.now() });
      }
      if (!payload.station) return;
      const meta = payload.station;
      setNearbyStations((prev) => {
        const exists = prev?.some(
          (s) => s.id === payload.stationId || (s.latitude === payload.latitude && s.longitude === payload.longitude),
        );
        if (exists) return prev;
        const marker: ChargingStationData & { distanceKm: number; isCompatible?: boolean; estimatedChargeTimeMin?: number | null } = {
          id: meta.id ?? payload.stationId,
          name: meta.name,
          address: meta.address ?? '',
          province: '',
          latitude: payload.latitude,
          longitude: payload.longitude,
          chargerTypes: [],
          connectorTypes: meta.connectorTypes ?? [],
          portCount: 0,
          maxPowerKw: meta.maxPowerKw,
          stationType: 'public',
          isVinFastOnly: meta.provider.toLowerCase() === 'vinfast',
          operatingHours: null,
          provider: meta.provider,
          chargingStatus: meta.chargingStatus ?? null,
          parkingFee: null,
          distanceKm: meta.distanceKm ?? 0,
          ...(meta.isCompatible != null ? { isCompatible: meta.isCompatible } : {}),
          ...(meta.estimatedChargeTimeMin !== undefined ? { estimatedChargeTimeMin: meta.estimatedChargeTimeMin } : {}),
        };
        return prev ? [...prev, marker] : [marker];
      });
    });
  }, [isMobile]);

  // Mobile: auto-request geolocation once when Stations tab is opened (300ms debounce).
  // Stop retrying automatically after a denial, error, or manual address choice (#248).
  useEffect(() => {
    if (!isMobile || activeTab !== 'stations') return;
    if (mobileStationsAutoGeoAttemptedRef.current || hasManualNearbyLocation) return;
    if (geo.latitude != null || geo.loading || geo.error != null) return;

    const timer = setTimeout(() => {
      mobileStationsAutoGeoAttemptedRef.current = true;
      geo.requestLocation();
    }, 300);

    return () => clearTimeout(timer);
  }, [isMobile, activeTab, hasManualNearbyLocation, geo.latitude, geo.loading, geo.error, geo.requestLocation]);

  // Map component
  const mapContent = (
    <>
      {activeMapMode === 'mapbox' ? (
        <MapboxMap
          tripPlan={tripPlan}
          waypoints={waypointMarkers}
          precautionaryStopInteractions={precautionaryStopInteractions}
          nearbyStations={nearbyStations}
          userLocation={userLocationForMap}
        />
      ) : (
        <LeafletMap
          tripPlan={tripPlan}
          waypoints={waypointMarkers}
          nearbyStations={nearbyStations}
          userLocation={userLocationForMap}
          onSwitchToEVi={() => { setIsEViOpen(true); handleDesktopTabChange('evi'); }}
        />
      )}
    </>
  );

  // MapLocateButton overlay (shared between mobile and desktop)
  const locateButton = (
    <MapLocateButton
      latitude={geo.latitude}
      longitude={geo.longitude}
      loading={geo.loading}
      error={geo.error as 'permission_denied' | 'position_unavailable' | 'timeout' | null}
      geolocationSupported={geolocationSupported}
      radiusKm={nearbyRadiusKm}
      hideInfoBar={isMobile ? activeTab === 'stations' : desktopSidebarTab === 'stations'}
      suppressAutoFetch={hasManualNearbyLocation || (isMobile ? activeTab === 'stations' : desktopSidebarTab === 'stations')}
      onRequestLocation={() => {
        setHasManualNearbyLocation(false);
        geo.requestLocation();
      }}
      onStationsFound={handleStationsFound}
      onSwitchToStationsTab={handleFindNearbyStations}
    />
  );

  // ─── Mobile Layout ─────────────────────────────────────────
  if (isMobile) {
    return (
      <div className="h-[100dvh] flex flex-col relative">
        <Header />
        <h1 className="sr-only">{t('plan_page_heading')}</h1>
        <ErrorBanner />

        {/* Full-screen map — isolate stacking context so Leaflet z-indexes don't escape */}
        <main className="flex-1 relative isolate z-0">
          {mapContent}
          {locateButton}
        </main>

        {/* Bottom sheet with tabbed controls */}
        <MobileBottomSheet
          initialSnap="half"
          snapTo={bottomSheetSnap}
          onSnapChange={setSheetSnapPoint}
          onSwipeLeft={handleSwipeLeft}
          onSwipeRight={handleSwipeRight}
        >
          <MobileTabBar
            activeTab={activeTab}
            onTabChange={setActiveTab}
            hasVehicle={Boolean(activeVehicle)}
            hasRoute={Boolean(start && effectiveEnd)}
          />

          {/* Tab content */}
          <div className="flex-1 min-h-0 overflow-y-auto" role="tabpanel" id={`tabpanel-${activeTab}`} aria-labelledby={`tab-${activeTab}`}>
            {activeTab === 'route' && (
              <>
                <SampleTripChips start={start} end={end} onPick={handleSampleTripPick} disabled={isPlanning} />
                <TripInput
                  start={start}
                  end={end}
                  onStartChange={handleStartChange}
                  onEndChange={handleEndChange}
                  onStartSelect={handleStartSelect}
                  onEndSelect={handleEndSelect}
                  onRecentTripSelect={handleRecentTripSelect}

                  waypoints={waypoints}
                  onAddWaypoint={handleAddWaypoint}
                  onRemoveWaypoint={handleRemoveWaypoint}
                  onUpdateWaypoint={handleUpdateWaypoint}
                  onReorderWaypoints={handleReorderWaypoints}
                  isLoopTrip={isLoopTrip}
                  onToggleLoop={handleToggleLoop}
                  disabled={isPlanning}
                />
                {(tripPlan || isPlanning) && (
                  <div ref={routeResultRef} data-testid="route-result-anchor" className="scroll-mt-3">
                    <TripSummary tripPlan={tripPlan} isLoading={isPlanning} vehicleEfficiencyWhPerKm={selectedVehicle?.efficiencyWhPerKm ?? null} vehicleBrand={activeVehicle?.brand} vehicleUsableBatteryKwh={selectedVehicle?.usableBatteryKwh} vehicleOfficialRangeKm={activeVehicle?.officialRangeKm} vehicleBatteryCapacityKwh={activeVehicle?.batteryCapacityKwh} vehicleRangeStandard={selectedVehicle?.rangeStandard} onSelectAlternativeStation={handleSelectAlternativeStation} onBackToChat={handleBackToChat} onSelectDepartureTime={setDepartAt} precautionaryStopInteractions={precautionaryStopInteractions} minArrivalPercent={minArrival} />
                  </div>
                )}
                {/* Inline share button for mobile — replaces floating FAB */}
                {tripPlan && !isPlanning && (
                  <div className="pt-2">
                    <ShareButton tripPlan={tripPlan} shareParams={plannedShareParams} />
                  </div>
                )}
              </>
            )}

            {activeTab === 'vehicle' && (
              <BrandModelSelector
                selectedVehicle={selectedVehicle}
                customVehicle={customVehicle}
                onSelect={handleSelectVehicle}
                onCustomCarClick={() => setShowCustomForm(true)}
                disabled={isPlanning}
              />
            )}

            {activeTab === 'battery' && (
              <div className="space-y-3">
                <DepartureTimePicker
                  value={departAt}
                  onChange={setDepartAt}
                  i18n={{
                    label: t('trip_departure_picker_label' as Parameters<typeof t>[0]),
                    resetButton: t('trip_departure_picker_reset' as Parameters<typeof t>[0]),
                    helperFuture: t('trip_departure_picker_helper' as Parameters<typeof t>[0]),
                  }}
                />
                <BatteryStatusPanel
                  vehicle={activeVehicle}
                  currentBattery={currentBattery}
                  minArrival={minArrival}
                  rangeSafetyFactor={rangeSafetyFactor}
                  onCurrentBatteryChange={setCurrentBattery}
                  onMinArrivalChange={setMinArrival}
                  onRangeSafetyFactorChange={handleRSFChange}
                  disabled={isPlanning}
                />
              </div>
            )}

            {activeTab === 'stations' && (
              <NearbyStations
                initialLocation={geo.latitude != null && geo.longitude != null ? { lat: geo.latitude, lng: geo.longitude } : null}
                externalLoading={geo.loading}
                externalError={geo.error}
                radius={nearbyRadiusKm}
                onRadiusChange={setNearbyRadiusKm}
                onManualLocationChange={setHasManualNearbyLocation}
                onStationsChange={handleNearbyPanelStationsChange}
                onRequestLocation={() => {
                  setHasManualNearbyLocation(false);
                  geo.requestLocation();
                }}
              />
            )}

            {activeTab === 'notebook' && (
              <TripNotebook
                store={notebook}
                resolveVehicleName={resolveNotebookVehicleName}
                onReplan={(trip) => {
                  void handleReplanFromNotebook(trip);
                  setActiveTab('route');
                }}
                i18n={notebookI18n}
              />
            )}

            {/* Plan button — only on route/vehicle/battery tabs (stations + notebook don't need one) */}
            {activeTab !== 'stations' && activeTab !== 'notebook' && planButton}
            {activeTab !== 'stations' && activeTab !== 'notebook' && errorDisplay}
            {activeTab !== 'stations' && activeTab !== 'notebook' && slowPlanningBanner}
            {activeTab !== 'stations' && activeTab !== 'notebook' && timeoutBanner}
          </div>
        </MobileBottomSheet>

        {/* eVi FAB + full-screen sheet (mobile only) */}
        {!hideMobileFabs && !isFeedbackOpen && !showCustomForm && (
          <EViFab onOpen={() => setIsEViOpen(true)} isOpen={isEViOpen} />
        )}
        <EViMobileSheet
          isOpen={isEViOpen}
          onClose={() => setIsEViOpen(false)}
          onTripParsed={handleTripParsed}
          onPlanTrip={handleEViPlanTrip}
          onFindNearbyStations={handleFindNearbyStations}
          isPlanning={isPlanning}
        />

        {/* Feedback FAB */}
        <FeedbackFAB
          hidden={hideMobileFabs || isEViOpen || showCustomForm}
          onOpenChange={setIsFeedbackOpen}
        />

        {/* eVi discoverability nudge — one-time-per-session */}
        <EViNudge
          shouldShow={showEviNudge && !hideMobileFabs && !isFeedbackOpen && !showCustomForm}
          onOpenEvi={handleOpenEviFromNudge}
          onDismiss={handleDismissEviNudge}
        />

        {/* Custom vehicle modal */}
        <AddCustomVehicle
          isOpen={showCustomForm}
          onClose={() => setShowCustomForm(false)}
          onSave={handleSaveCustomVehicle}
        />
      </div>
    );
  }

  // ─── Desktop Layout ──────────────────────────────────────
  return (
    <div className="h-screen flex flex-col">
      <Header />
      <h1 className="sr-only">{t('plan_page_heading')}</h1>
      <ErrorBanner />

      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
        {/* Sidebar — 3-tab switcher + content */}
        <aside className="w-full lg:w-[380px] lg:min-w-[380px] flex flex-col overflow-hidden bg-[var(--color-surface)] border-r border-[var(--color-surface-hover)]">
          {/* Desktop tab bar (eVi | Plan Trip | Stations) */}
          <DesktopTabBar activeTab={desktopSidebarTab} onTabChange={handleDesktopTabChange} />

          {/* Sidebar content — 150ms fade-in transition on tab switch */}
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {desktopSidebarTab === 'notebook' ? (
              <div className="animate-fadeIn" role="tabpanel" id="desktop-tabpanel-notebook" aria-labelledby="desktop-tab-notebook">
                <TripNotebook
                  store={notebook}
                  resolveVehicleName={resolveNotebookVehicleName}
                  onReplan={(trip) => {
                    void handleReplanFromNotebook(trip);
                    handleDesktopTabChange('planTrip');
                  }}
                  i18n={notebookI18n}
                />
              </div>
            ) : desktopSidebarTab === 'stations' ? (
              <div className="animate-fadeIn" role="tabpanel" id="desktop-tabpanel-stations" aria-labelledby="desktop-tab-stations">
                <NearbyStations
                  initialLocation={geo.latitude != null && geo.longitude != null ? { lat: geo.latitude, lng: geo.longitude } : null}
                  externalLoading={geo.loading}
                  externalError={geo.error}
                  radius={nearbyRadiusKm}
                  onRadiusChange={setNearbyRadiusKm}
                  onManualLocationChange={setHasManualNearbyLocation}
                  onStationsChange={handleNearbyPanelStationsChange}
                  onRequestLocation={() => {
                    setHasManualNearbyLocation(false);
                    geo.requestLocation();
                  }}
                />
              </div>
            ) : desktopSidebarTab === 'planTrip' ? (
              <div className="space-y-4 animate-fadeIn" role="tabpanel" id="desktop-tabpanel-plan" aria-labelledby="desktop-tab-planTrip">
                <SampleTripChips start={start} end={end} onPick={handleSampleTripPick} disabled={isPlanning} />
                <TripInput
                  start={start}
                  end={end}
                  onStartChange={handleStartChange}
                  onEndChange={handleEndChange}
                  onStartSelect={handleStartSelect}
                  onEndSelect={handleEndSelect}
                  onRecentTripSelect={handleRecentTripSelect}
                  waypoints={waypoints}
                  onAddWaypoint={handleAddWaypoint}
                  onRemoveWaypoint={handleRemoveWaypoint}
                  onUpdateWaypoint={handleUpdateWaypoint}
                  onReorderWaypoints={handleReorderWaypoints}
                  isLoopTrip={isLoopTrip}
                  onToggleLoop={handleToggleLoop}
                  disabled={isPlanning}
                />

                <BrandModelSelector
                  selectedVehicle={selectedVehicle}
                  customVehicle={customVehicle}
                  onSelect={handleSelectVehicle}
                  onCustomCarClick={() => setShowCustomForm(true)}
                  disabled={isPlanning}
                />

                <BatteryStatusPanel
                  vehicle={activeVehicle}
                  currentBattery={currentBattery}
                  minArrival={minArrival}
                  rangeSafetyFactor={rangeSafetyFactor}
                  onCurrentBatteryChange={setCurrentBattery}
                  onMinArrivalChange={setMinArrival}
                  onRangeSafetyFactorChange={handleRSFChange}
                  disabled={isPlanning}
                />

                <DepartureTimePicker
                  value={departAt}
                  onChange={setDepartAt}
                  i18n={{
                    label: t('trip_departure_picker_label' as Parameters<typeof t>[0]),
                    resetButton: t('trip_departure_picker_reset' as Parameters<typeof t>[0]),
                    helperFuture: t('trip_departure_picker_helper' as Parameters<typeof t>[0]),
                  }}
                />

                {planButton}
                {errorDisplay}
                {slowPlanningBanner}
                {timeoutBanner}

                {(tripPlan || isPlanning) && (
                  <div ref={routeResultRef} data-testid="route-result-anchor" className="scroll-mt-3">
                    <TripSummary tripPlan={tripPlan} isLoading={isPlanning} vehicleEfficiencyWhPerKm={selectedVehicle?.efficiencyWhPerKm ?? null} vehicleBrand={activeVehicle?.brand} vehicleUsableBatteryKwh={selectedVehicle?.usableBatteryKwh} vehicleOfficialRangeKm={activeVehicle?.officialRangeKm} vehicleBatteryCapacityKwh={activeVehicle?.batteryCapacityKwh} vehicleRangeStandard={selectedVehicle?.rangeStandard} onSelectAlternativeStation={handleSelectAlternativeStation} onBackToChat={handleBackToChat} onSelectDepartureTime={setDepartAt} precautionaryStopInteractions={precautionaryStopInteractions} minArrivalPercent={minArrival} />
                  </div>
                )}
              </div>
            ) : null}
            {/* eVi stays mounted (hidden) on other tabs so the chat survives tab switches, as on mobile.
                Rendered after the active panel so the hidden chat never comes first in DOM order. */}
            <div role="tabpanel" id="desktop-tabpanel-evi" aria-labelledby="desktop-tab-evi" className={`${desktopSidebarTab === 'evi' ? 'flex' : 'hidden'} flex-col h-full -m-4`}>
              <EVi
                onTripParsed={handleTripParsed}
                onPlanTrip={handleEViPlanTrip}
                onFindNearbyStations={handleFindNearbyStations}
                isPlanning={isPlanning}
                isActive={isClient && desktopTabHydrated && !isMobile && desktopSidebarTab === 'evi'}
              />
            </div>
          </div>
        </aside>

        {/* Map pane — isolate creates a stacking context so Leaflet's
             internal z-indices (200-600) don't leak over fixed modals */}
        <main className="flex-1 relative min-h-[300px] isolate">
          {mapContent}
          {locateButton}
        </main>
      </div>

      {/* Share button */}
      <ShareButton tripPlan={tripPlan} shareParams={plannedShareParams} />

      {/* Feedback FAB */}
      <FeedbackFAB hidden={showCustomForm} onOpenChange={setIsFeedbackOpen} />

      {/* eVi discoverability nudge — one-time-per-session */}
      <EViNudge
        shouldShow={showEviNudge && !isFeedbackOpen && !showCustomForm}
        onOpenEvi={handleOpenEviFromNudge}
        onDismiss={handleDismissEviNudge}
      />

      {/* Custom vehicle modal */}
      <AddCustomVehicle
        isOpen={showCustomForm}
        onClose={() => setShowCustomForm(false)}
        onSave={handleSaveCustomVehicle}
      />
    </div>
  );
}

export default function Home() {
  return (
    <LocaleProvider>
      <MapModeProvider>
        <LocaleTitleSync titleKey="meta_title_plan" />
        <HomeContent />
      </MapModeProvider>
    </LocaleProvider>
  );
}
