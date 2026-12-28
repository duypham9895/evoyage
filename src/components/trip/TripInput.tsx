'use client';

import { useCallback, useState, useEffect } from 'react';
import { useLocale } from '@/lib/locale';
import PlaceAutocomplete from './PlaceAutocomplete';
import WaypointInput from './WaypointInput';
import type { WaypointData } from './WaypointInput';
import type { NominatimResult } from '@/lib/geo/nominatim';
import { isValidCoordinate } from '@/lib/geo/coordinate-validation';

export interface RecentTripEntry {
  readonly start: string;
  readonly end: string;
  readonly startCoords?: { readonly lat: number; readonly lng: number } | null;
  readonly endCoords?: { readonly lat: number; readonly lng: number } | null;
  readonly vehicleName?: string | null;
  readonly timestamp: number;
}

function isValidCoord(value: unknown): value is { lat: number; lng: number } {
  if (typeof value !== 'object' || value === null) return false;
  const lat = (value as Record<string, unknown>).lat;
  const lng = (value as Record<string, unknown>).lng;
  return typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && isValidCoordinate(lat, lng);
}

interface TripInputProps {
  readonly start: string;
  readonly end: string;
  readonly onStartChange: (value: string) => void;
  readonly onEndChange: (value: string) => void;
  readonly onStartSelect?: (result: NominatimResult) => void;
  readonly onEndSelect?: (result: NominatimResult) => void;
  readonly onRecentTripSelect?: (trip: RecentTripEntry) => void;
  // Waypoint props (optional for backward compatibility)
  readonly waypoints?: readonly WaypointData[];
  readonly onAddWaypoint?: (afterIndex: number) => void;
  readonly onRemoveWaypoint?: (index: number) => void;
  readonly onUpdateWaypoint?: (index: number, name: string, coords: { lat: number; lng: number } | null) => void;
  readonly onReorderWaypoints?: (fromIndex: number, toIndex: number) => void;
  readonly isLoopTrip?: boolean;
  readonly onToggleLoop?: () => void;
  readonly disabled?: boolean;
}

/** Shorten Nominatim display name to first 2-3 meaningful parts */
function shortenDisplayName(name: string): string {
  const parts = name.split(', ');
  // Remove country (last part) and zip code-like parts
  const meaningful = parts.filter(p => !/^\d{4,}$/.test(p.trim()) && p.trim() !== 'Việt Nam' && p.trim() !== 'Vietnam');
  // Keep first 2-3 parts for a concise display
  return meaningful.slice(0, Math.min(meaningful.length, 3)).join(', ');
}

export default function TripInput({
  start,
  end,
  onStartChange,
  onEndChange,
  onStartSelect,
  onEndSelect,
  onRecentTripSelect,
  waypoints,
  onAddWaypoint,
  onRemoveWaypoint,
  onUpdateWaypoint,
  onReorderWaypoints,
  isLoopTrip = false,
  onToggleLoop,
  disabled = false,
}: TripInputProps) {
  const { t } = useLocale();

  const handleStartSelect = useCallback(
    (result: NominatimResult) => {
      onStartChange(shortenDisplayName(result.displayName));
      onStartSelect?.(result);
    },
    [onStartChange, onStartSelect],
  );

  const handleEndSelect = useCallback(
    (result: NominatimResult) => {
      onEndChange(shortenDisplayName(result.displayName));
      onEndSelect?.(result);
    },
    [onEndChange, onEndSelect],
  );

  const hasWaypoints = waypoints && onAddWaypoint && onRemoveWaypoint && onUpdateWaypoint && onReorderWaypoints && onToggleLoop;

  return (
    <div className="space-y-3">
      <h2 className="text-sm font-semibold font-[family-name:var(--font-heading)] text-[var(--color-text-secondary)] uppercase tracking-wider">
        {t('trip_route')}
      </h2>

      <div className="space-y-2">
        {/* Start point */}
        <PlaceAutocomplete
          value={start}
          onChange={onStartChange}
          onSelect={handleStartSelect}
          label={t('starting_point')}
          placeholder={t('starting_point_placeholder')}
          showGpsButton
          disabled={disabled}
        />

        <div className="flex justify-center">
          <div className="w-px h-4 bg-[var(--color-surface-hover)]" />
        </div>

        {/* Waypoints (if enabled) */}
        {hasWaypoints && (
          <>
            <WaypointInput
              waypoints={waypoints}
              onAdd={onAddWaypoint}
              onRemove={onRemoveWaypoint}
              onUpdate={onUpdateWaypoint}
              onReorder={onReorderWaypoints}
              isLoopTrip={isLoopTrip}
              onToggleLoop={onToggleLoop}
              startName={start}
              disabled={disabled}
            />
            <div className="flex justify-center">
              <div className="w-px h-4 bg-[var(--color-surface-hover)]" />
            </div>
          </>
        )}

        {/* End point */}
        {isLoopTrip && start ? (
          <div className="p-3 bg-[var(--color-surface)] rounded-lg border border-[var(--color-accent)]/30 text-sm text-[var(--color-accent)]">
            ↻ {t('waypoints_return_to', { name: start })}
          </div>
        ) : (
          <PlaceAutocomplete
            value={end}
            onChange={onEndChange}
            onSelect={handleEndSelect}
            label={t('destination')}
            placeholder={t('destination_placeholder')}
            disabled={disabled}
          />
        )}
      </div>

      {/* Recent trips — show when both inputs are empty */}
      {!start && !end && (
        <RecentTrips
          onSelect={(trip) => {
            if (onRecentTripSelect) {
              onRecentTripSelect(trip);
            } else {
              onStartChange(trip.start);
              onEndChange(trip.end);
            }
          }}
        />
      )}
    </div>
  );
}

/** Recent trips saved in localStorage */
function RecentTrips({ onSelect }: { readonly onSelect: (trip: RecentTripEntry) => void }) {
  const { t } = useLocale();
  const [trips, setTrips] = useState<readonly RecentTripEntry[]>([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('ev-recent-trips') ?? '[]');
      if (!Array.isArray(saved)) return;
      const valid = saved
        .filter(
          (item: unknown): item is RecentTripEntry =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as Record<string, unknown>).start === 'string' &&
            typeof (item as Record<string, unknown>).end === 'string',
        )
        .map((item) => ({
          ...item,
          startCoords: isValidCoord(item.startCoords) ? item.startCoords : null,
          endCoords: isValidCoord(item.endCoords) ? item.endCoords : null,
        }));
      // localStorage is an external system; reading on mount via useEffect is the
      // hydration-safe pattern in 'use client' (a useState initializer would mismatch SSR).
      if (valid.length > 0) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setTrips(valid.slice(0, 3));
      }
    } catch { /* ignore corrupted localStorage */ }
  }, []);

  if (trips.length === 0) return null;

  return (
    <div className="mt-3">
      <div className="text-xs text-[var(--color-text-secondary)] mb-2">{t('recent_trips' as Parameters<typeof t>[0])}</div>
      <div className="space-y-1.5">
        {trips.map((trip, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onSelect(trip)}
            className="w-full text-left px-3 py-2.5 rounded-lg bg-[var(--color-background)] border border-[var(--color-surface-hover)] hover:border-[var(--color-accent)]/30 transition-colors"
          >
            <div className="text-sm truncate" title={`${trip.start} → ${trip.end}`}>
              {trip.start.split(',')[0]} → {trip.end.split(',')[0]}
            </div>
            {trip.vehicleName && (
              <div className="text-xs text-[var(--color-text-secondary)] mt-0.5">{trip.vehicleName}</div>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
