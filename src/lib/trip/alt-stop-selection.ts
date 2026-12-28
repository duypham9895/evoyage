import type { ChargingStopWithAlternatives, RankedStation, TripPlan } from '@/types';

/**
 * Swap a charging stop's selected station with an alternative and recompute
 * `totalChargingTimeMin` so overview duration and ETA stay consistent.
 */
export function applyAlternativeSelection(
  plan: TripPlan,
  stopIndex: number,
  station: RankedStation,
): TripPlan {
  const stop = plan.chargingStops[stopIndex] as ChargingStopWithAlternatives | undefined;
  if (!stop || !('selected' in stop)) return plan;
  if (stop.selected.station.id === station.station.id) return plan;

  const updatedStop: ChargingStopWithAlternatives = {
    selected: station,
    alternatives: [
      ...stop.alternatives.filter((alt) => alt.station.id !== station.station.id),
      stop.selected,
    ],
    distanceAlongRouteKm: stop.distanceAlongRouteKm,
    batteryPercentAtArrival: stop.batteryPercentAtArrival,
    batteryPercentAfterCharge: stop.batteryPercentAfterCharge,
  };

  const updatedStops = plan.chargingStops.map((s, i) =>
    i === stopIndex ? updatedStop : s,
  );
  const totalChargingTimeMin = Math.round(
    updatedStops.reduce(
      (sum, s) => sum + ('selected' in s ? s.selected.estimatedChargeTimeMin : s.estimatedChargingTimeMin),
      0,
    ),
  );

  return { ...plan, chargingStops: updatedStops, totalChargingTimeMin };
}

/**
 * Re-apply manual alternative station overrides encoded in a shared URL.
 * Tracks how many saved overrides could not be matched on the newly calculated route.
 */
export function applySavedAltStops(
  plan: TripPlan,
  altStops: Readonly<Record<number, string>>,
): { readonly plan: TripPlan; readonly missingCount: number } {
  let nextPlan = plan;
  let missingCount = 0;

  for (const [indexStr, stationId] of Object.entries(altStops)) {
    const stopIndex = Number.parseInt(indexStr, 10);
    if (!Number.isInteger(stopIndex) || stopIndex < 0) {
      missingCount += 1;
      continue;
    }
    const stop = nextPlan.chargingStops[stopIndex];
    if (!stop || !('selected' in stop)) {
      missingCount += 1;
      continue;
    }
    if (stop.selected.station.id === stationId) {
      continue;
    }
    const match = stop.alternatives.find((alt) => alt.station.id === stationId);
    if (!match) {
      missingCount += 1;
      continue;
    }
    nextPlan = applyAlternativeSelection(nextPlan, stopIndex, match);
  }

  return { plan: nextPlan, missingCount };
}
