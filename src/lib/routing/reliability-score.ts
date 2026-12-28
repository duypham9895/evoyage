/**
 * Reliability multiplier for scoreStation, per ADR-0007.
 *
 * Stations below the observation threshold are gated (multiplier = 1.0,
 * no penalty) — we don't yet have enough data to penalize them. Above the
 * threshold, the multiplier is linear: `2 - reliability`, ∈ [1.0, 2.0].
 */

export interface ReliabilityRecord {
  readonly reliability: number;
  readonly observationCount: number;
  readonly computedAt?: Date;
}

export const RELIABILITY_THRESHOLD = 100;
export const RELIABILITY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function isReliabilityActive(
  record: ReliabilityRecord | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!record || record.observationCount < RELIABILITY_THRESHOLD) return false;
  if (record.computedAt) {
    const computedMs = record.computedAt.getTime();
    if (!Number.isFinite(computedMs) || computedMs <= nowMs - RELIABILITY_WINDOW_MS) {
      return false;
    }
  }
  return true;
}

export function reliabilityMultiplier(
  record: ReliabilityRecord | null | undefined,
): number {
  if (!record || !isReliabilityActive(record)) return 1.0;
  return 2 - record.reliability;
}
