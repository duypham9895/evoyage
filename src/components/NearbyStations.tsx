'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocale } from '@/lib/locale';
import { useGeolocation } from '@/hooks/useGeolocation';
import { haversineDistance } from '@/lib/routing/station-finder';
import { getStationStatusKey } from '@/lib/station/status-label-key';
import { hapticLight } from '@/lib/haptics';
import PlaceAutocomplete from '@/components/trip/PlaceAutocomplete';
import type { NominatimResult } from '@/lib/geo/nominatim';
import type { ChargingStationData, LatLng } from '@/types';
import { formatStationName } from '@/lib/stations/format-station-name';

// ── Types ──

interface NearbyStationsProps {
  readonly onNavigateToStation?: (station: ChargingStationData) => void;
  readonly initialLocation?: { readonly lat: number; readonly lng: number } | null;
  /** Triggers a fresh GPS poll on the parent's lifted geolocation. When omitted,
   *  falls back to the internal `useGeolocation` hook. */
  readonly onRequestLocation?: () => void;
  readonly externalLoading?: boolean;
  readonly externalError?: string | null;
  readonly radius?: RadiusKm;
  readonly onRadiusChange?: (radius: RadiusKm) => void;
  readonly onManualLocationChange?: (hasManualLocation: boolean) => void;
  readonly onStationsChange?: (stations: readonly (ChargingStationData & { distanceKm: number })[], radiusKm: RadiusKm) => void;
}

interface StationWithDistance extends ChargingStationData {
  readonly distanceKm: number;
}

// ── Constants ──

const RADIUS_OPTIONS = [2, 5, 10, 25] as const;
export type RadiusKm = (typeof RADIUS_OPTIONS)[number];

const SPEED_OPTIONS = [
  { value: 0, labelKey: 'nearby_all_speeds' as const },
  { value: 50, labelKey: null, label: '50+ kW' },
  { value: 100, labelKey: null, label: '100+ kW' },
  { value: 150, labelKey: null, label: '150+ kW' },
] as const;

const DEFAULT_RADIUS: RadiusKm = 5;

// ── Helpers ──

/**
 * Calculate bounding box from center point and radius in km.
 * 1 degree latitude ~ 111 km; 1 degree longitude varies by latitude.
 */
function boundsFromRadius(center: LatLng, radiusKm: number): string {
  const latDelta = radiusKm / 111;
  const lngDelta = radiusKm / (111 * Math.cos((center.lat * Math.PI) / 180));

  const lat1 = center.lat - latDelta;
  const lng1 = center.lng - lngDelta;
  const lat2 = center.lat + latDelta;
  const lng2 = center.lng + lngDelta;

  return `${lat1},${lng1},${lat2},${lng2}`;
}

function truncateAddress(address: string): string {
  const parts = address.split(',').map((p) => p.trim());
  if (parts.length >= 2) {
    return `${parts[parts.length - 2]}, ${parts[parts.length - 1]}`;
  }
  return parts[0] ?? address;
}

function getStatusColor(statusKey: string): string {
  switch (statusKey) {
    case 'nearby_active': return 'text-green-500';
    case 'nearby_busy': return 'text-amber-500';
    case 'nearby_inactive': return 'text-red-400';
    default: return 'text-[var(--color-text-secondary)]';
  }
}

