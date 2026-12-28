'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/lib/locale';
import PlaceAutocomplete from './PlaceAutocomplete';
import type { NominatimResult } from '@/lib/geo/nominatim';

export interface WaypointData {
  readonly name: string;
  readonly coords: { readonly lat: number; readonly lng: number } | null;
}

interface WaypointInputProps {
  readonly waypoints: readonly WaypointData[];
  readonly onAdd: (afterIndex: number) => void;
  readonly onRemove: (index: number) => void;
  readonly onUpdate: (index: number, name: string, coords: { lat: number; lng: number } | null) => void;
  readonly onReorder: (fromIndex: number, toIndex: number) => void;
  readonly isLoopTrip: boolean;
  readonly onToggleLoop: () => void;
  readonly startName: string;
  readonly disabled?: boolean;
}

const MAX_WAYPOINTS = 5;

export default function WaypointInput({
  waypoints,
  onAdd,
  onRemove,
  onUpdate,
  onReorder,
  isLoopTrip,
  onToggleLoop,
  startName,
  disabled = false,
}: WaypointInputProps) {
  const { t } = useLocale();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const handleRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const [keyState, setKeyState] = useState<{ nextId: number; keys: string[] }>(() => ({
    nextId: waypoints.length,
    keys: waypoints.map((_, idx) => `wp-${idx}`),
  }));

  let rowKeys = keyState.keys;
  if (rowKeys.length !== waypoints.length) {
    let nextId = keyState.nextId;
    const adjusted = rowKeys.slice(0, waypoints.length);
    while (adjusted.length < waypoints.length) {
      adjusted.push(`wp-${nextId++}`);
    }
    rowKeys = adjusted;
    setKeyState({ nextId, keys: adjusted });
  }

  useEffect(() => {
    const target = pendingFocusIndexRef.current;
    if (target === null) return;
    pendingFocusIndexRef.current = null;
    handleRefs.current[target]?.focus();
  }, [waypoints]);

  const handleAddWithKey = useCallback(
    (afterIndex: number) => {
      setKeyState((prev) => {
        const keys = [...prev.keys];
        keys.splice(afterIndex + 1, 0, `wp-${prev.nextId}`);
        return { nextId: prev.nextId + 1, keys };
      });
      onAdd(afterIndex);
    },
    [onAdd],
  );

  const handleRemoveWithKey = useCallback(
    (index: number) => {
      setKeyState((prev) => ({
        ...prev,
        keys: prev.keys.filter((_, idx) => idx !== index),
      }));
      onRemove(index);
    },
    [onRemove],
  );

  const handleReorderWithKey = useCallback(
    (fromIndex: number, toIndex: number) => {
      setKeyState((prev) => {
        const keys = [...prev.keys];
        const [moved] = keys.splice(fromIndex, 1);
        if (moved === undefined) return prev;
        keys.splice(toIndex, 0, moved);
        return { ...prev, keys };
      });
      onReorder(fromIndex, toIndex);
    },
    [onReorder],
  );

  const handleSelect = useCallback(
    (index: number, result: NominatimResult) => {
      onUpdate(index, result.displayName, { lat: result.lat, lng: result.lng });
    },
    [onUpdate],
  );

  const handleTextChange = useCallback(
    (index: number, value: string) => {
      onUpdate(index, value, null);
    },
    [onUpdate],
  );

  return (
    <div className="space-y-1">
      {/* Waypoint inputs */}
      {waypoints.map((wp, i) => (
        <div key={rowKeys[i]}>
          {/* Add button before this waypoint */}
          {i === 0 && waypoints.length < MAX_WAYPOINTS && (
            <AddStopButton onClick={() => handleAddWithKey(-1)} label={t('waypoints_add')} disabled={disabled} />
          )}

          <div
            className="flex items-center gap-2"
            data-waypoint-row={i}
            onDragOver={(e) => {
              if (!disabled && dragIndex !== null && dragIndex !== i) {
                e.preventDefault();
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              const raw = e.dataTransfer?.getData('text/plain');
              const from = dragIndex ?? (raw ? Number.parseInt(raw, 10) : NaN);
              setDragIndex(null);
              if (!disabled && Number.isInteger(from) && from >= 0 && from < waypoints.length && from !== i) {
                handleReorderWithKey(from, i);
              }
            }}
          >
            {/* Drag handle */}
            <button
              ref={(el) => { handleRefs.current[i] = el; }}
              type="button"
              draggable={!disabled && waypoints.length > 1}
              onDragStart={(e) => {
                if (disabled) return;
                setDragIndex(i);
                e.dataTransfer?.setData('text/plain', String(i));
                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => setDragIndex(null)}
              disabled={disabled || waypoints.length < 2}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' && i > 0) {
                  e.preventDefault();
                  pendingFocusIndexRef.current = i - 1;
                  handleReorderWithKey(i, i - 1);
                } else if (e.key === 'ArrowDown' && i < waypoints.length - 1) {
                  e.preventDefault();
                  pendingFocusIndexRef.current = i + 1;
                  handleReorderWithKey(i, i + 1);
                }
              }}
              aria-label={`${t('waypoints_reorder')} ${i + 1}`}
              className="flex-shrink-0 w-10 h-10 flex items-center justify-center cursor-grab active:cursor-grabbing text-[var(--color-muted)] hover:text-[var(--color-foreground)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] rounded-lg touch-none select-none disabled:opacity-40 disabled:cursor-default"
              title={t('waypoints_reorder')}
            >
              ⋮⋮
            </button>

            {/* Waypoint number */}
            <div className="flex-shrink-0 w-6 h-6 rounded-full bg-[#3b82f6] text-white text-xs font-bold flex items-center justify-center">
              {i + 1}
            </div>

            {/* Input */}
            <div className="flex-1">
              <PlaceAutocomplete
                value={wp.name}
                onChange={(v) => handleTextChange(i, v)}
                onSelect={(r) => handleSelect(i, r)}
                label=""
                placeholder={t('waypoints_search_placeholder')}
                disabled={disabled}
              />
            </div>

            {/* Remove button */}
            <button
              onClick={() => handleRemoveWithKey(i)}
              disabled={disabled}
              className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-full hover:bg-[var(--color-danger)]/10 text-[var(--color-muted)] hover:text-[var(--color-danger)] transition-colors disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[var(--color-muted)]"
              aria-label={t('waypoints_remove')}
            >
              ✕
            </button>
          </div>

          {/* Add button after this waypoint */}
          {waypoints.length < MAX_WAYPOINTS && (
            <AddStopButton onClick={() => handleAddWithKey(i)} label={t('waypoints_add')} disabled={disabled} />
          )}
        </div>
      ))}

      {/* Add first waypoint button (when none exist) */}
      {waypoints.length === 0 && (
        <AddStopButton onClick={() => handleAddWithKey(-1)} label={t('waypoints_add')} disabled={disabled} />
      )}

      {/* Max waypoints notice */}
      {waypoints.length >= MAX_WAYPOINTS && (
        <div className="text-xs text-[var(--color-text-secondary)] text-center py-1">
          {t('waypoints_max')}
        </div>
      )}

      {/* Loop trip toggle */}
      <button
        onClick={onToggleLoop}
        disabled={disabled}
        className={`w-full py-2 text-xs rounded-lg border transition-colors flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed ${
          isLoopTrip
            ? 'border-[var(--color-accent)] text-[var(--color-accent)] bg-[var(--color-accent)]/5'
            : 'border-[var(--color-surface-hover)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]'
        }`}
      >
        <span>↻</span>
        <span>{isLoopTrip ? t('waypoints_return_to', { name: startName || '...' }) : t('waypoints_loop')}</span>
      </button>
    </div>
  );
}

function AddStopButton({ onClick, label, disabled = false }: { readonly onClick: () => void; readonly label: string; readonly disabled?: boolean }) {
  return (
    <div className="flex justify-center py-1">
      <button
        onClick={onClick}
        disabled={disabled}
        className="flex items-center gap-1 px-3 py-1 text-[10px] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/5 rounded-full border border-dashed border-[var(--color-accent)]/30 hover:border-[var(--color-accent)] transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
      >
        <span>+</span>
        <span>{label}</span>
      </button>
    </div>
  );
}
