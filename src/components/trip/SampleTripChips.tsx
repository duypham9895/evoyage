'use client';

import { useLocale } from '@/lib/locale';

export interface SampleTripPick {
  readonly start: string;
  readonly end: string;
  readonly startCoords: { readonly lat: number; readonly lng: number };
  readonly endCoords: { readonly lat: number; readonly lng: number };
}

interface SampleTripChipsProps {
  readonly start: string;
  readonly end: string;
  readonly onPick: (trip: SampleTripPick) => void;
  readonly disabled?: boolean;
}

const SAMPLE_TRIPS = [
  {
    startKey: 'sample_trip_hcm_dalat_start',
    endKey: 'sample_trip_hcm_dalat_end',
    startCoords: { lat: 10.7769, lng: 106.7009 },
    endCoords: { lat: 11.9404, lng: 108.4583 },
  },
  {
    startKey: 'sample_trip_hcm_vungtau_start',
    endKey: 'sample_trip_hcm_vungtau_end',
    startCoords: { lat: 10.7769, lng: 106.7009 },
    endCoords: { lat: 10.3460, lng: 107.0843 },
  },
  {
    startKey: 'sample_trip_hanoi_halong_start',
    endKey: 'sample_trip_hanoi_halong_end',
    startCoords: { lat: 21.0285, lng: 105.8542 },
    endCoords: { lat: 20.9599, lng: 107.0425 },
  },
  {
    startKey: 'sample_trip_danang_hue_start',
    endKey: 'sample_trip_danang_hue_end',
    startCoords: { lat: 16.0544, lng: 108.2022 },
    endCoords: { lat: 16.4637, lng: 107.5909 },
  },
] as const;

export default function SampleTripChips({ start, end, onPick, disabled = false }: SampleTripChipsProps) {
  const { t } = useLocale();

  if (start.trim().length > 0 || end.trim().length > 0) {
    return null;
  }

  const sectionLabel = t('sample_trip_chips_label');

  return (
    <div className="space-y-2">
      <p className="text-xs text-[var(--color-text-secondary)] font-medium">{sectionLabel}</p>
      <div
        className="flex flex-nowrap gap-2 overflow-x-auto -mx-1 px-1 pb-1"
        aria-label={sectionLabel}
        style={{ scrollbarWidth: 'none' }}
      >
        {SAMPLE_TRIPS.map(({ startKey, endKey, startCoords, endCoords }) => {
          const startLabel = t(startKey as Parameters<typeof t>[0]);
          const endLabel = t(endKey as Parameters<typeof t>[0]);
          return (
            <button
              key={startKey}
              type="button"
              onClick={() => onPick({ start: startLabel, end: endLabel, startCoords, endCoords })}
              disabled={disabled}
              className="flex-shrink-0 inline-flex items-center min-h-[40px] px-3.5 py-2 rounded-full bg-[var(--color-accent-subtle)] border border-[var(--color-accent)]/20 text-[var(--color-accent)] text-sm font-medium hover:bg-[var(--color-accent)]/20 active:scale-[0.98] transition-all whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-[var(--color-accent-subtle)]"
            >
              {startLabel} → {endLabel}
            </button>
          );
        })}
      </div>
    </div>
  );
}
