import { describe, it, expect } from 'vitest';
import { applyAlternativeSelection, applySavedAltStops } from './alt-stop-selection';
import type { ChargingStopWithAlternatives, RankedStation, TripPlan } from '@/types';

function makeRanked(id: string, chargeMin: number): RankedStation {
  return {
    station: {
      id,
      name: `Station ${id}`,
      address: 'Lam Dong',
      province: 'Lam Dong',
      latitude: 11.54,
      longitude: 107.8,
      chargerTypes: ['DC'],
      connectorTypes: ['CCS2'],
      portCount: 4,
      maxPowerKw: 60,
      stationType: 'public',
      isVinFastOnly: true,
      operatingHours: '24/7',
      provider: 'VinFast',
      chargingStatus: 'ACTIVE',
      parkingFee: null,
    },
    detourDriveTimeSec: 300,
    estimatedChargeTimeMin: chargeMin,
    totalStopTimeMin: chargeMin + 5,
    rank: 'best',
    score: chargeMin + 5,
  };
}

function makePlan(): TripPlan {
  const stop: ChargingStopWithAlternatives = {
    selected: makeRanked('st-primary', 32),
    alternatives: [makeRanked('st-alt', 38)],
    distanceAlongRouteKm: 180,
    batteryPercentAtArrival: 22,
    batteryPercentAfterCharge: 80,
  };
  return {
    tripId: 't-1',
    startAddress: 'HCMC',
    endAddress: 'Da Lat',
    startCoord: { lat: 10.7769, lng: 106.7009 },
    endCoord: { lat: 11.9404, lng: 108.4583 },
    polyline: 'poly',
    totalDistanceKm: 300,
    totalDurationMin: 360,
    totalChargingTimeMin: 32,
    arrivalBatteryPercent: 40,
    warnings: [],
    batterySegments: [],
    chargingStops: [stop],
  };
}

describe('alt-stop-selection (#265)', () => {
  it('swaps selected station with alternative and updates totalChargingTimeMin', () => {
    const plan = makePlan();
    const alt = (plan.chargingStops[0] as ChargingStopWithAlternatives).alternatives[0]!;
    const updated = applyAlternativeSelection(plan, 0, alt);
    const updatedStop = updated.chargingStops[0] as ChargingStopWithAlternatives;
    expect(updatedStop.selected.station.id).toBe('st-alt');
    expect(updatedStop.alternatives.map((a) => a.station.id)).toEqual(['st-primary']);
    expect(updated.totalChargingTimeMin).toBe(38);
  });

  it('re-applies matching saved overrides and reports missing overrides', () => {
    const plan = makePlan();
    const matched = applySavedAltStops(plan, { 0: 'st-alt' });
    expect(matched.missingCount).toBe(0);
    expect((matched.plan.chargingStops[0] as ChargingStopWithAlternatives).selected.station.id).toBe('st-alt');
    expect(matched.plan.totalChargingTimeMin).toBe(38);

    const missing = applySavedAltStops(plan, { 0: 'st-gone', 2: 'st-missing' });
    expect(missing.missingCount).toBe(2);
    expect((missing.plan.chargingStops[0] as ChargingStopWithAlternatives).selected.station.id).toBe('st-primary');
  });
});
