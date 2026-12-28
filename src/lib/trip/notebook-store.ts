/**
 * Trip notebook — localStorage-backed store of saved trip plans.
 *
 * v1 is browser-local: every device keeps its own list. Server sync is a
 * Phase 5b decision once we see actual demand. See spec
 * `docs/specs/2026-05-03-phase-5-trip-notebook-design.md`.
 *
 * Key responsibilities:
 *  - Persist saved trips across browser sessions
 *  - Dedup save() within a 5-min window for the same (start, end, vehicle,
 *    departAt, waypoints) tuple
 *  - Enforce a 50-entry cap, pruning the oldest unpinned entries first
 *  - Surface graceful no-ops when localStorage is unavailable (Incognito,
 *    SSR, blocked-by-policy) so callers don't have to guard
 *
 * Storage key is versioned (`evoyage-notebook-v1`) so a future schema
 * change can ship a v2 store without crashing legacy clients.
 */
import type { CustomVehicleInput } from '@/types';

const STORAGE_KEY = 'evoyage-notebook-v1';
const MAX_ENTRIES = 50;
const DEDUP_WINDOW_MS = 5 * 60 * 1000;

export interface SavedTripWaypoint {
  readonly lat: number;
  readonly lng: number;
  readonly name?: string;
}

export interface DismissedPrecautionaryStop {
  readonly tripId: string;
  readonly stationId: string;
}

/** Caller-supplied fields. Identity + timestamps + pin are managed by the store. */
export interface SavedTripInput {
  readonly start: string;
  readonly end: string;
  readonly startCoords?: { lat: number; lng: number };
  readonly endCoords?: { lat: number; lng: number };
  readonly waypoints: readonly SavedTripWaypoint[];
  readonly isLoopTrip: boolean;
  readonly vehicleId: string | null;
  /** Display name of the catalogue vehicle at save time. Absent on entries saved before 2026-11-02. */
  readonly vehicleName?: string | null;
  readonly customVehicle: CustomVehicleInput | null;
  readonly currentBattery: number;
  readonly minArrival: number;
  readonly rangeSafetyFactor: number;
  readonly departAt: string | null;
  readonly dismissedPrecautionaryStops?: readonly DismissedPrecautionaryStop[];
}

export interface SavedTrip extends Omit<SavedTripInput, 'dismissedPrecautionaryStops'> {
  readonly id: string;
  readonly savedAt: string;
  readonly lastViewedAt: string;
  readonly pinned: boolean;
  readonly dismissedPrecautionaryStops: readonly DismissedPrecautionaryStop[];
}

export interface NotebookStore {
  list(): readonly SavedTrip[];
  save(trip: SavedTripInput): SavedTrip;
  pin(id: string, pinned: boolean): void;
  touch(id: string): void;
  setDismissedPrecautionaryStops(id: string, tripId: string, stationIds: readonly string[]): void;
  remove(id: string): void;
  clear(): void;
}

// ── Internal helpers ──

function safeParse(raw: string | null): SavedTrip[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeSavedTrip)
      .filter((entry): entry is SavedTrip => entry !== null);
  } catch {
    return [];
  }
}

function normalizeSavedTrip(value: unknown): SavedTrip | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.id !== 'string' ||
    typeof v.savedAt !== 'string' ||
    typeof v.start !== 'string' ||
    typeof v.end !== 'string'
  ) {
    return null;
  }
  return {
    ...(v as unknown as Omit<SavedTrip, 'dismissedPrecautionaryStops'>),
    dismissedPrecautionaryStops: normalizeDismissedPrecautionaryStops(v.dismissedPrecautionaryStops),
  };
}

function normalizeDismissedPrecautionaryStops(value: unknown): DismissedPrecautionaryStop[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is DismissedPrecautionaryStop => {
    if (typeof entry !== 'object' || entry === null) return false;
    const pair = entry as Record<string, unknown>;
    return typeof pair.tripId === 'string' && typeof pair.stationId === 'string';
  });
}

function isSameCustomVehicle(
  a: CustomVehicleInput | null,
  b: CustomVehicleInput | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    typeof a.brand !== 'string' ||
    typeof b.brand !== 'string' ||
    typeof a.model !== 'string' ||
    typeof b.model !== 'string'
  ) {
    return false;
  }
  return (
    a.brand.trim() === b.brand.trim() &&
    a.model.trim() === b.model.trim() &&
    a.batteryCapacityKwh === b.batteryCapacityKwh &&
    a.officialRangeKm === b.officialRangeKm &&
    (a.chargingTimeDC_10to80_min ?? null) === (b.chargingTimeDC_10to80_min ?? null) &&
    (a.chargingPortType ?? null) === (b.chargingPortType ?? null)
  );
}

