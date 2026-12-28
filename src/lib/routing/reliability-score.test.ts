import { describe, it, expect } from 'vitest';
import { reliabilityMultiplier } from './reliability-score';

describe('reliabilityMultiplier', () => {
  it('returns 1.0 (no penalty) when record is null', () => {
    expect(reliabilityMultiplier(null)).toBe(1.0);
  });

  it('returns 1.0 when record is undefined', () => {
    expect(reliabilityMultiplier(undefined)).toBe(1.0);
  });

  it('returns 1.0 (gated) when observationCount is below threshold', () => {
    expect(reliabilityMultiplier({ reliability: 0.5, observationCount: 99 })).toBe(1.0);
  });

  it('applies multiplier exactly at the 100-observation threshold', () => {
    expect(reliabilityMultiplier({ reliability: 0.5, observationCount: 100 })).toBe(1.5);
  });

  it('returns 1.0 multiplier for reliability=1.0 (no penalty)', () => {
    expect(reliabilityMultiplier({ reliability: 1.0, observationCount: 200 })).toBe(1.0);
  });

  it('returns 1.5 multiplier for reliability=0.5', () => {
    expect(reliabilityMultiplier({ reliability: 0.5, observationCount: 200 })).toBe(1.5);
  });

  it('returns 2.0 multiplier for reliability=0.0 (max penalty)', () => {
    expect(reliabilityMultiplier({ reliability: 0.0, observationCount: 200 })).toBe(2.0);
  });

  // Regression (p2-cron-silent-noops-and-observability, #213): stale reliability rows outside the 30-day window must not penalise stations.
  it('returns 1.0 (no penalty) when the reliability row was computed a year ago', () => {
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    const staleRecord = { reliability: 0.2, observationCount: 500, computedAt: oneYearAgo };
    expect(reliabilityMultiplier(staleRecord)).toBe(1.0);
  });

  it('applies the penalty within 30 days and gates rows older than 30 days', () => {
    const now = Date.now();
    const tenDaysAgo = new Date(now - 10 * 24 * 60 * 60 * 1000);
    const thirtyOneDaysAgo = new Date(now - 31 * 24 * 60 * 60 * 1000);
    expect(reliabilityMultiplier({ reliability: 0.2, observationCount: 500, computedAt: tenDaysAgo })).toBe(1.8);
    expect(reliabilityMultiplier({ reliability: 0.2, observationCount: 500, computedAt: thirtyOneDaysAgo })).toBe(1.0);
  });
});