function openGoogleMapsDirections(lat: number, lng: number): void {
  const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function getUniqueConnectorTypes(stations: readonly ChargingStationData[]): readonly string[] {
  const connectors = new Set<string>();
  for (const station of stations) {
    for (const ct of station.connectorTypes) {
      connectors.add(ct);
    }
  }
  return Array.from(connectors).sort();
}

function getUniqueProviders(stations: readonly ChargingStationData[]): readonly string[] {
  const providers = new Set<string>();
  for (const station of stations) {
    if (station.provider) {
      providers.add(station.provider);
    }
  }
  return Array.from(providers).sort();
}

// ── Sub-components ──

function RadiusSelector({
  radius,
  onRadiusChange,
}: {
  readonly radius: RadiusKm;
  readonly onRadiusChange: (r: RadiusKm) => void;
}) {
  const { t } = useLocale();

  return (
    <div className="space-y-1.5">
      <p className="text-xs text-[var(--color-text-secondary)]">{t('nearby_radius' as Parameters<typeof t>[0])}</p>
      <div className="flex gap-1.5">
        {RADIUS_OPTIONS.map((r) => (
          <button
            key={r}
            onClick={() => { hapticLight(); onRadiusChange(r); }}
            className={`flex-1 py-2 rounded-lg text-xs font-medium transition-all ${
              radius === r
                ? 'bg-[var(--color-accent)] text-[var(--color-background)] font-semibold'
                : 'bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:text-[var(--color-foreground)]'
            }`}
          >
            {r} km
          </button>
        ))}
      </div>
    </div>
  );
}

function FilterPanel({
  isOpen,
  onToggleOpen,
  connectorTypes,
  selectedConnectors,
  onToggleConnector,
  minSpeed,
  onMinSpeedChange,
  providers,
  selectedProviders,
  onToggleProvider,
  onClearFilters,
}: {
  readonly isOpen: boolean;
  readonly onToggleOpen: () => void;
  readonly connectorTypes: readonly string[];
  readonly selectedConnectors: ReadonlySet<string>;
  readonly onToggleConnector: (ct: string) => void;
  readonly minSpeed: number;
  readonly onMinSpeedChange: (speed: number) => void;
  readonly providers: readonly string[];
  readonly selectedProviders: ReadonlySet<string>;
  readonly onToggleProvider: (provider: string) => void;
  readonly onClearFilters: () => void;
}) {
  const { t } = useLocale();

  const activeFilterCount =
    selectedConnectors.size + (minSpeed > 0 ? 1 : 0) + selectedProviders.size;

  return (
    <div className="space-y-2">
      <button
        onClick={() => { hapticLight(); onToggleOpen(); }}
        className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-foreground)] transition-colors"
      >
        <span>{t('nearby_filters' as Parameters<typeof t>[0])}</span>
        {activeFilterCount > 0 && (
          <span className="px-1.5 py-0.5 rounded-full bg-[var(--color-accent)] text-[var(--color-background)] text-[10px] font-semibold">
            {activeFilterCount}
          </span>
        )}
        <span className="text-[10px]">{isOpen ? '▲' : '▼'}</span>
      </button>

      {isOpen && (
        <div className="space-y-3 p-3 rounded-xl bg-[var(--color-surface)] border border-[var(--color-muted)]/10">
          {/* Connector types */}
          {connectorTypes.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-[var(--color-text-secondary)]">
                {t('nearby_connector_type' as Parameters<typeof t>[0])}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {connectorTypes.map((ct) => (
                  <button
                    key={ct}
                    onClick={() => { hapticLight(); onToggleConnector(ct); }}
                    className={`px-2.5 py-1.5 rounded-full text-xs transition-all ${
                      selectedConnectors.has(ct)
                        ? 'bg-[var(--color-accent)] text-[var(--color-background)]'
                        : 'bg-[var(--color-background)] text-[var(--color-text-secondary)] hover:text-[var(--color-foreground)] border border-[var(--color-muted)]/20'
                    }`}
                  >
                    {ct}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Min charging speed */}
          <div className="space-y-1.5">
            <p className="text-xs text-[var(--color-text-secondary)]">kW</p>
            <div className="flex flex-wrap gap-1.5">
              {SPEED_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => { hapticLight(); onMinSpeedChange(opt.value); }}
                  className={`px-2.5 py-1.5 rounded-full text-xs transition-all ${
                    minSpeed === opt.value
                      ? 'bg-[var(--color-accent)] text-[var(--color-background)]'
                      : 'bg-[var(--color-background)] text-[var(--color-text-secondary)] hover:text-[var(--color-foreground)] border border-[var(--color-muted)]/20'
                  }`}
                >
                  {opt.labelKey ? t(opt.labelKey as Parameters<typeof t>[0]) : opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Providers */}
          {providers.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-[var(--color-text-secondary)]">
                {t('nearby_provider' as Parameters<typeof t>[0])}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {providers.map((p) => (
                  <button
                    key={p}
                    onClick={() => { hapticLight(); onToggleProvider(p); }}
                    className={`px-2.5 py-1.5 rounded-full text-xs transition-all ${
                      selectedProviders.has(p)
                        ? 'bg-[var(--color-accent)] text-[var(--color-background)]'
                        : 'bg-[var(--color-background)] text-[var(--color-text-secondary)] hover:text-[var(--color-foreground)] border border-[var(--color-muted)]/20'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={() => { hapticLight(); onClearFilters(); }}
              className="min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-[var(--color-accent)] hover:underline underline-offset-2"
            >
              {t('nearby_clear_filters' as Parameters<typeof t>[0])}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function StationCard({
  station,
  onNavigate,
}: {
  readonly station: StationWithDistance;
  readonly onNavigate: () => void;
}) {
  const { t } = useLocale();
  const statusKey = getStationStatusKey(station.chargingStatus);
  const statusColor = getStatusColor(statusKey);

  return (
    <div className="p-4 rounded-xl bg-[var(--color-surface)] border border-[var(--color-muted)]/10 space-y-2.5">
      {/* Header: name + distance */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-[var(--color-foreground)] leading-tight">
            {formatStationName(station.name)}
          </h3>
          <p className="text-xs text-[var(--color-text-secondary)] mt-0.5" title={station.address}>
            {truncateAddress(station.address)}
          </p>
        </div>
        <span className="flex-shrink-0 text-xs font-medium text-[var(--color-accent)]">
          {t('nearby_km_away' as Parameters<typeof t>[0], { distance: station.distanceKm.toFixed(1) })}
        </span>
      </div>

      {/* Details row */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--color-text-secondary)]">
        <span>{station.provider}</span>
        {station.maxPowerKw > 0 && <span>{station.maxPowerKw} kW</span>}
        {station.portCount > 0 && (
          <span>{t('nearby_ports' as Parameters<typeof t>[0], { count: station.portCount })}</span>
        )}
        <span className={statusColor}>
          {t(statusKey as Parameters<typeof t>[0])}
        </span>
      </div>

      {/* Connector pills */}
      {station.connectorTypes.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {station.connectorTypes.map((ct) => (
            <span
              key={ct}
              className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--color-background)] text-[var(--color-text-secondary)] border border-[var(--color-muted)]/15"
            >
              {ct}
            </span>
          ))}
        </div>
      )}

      {/* Navigate button */}
      <button
        onClick={onNavigate}
        className="w-full py-2.5 rounded-xl text-sm font-medium bg-[var(--color-accent)] text-[var(--color-background)] hover:opacity-90 active:scale-[0.98] transition-all"
      >
        {t('nearby_navigate' as Parameters<typeof t>[0])}
      </button>
    </div>
  );
}

// ── Main Component ──

export default function NearbyStations({
  onNavigateToStation,
  initialLocation,
  onRequestLocation,
  externalLoading,
  externalError,
  radius: controlledRadius,
  onRadiusChange,
  onManualLocationChange,
  onStationsChange,
}: NearbyStationsProps) {
  const { t } = useLocale();
  const internalGeo = useGeolocation();

  // Use initialLocation if provided, otherwise fall back to internal geolocation
  const hasExternalLocation = initialLocation != null;
  const geoLatitude = hasExternalLocation ? initialLocation.lat : internalGeo.latitude;
  const geoLongitude = hasExternalLocation ? initialLocation.lng : internalGeo.longitude;
  const geoLoading = hasExternalLocation ? false : (externalLoading ?? internalGeo.loading);
  const geoError = hasExternalLocation ? null : (externalError ?? internalGeo.error);
  const requestLocation = internalGeo.requestLocation;
  const clearError = internalGeo.clearError;

  // Search-by-address state — overrides GPS location when set
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLocation, setSearchLocation] = useState<LatLng | null>(null);

  // Effective location: search override > GPS/external
  const latitude = searchLocation?.lat ?? geoLatitude;
  const longitude = searchLocation?.lng ?? geoLongitude;

  // State
  const [uncontrolledRadius, setUncontrolledRadius] = useState<RadiusKm>(DEFAULT_RADIUS);
  const radius = controlledRadius ?? uncontrolledRadius;
  const [stations, setStations] = useState<readonly ChargingStationData[]>([]);
  const [loadedRadius, setLoadedRadius] = useState<RadiusKm | null>(null);
  const loadedLocationKeyRef = useRef<string | null>(null);
  const [fetchLoading, setFetchLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  // Filters
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedConnectors, setSelectedConnectors] = useState<ReadonlySet<string>>(new Set());
  const [minSpeed, setMinSpeed] = useState(0);
  const [selectedProviders, setSelectedProviders] = useState<ReadonlySet<string>>(new Set());

  // Derived: union of raw data and currently selected filters so active chips
  // stay visible and removable after shrinking radius (#249).
  const connectorTypes = useMemo(() => {
    const merged = new Set<string>(getUniqueConnectorTypes(stations));
    for (const ct of selectedConnectors) merged.add(ct);
    return Array.from(merged).sort();
  }, [stations, selectedConnectors]);

  const providers = useMemo(() => {
    const merged = new Set<string>(getUniqueProviders(stations));
    for (const p of selectedProviders) merged.add(p);
    return Array.from(merged).sort();
  }, [stations, selectedProviders]);

  const locationKey = latitude !== null && longitude !== null ? `${latitude},${longitude}` : null;

  // Fetch stations when location + radius change
  useEffect(() => {
    if (latitude === null || longitude === null || locationKey === null) return;

    const controller = new AbortController();
    const center: LatLng = { lat: latitude, lng: longitude };
    const bounds = boundsFromRadius(center, radius);

    // Pre-existing fetch-loading pattern. Newer Next ESLint flags this as
    // `react-hooks/set-state-in-effect`, but flipping loading=true before an
    // async fetch is intentional here. Cleanup tracked separately.
    /* eslint-disable react-hooks/set-state-in-effect */
    if (loadedLocationKeyRef.current !== null && loadedLocationKeyRef.current !== locationKey) {
      setStations([]);
      setLoadedRadius(null);
    }
    setFetchLoading(true);
    setFetchError(null);
    /* eslint-enable react-hooks/set-state-in-effect */

    fetch(`/api/stations?bounds=${bounds}`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: { stations: ChargingStationData[] }) => {
        if (controller.signal.aborted) return;
        setStations(data.stations);
        setLoadedRadius(radius);
        loadedLocationKeyRef.current = locationKey;
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setFetchError(err instanceof Error ? err.message : 'Failed to fetch stations');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setFetchLoading(false);
        }
      });

    return () => controller.abort();
  }, [latitude, longitude, locationKey, radius, retryNonce]);

  const effectiveRadius = fetchError && loadedRadius !== null ? loadedRadius : radius;

  // Compute filtered + sorted stations with distance
  const filteredStations: readonly StationWithDistance[] = useMemo(() => {
    if (latitude === null || longitude === null) return [];
    const center: LatLng = { lat: latitude, lng: longitude };

    return stations
      .map((s) => ({
        ...s,
        distanceKm: haversineDistance(center, { lat: s.latitude, lng: s.longitude }),
      }))
      .filter((s) => s.distanceKm <= effectiveRadius)
      .filter((s) => selectedConnectors.size === 0 || s.connectorTypes.some((ct) => selectedConnectors.has(ct)))
      .filter((s) => s.maxPowerKw >= minSpeed)
      .filter((s) => selectedProviders.size === 0 || selectedProviders.has(s.provider))
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [stations, latitude, longitude, effectiveRadius, selectedConnectors, minSpeed, selectedProviders]);

  const hasLocation = latitude !== null && longitude !== null;

  // Sync filtered stations + active radius back to the map (#251).
  useEffect(() => {
    if (!hasLocation || fetchLoading) return;
    if (loadedRadius !== null) {
      onStationsChange?.(filteredStations, loadedRadius);
    } else if (fetchError) {
      onStationsChange?.([], radius);
    }
  }, [hasLocation, fetchLoading, fetchError, loadedRadius, radius, filteredStations, onStationsChange]);

  // Handlers
  const handleToggleConnector = useCallback((ct: string) => {
    setSelectedConnectors((prev) => {
      const next = new Set(prev);
      if (next.has(ct)) {
        next.delete(ct);
      } else {
        next.add(ct);
      }
      return next;
    });
  }, []);

  const handleToggleProvider = useCallback((provider: string) => {
    setSelectedProviders((prev) => {
      const next = new Set(prev);
      if (next.has(provider)) {
        next.delete(provider);
      } else {
        next.add(provider);
      }
      return next;
    });
  }, []);

  const handleClearFilters = useCallback(() => {
    setSelectedConnectors(new Set());
    setMinSpeed(0);
    setSelectedProviders(new Set());
  }, []);

  const handleNavigate = useCallback((station: ChargingStationData) => {
    hapticLight();
    onNavigateToStation?.(station);
    openGoogleMapsDirections(station.latitude, station.longitude);
  }, [onNavigateToStation]);

  const handleRadiusChange = useCallback((r: RadiusKm) => {
    if (controlledRadius === undefined) {
      setUncontrolledRadius(r);
    }
    onRadiusChange?.(r);
  }, [controlledRadius, onRadiusChange]);

  // Search-by-address handlers
  const handleSearchSelect = useCallback((result: NominatimResult) => {
    hapticLight();
    setSearchLocation({ lat: result.lat, lng: result.lng });
    setSearchQuery(result.displayName);
    onManualLocationChange?.(true);
  }, [onManualLocationChange]);

  const handleResetToGps = useCallback(() => {
    hapticLight();
    setSearchLocation(null);
    setSearchQuery('');
    onManualLocationChange?.(false);
    // Refresh GPS — prefer the parent's lifted geolocation when wired,
    // otherwise fall back to the internal hook.
    if (onRequestLocation) {
      onRequestLocation();
    } else {
      requestLocation();
    }
  }, [onManualLocationChange, onRequestLocation, requestLocation]);

  const isLoading = geoLoading || fetchLoading;

  // Geolocation error messages
  const geoErrorMessage = useMemo(() => {
    if (!geoError) return null;
    return t('nearby_location_denied' as Parameters<typeof t>[0]);
  }, [geoError, t]);

  return (
    <div className="space-y-4">
      {/* Title */}
      <h2 className="text-base font-bold font-[family-name:var(--font-heading)] text-[var(--color-foreground)]">
        {hasLocation
          ? t('nearby_title' as Parameters<typeof t>[0])
          : t('nearby_empty_heading' as Parameters<typeof t>[0])}
      </h2>

      {/* Location request + search-by-address (shown when no location yet) */}
      {!hasLocation && !isLoading && (
        <div className="space-y-3">
          <button
            onClick={() => {
              hapticLight();
              clearError();
              onManualLocationChange?.(false);
              if (onRequestLocation) {
                onRequestLocation();
              } else {
                requestLocation();
              }
            }}
            className="w-full py-3.5 rounded-xl font-bold font-[family-name:var(--font-heading)] text-sm bg-[var(--color-accent)] text-[var(--color-background)] hover:opacity-90 active:scale-[0.98] transition-all"
          >
            {t('nearby_empty_use_location' as Parameters<typeof t>[0])}
          </button>

          {geoErrorMessage && (
            <div className="space-y-2">
              <div className="p-3 rounded-lg bg-[var(--color-danger)]/10 text-[var(--color-danger)] text-sm">
                {geoErrorMessage}
              </div>
              <p className="text-xs text-[var(--color-text-secondary)] text-center">
                {t('nearby_gps_denied_redirect' as Parameters<typeof t>[0])}
              </p>
            </div>
          )}

          <p className="text-xs text-[var(--color-text-secondary)] text-center">
            {t('nearby_empty_or_search' as Parameters<typeof t>[0])}
          </p>

          <PlaceAutocomplete
            value={searchQuery}
            onChange={setSearchQuery}
            onSelect={handleSearchSelect}
            placeholder={t('nearby_empty_search_placeholder' as Parameters<typeof t>[0])}
            label={t('nearby_empty_or_search' as Parameters<typeof t>[0])}
          />
        </div>
      )}

      {/* Loading state */}
      {isLoading && (
        <div className="flex items-center justify-center py-8">
          <div className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)]">
            <span className="w-4 h-4 border-2 border-[var(--color-accent)] border-t-transparent rounded-full animate-spin" />
            {t('nearby_searching' as Parameters<typeof t>[0])}
          </div>
        </div>
      )}

      {/* Main content (after location acquired) */}
      {hasLocation && !isLoading && (
        <div className="space-y-4">
          {/* Search-by-address (active state) + persistent locate-me button */}
          <div className="space-y-2">
            <PlaceAutocomplete
              value={searchQuery}
              onChange={setSearchQuery}
              onSelect={handleSearchSelect}
              placeholder={t('nearby_empty_search_placeholder' as Parameters<typeof t>[0])}
              label={t('nearby_empty_or_search' as Parameters<typeof t>[0])}
            />
            <button
              onClick={handleResetToGps}
              className="w-full py-2 rounded-lg text-xs font-medium border border-[var(--color-accent)]/40 text-[var(--color-accent)] hover:bg-[var(--color-accent)]/10 active:scale-[0.98] transition-all"
            >
              {t('nearby_empty_use_location' as Parameters<typeof t>[0])}
            </button>
          </div>

          {/* Radius selector */}
          <RadiusSelector radius={radius} onRadiusChange={handleRadiusChange} />

          {/* Filters */}
          <FilterPanel
            isOpen={filtersOpen}
            onToggleOpen={() => setFiltersOpen((prev) => !prev)}
            connectorTypes={connectorTypes}
            selectedConnectors={selectedConnectors}
            onToggleConnector={handleToggleConnector}
            minSpeed={minSpeed}
            onMinSpeedChange={setMinSpeed}
            providers={providers}
            selectedProviders={selectedProviders}
            onToggleProvider={handleToggleProvider}
            onClearFilters={handleClearFilters}
          />

          {/* Fetch error */}
          {fetchError && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-[var(--color-danger)]/10 text-[var(--color-danger)] text-sm space-y-2"
            >
              <p>
                {t('nearby_radius_fetch_error' as Parameters<typeof t>[0], { radius: String(radius) })}
              </p>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="min-h-[36px] px-3 py-2 rounded-lg text-xs font-semibold bg-[var(--color-surface)] text-[var(--color-foreground)] border border-[var(--color-surface-hover)] hover:bg-[var(--color-surface-hover)] transition-colors"
              >
                {t('plan_calc_timeout_retry' as Parameters<typeof t>[0])}
              </button>
            </div>
          )}

          {/* Stale-radius disclosure when keeping previous successful results */}
          {fetchError && loadedRadius !== null && loadedRadius !== radius && filteredStations.length > 0 && (
            <p className="text-xs text-[var(--color-warn)]">
              {t('nearby_showing_last_loaded_radius' as Parameters<typeof t>[0], { radius: String(loadedRadius) })}
            </p>
          )}

          {/* Results count */}
          {!fetchError && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-[var(--color-text-secondary)]">
                {filteredStations.length === 0
                  ? t('nearby_no_results' as Parameters<typeof t>[0], { radius: String(radius) })
                  : t('nearby_results_count' as Parameters<typeof t>[0], { count: String(filteredStations.length) })}
              </p>
              {filteredStations.length === 0 && (selectedConnectors.size > 0 || minSpeed > 0 || selectedProviders.size > 0) && (
                <button
                  type="button"
                  onClick={() => { hapticLight(); handleClearFilters(); }}
                  className="shrink-0 min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-[var(--color-accent)] hover:underline underline-offset-2"
                >
                  {t('nearby_clear_filters' as Parameters<typeof t>[0])}
                </button>
              )}
            </div>
          )}

          {/* Station list */}
          <div className="space-y-3">
            {filteredStations.map((station) => (
              <StationCard
                key={station.id}
                station={station}
                onNavigate={() => handleNavigate(station)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