function isSameTuple(a: SavedTripInput, b: SavedTrip): boolean {
  if (a.start !== b.start) return false;
  if (a.end !== b.end) return false;
  if (a.vehicleId !== b.vehicleId) return false;
  if (!isSameCustomVehicle(a.customVehicle, b.customVehicle)) return false;
  if (a.departAt !== b.departAt) return false;
  if (a.waypoints.length !== b.waypoints.length) return false;
  for (let i = 0; i < a.waypoints.length; i++) {
    const wpA = a.waypoints[i]!;
    const wpB = b.waypoints[i]!;
    if (wpA.lat !== wpB.lat || wpA.lng !== wpB.lng) return false;
  }
  return true;
}

/** Cryptographically-strong-enough id without relying on `crypto.randomUUID` (older browsers). */
function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Sort: pinned first, then by lastViewedAt desc */
function sortEntries(entries: readonly SavedTrip[]): SavedTrip[] {
  return [...entries].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.lastViewedAt.localeCompare(a.lastViewedAt);
  });
}

/** Cap to MAX_ENTRIES, pruning oldest unpinned. */
function applyCap(entries: readonly SavedTrip[]): SavedTrip[] {
  if (entries.length <= MAX_ENTRIES) return [...entries];
  const sorted = sortEntries(entries);
  const pinned = sorted.filter((t) => t.pinned);
  const unpinned = sorted.filter((t) => !t.pinned);
  const room = Math.max(0, MAX_ENTRIES - pinned.length);
  return [...pinned, ...unpinned.slice(0, room)];
}

// ── Factory ──

export function createNotebookStore(storage?: Storage): NotebookStore {
  // Use injected storage (test affordance) or window.localStorage when available;
  // otherwise an in-memory fallback so SSR / Incognito don't crash callers.
  const backing: Storage =
    storage ??
    (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
      ? window.localStorage
      : memoryShim());

  function read(): SavedTrip[] {
    try {
      return safeParse(backing.getItem(STORAGE_KEY));
    } catch {
      return [];
    }
  }

  function write(entries: SavedTrip[]): void {
    try {
      backing.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Quota exceeded or storage blocked — try pruning oldest 10 and retry once
      try {
        const pruned = sortEntries(entries).slice(0, Math.max(1, entries.length - 10));
        backing.setItem(STORAGE_KEY, JSON.stringify(pruned));
      } catch {
        // Truly cannot persist; in-memory state is whatever it is — accept silent failure
      }
    }
  }

  return {
    list() {
      return sortEntries(read());
    },
    save(trip) {
      const now = new Date().toISOString();
      const entries = read();

      // Dedup window: same tuple within 5 min returns the existing entry
      const recent = entries.find(
        (e) =>
          isSameTuple(trip, e) &&
          Date.now() - new Date(e.savedAt).getTime() <= DEDUP_WINDOW_MS,
      );
      if (recent) return recent;

      const created: SavedTrip = {
        ...trip,
        id: makeId(),
        savedAt: now,
        lastViewedAt: now,
        pinned: false,
        dismissedPrecautionaryStops: normalizeDismissedPrecautionaryStops(trip.dismissedPrecautionaryStops),
      };
      write(applyCap([created, ...entries]));
      return created;
    },
    pin(id, pinned) {
      const entries = read();
      const idx = entries.findIndex((e) => e.id === id);
      if (idx === -1) return;
      entries[idx] = { ...entries[idx]!, pinned };
      write(entries);
    },
    touch(id) {
      const entries = read();
      const idx = entries.findIndex((e) => e.id === id);
      if (idx === -1) return;
      entries[idx] = { ...entries[idx]!, lastViewedAt: new Date().toISOString() };
      write(entries);
    },
    setDismissedPrecautionaryStops(id, tripId, stationIds) {
      if (!tripId) return;
      const entries = read();
      const idx = entries.findIndex((e) => e.id === id);
      if (idx === -1) return;
      const existing = entries[idx]!;
      const uniqueStationIds = [...new Set(stationIds.filter((stationId) => stationId.length > 0))];
      entries[idx] = {
        ...existing,
        dismissedPrecautionaryStops: [
          ...existing.dismissedPrecautionaryStops.filter((pair) => pair.tripId !== tripId),
          ...uniqueStationIds.map((stationId) => ({ tripId, stationId })),
        ],
      };
      write(entries);
    },
    remove(id) {
      const entries = read().filter((e) => e.id !== id);
      write(entries);
    },
    clear() {
      try {
        backing.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }
    },
  };
}

function memoryShim(): Storage {
  let data: string | null = null;
  return {
    get length() { return data === null ? 0 : 1; },
    clear() { data = null; },
    getItem() { return data; },
    key() { return STORAGE_KEY; },
    removeItem() { data = null; },
    setItem(_k, v) { data = v; },
  };
}
