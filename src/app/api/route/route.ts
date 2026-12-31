import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { checkRateLimit, getClientIp, routeLimiter } from '@/lib/rate-limit';
import { isValidCoordinate, COORDINATE_ERROR_EN } from '@/lib/geo/coordinate-validation';
import { fetchDirections, fetchDirectionsFromCoords, fetchDirectionsWithWaypoints } from '@/lib/routing/osrm';
import { fetchDirectionsMapbox } from '@/lib/routing/mapbox-directions';
import { fetchTrafficAwareDirections, MapboxTrafficError } from '@/lib/routing/mapbox-traffic';
import { evaluatePeakHour } from '@/lib/trip/peak-hour-model';
import { isHoliday } from '@/lib/trip/vietnam-holidays';
import { queryStationPopularity } from '@/lib/station/popularity-query';
import { planChargingStops, findChargingDecisionPoints } from '@/lib/routing/route-planner';
import { applyBackupPressure } from '@/lib/routing/apply-backup-pressure';
import { buildPrecautionaryStops } from '@/lib/routing/precautionary-stop-builder';
import { calculateUsableRange } from '@/lib/routing/range-calculator';
import { isReliabilityActive, type ReliabilityRecord } from '@/lib/routing/reliability-score';
import { trackReliabilityCalibration } from '@/lib/analytics';
import { cumulativeDistances, decodePolyline, encodePolyline } from '@/lib/geo/polyline';
import { getCachedRoute, setCachedRoute } from '@/lib/routing/route-cache';
import { findForeignSegment, isInNeighbourCountry } from '@/lib/geo/neighbour-country';
import { fetchMatrixDurations } from '@/lib/routing/matrix-api';
import { getEffectivePowerKw, scoreStation, rankStations } from '@/lib/routing/station-ranker';
import { estimateDetourTimeSec, haversineDistance, type StationWithRouteInfo } from '@/lib/routing/station-finder';
import { chargeTargetForDecisionPoint } from '@/lib/routing/top-up-target';
import { safeJsonArray } from '@/lib/safe-json';
import { VIETNAM_MODELS } from '@/lib/vietnam-models';
import type { ChargingStationData, ChargingStop, ChargingStopWithAlternatives, NoStationWarning, TripPlan, RankedStation } from '@/types';
import { CHARGE_TARGET_PERCENT } from '@/types';

const routeRequestSchema = z.object({
  start: z.string().min(1).max(200),
  end: z.string().min(1).max(200),
  startLat: z.number().optional(),
  startLng: z.number().optional(),
  endLat: z.number().optional(),
  endLng: z.number().optional(),
  vehicleId: z.string().min(1).max(36).regex(/^[a-z0-9-]+$/).nullable(),
  customVehicle: z
    .object({
      brand: z.string().min(1).max(100),
      model: z.string().min(1).max(100),
      batteryCapacityKwh: z.number().positive(),
      officialRangeKm: z.number().positive(),
      chargingTimeDC_10to80_min: z.number().positive().optional(),
      chargingPortType: z.string().max(50).optional(),
    })
    .nullable(),
  currentBatteryPercent: z.number().min(10).max(100),
  minArrivalPercent: z.number().min(5).max(30),
  rangeSafetyFactor: z.number().min(0.5).max(1.0),
  provider: z.enum(['osrm', 'mapbox']).default('osrm'),
  /** Phase 2 — ISO 8601 departure time. Absent or null → "now" (free-flow). */
  departAt: z.string().datetime().nullable().optional(),
  waypoints: z.array(z.object({
    lat: z.number().min(0).max(30),
    lng: z.number().min(95).max(115),
    name: z.string().max(200).optional(),
  })).max(5).optional().default([]),
});

const LOW_CHARGE_REFERENCE_PERCENT = 20;
const ROUTE_STATION_SELECT = {
  id: true,
  name: true,
  address: true,
  province: true,
  latitude: true,
  longitude: true,
  chargerTypes: true,
  connectorTypes: true,
  portCount: true,
  maxPowerKw: true,
  stationType: true,
  isVinFastOnly: true,
  operatingHours: true,
  provider: true,
  chargingStatus: true,
  parkingFee: true,
} as const;
const EXCLUDED_STATION_STATUSES = ['UNAVAILABLE', 'INACTIVE', 'OUTOFSERVICE'] as const;
const EXCLUDED_STATION_STATUS_SET = new Set<string>(EXCLUDED_STATION_STATUSES);

function isPrecautionaryStopsEnabled(): boolean {
  return process.env.PRECAUTIONARY_STOPS_ENABLED === 'true';
}

/**
 * Worst-case budget for this handler: geocoding (10s) + directions (10s) +
 * a provider fallback (10s) + matrix/DB work. Must exceed the client's own
 * 25s abort (src/app/plan/page.tsx TRIP_CALC_ABORT_MS) so the platform never
 * kills the function first and returns a non-JSON body.
 */
export const maxDuration = 60;

/**
 * POST /api/route — Calculate a trip plan with charging stops.
 * Supports OSRM (default) and Mapbox Directions providers.
 */
export async function POST(request: NextRequest) {
  // Rate limiting: 10 requests per minute per IP
  const ip = getClientIp(request);
  const limit = await checkRateLimit(`route:${ip}`, 10, 60_000, routeLimiter);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Bạn đang gửi yêu cầu quá nhanh. Vui lòng thử lại sau.',
        error_en: 'Too many requests. Please try again later.',
        retryAfter: limit.retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } },
    );
  }

  let body: unknown;
  const routeStartedAt = Date.now();
  const timings: Record<string, number> = {};
  const mark = (key: string, startedAt: number) => {
    timings[key] = Date.now() - startedAt;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = routeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', details: parsed.error.issues },
      { status: 400 },
    );
  }

  const {
    start,
    end,
    startLat,
    startLng,
    endLat,
    endLng,
    vehicleId,
    customVehicle,
    currentBatteryPercent,
    minArrivalPercent,
    rangeSafetyFactor,
    provider,
    departAt,
    waypoints,
  } = parsed.data;
  const routeCoordsAvailable = startLat != null && startLng != null && endLat != null && endLng != null;

  try {
    // Resolve vehicle
    let vehicle: {
      brand: string;
      model: string;
      variant: string | null;
      officialRangeKm: number;
      batteryCapacityKwh: number;
      chargingTimeDC_10to80_min: number | null;
      dcMaxChargingPowerKw: number | null;
    };

    if (vehicleId) {
      // Try database first, then fall back to hardcoded Vietnam models
      const dbVehicle = await prisma.eVVehicle.findUnique({
        where: { id: vehicleId },
      });
      const hardcodedVehicle = !dbVehicle
        ? VIETNAM_MODELS.find((m) => m.id === vehicleId)
        : null;
      const resolved = dbVehicle ?? hardcodedVehicle;
      if (!resolved) {
        return NextResponse.json({ error: 'Vehicle not found' }, { status: 404 });
      }
      vehicle = {
        brand: resolved.brand,
        model: resolved.model,
        variant: resolved.variant,
        officialRangeKm: resolved.officialRangeKm,
        batteryCapacityKwh: resolved.batteryCapacityKwh,
        chargingTimeDC_10to80_min: resolved.chargingTimeDC_10to80_min,
        dcMaxChargingPowerKw: resolved.dcMaxChargingPowerKw,
      };
    } else if (customVehicle) {
      vehicle = {
        brand: customVehicle.brand,
        model: customVehicle.model,
        variant: null,
        officialRangeKm: customVehicle.officialRangeKm,
        batteryCapacityKwh: customVehicle.batteryCapacityKwh,
        chargingTimeDC_10to80_min: customVehicle.chargingTimeDC_10to80_min ?? null,
        dcMaxChargingPowerKw: null,
      };
    } else {
      return NextResponse.json(
        { error: 'Either vehicleId or customVehicle must be provided' },
        { status: 400 },
      );
    }

    // Coordinate validation for Mapbox
    if (provider !== 'osrm') {
      if (startLat == null || startLng == null || endLat == null || endLng == null) {
        return NextResponse.json(
          { error: 'Mapbox mode requires coordinates — select locations from the autocomplete dropdown' },
          { status: 400 },
        );
      }
      // Validate coordinates within Southeast Asia bounds
      if (!isValidCoordinate(startLat, startLng) || !isValidCoordinate(endLat, endLng)) {
        return NextResponse.json(
          { error: COORDINATE_ERROR_EN },
          { status: 400 },
        );
      }
    }

    // Get route from selected provider
    let directions;
    const hasWaypoints = waypoints && waypoints.length > 0;
    const directionsStartedAt = Date.now();

    // The OSRM path. Used when the user picked OSRM, and reused as the Mapbox
    // branch's fallback so resilience runs in both directions.
    const fetchViaOsrm = async () => {
      if (hasWaypoints) {
        return fetchDirectionsWithWaypoints(start, end, waypoints);
      }
      if (routeCoordsAvailable) {
        const cached = await getCachedRoute(startLat!, startLng!, endLat!, endLng!, 'osrm');
        // Rows cached before the border guard may run through Laos/Cambodia;
        // treat them as a miss so the guarded OSRM client re-routes.
        if (cached && !findForeignSegment(decodePolyline(cached.polyline))) {
          return {
            polyline: cached.polyline,
            distanceMeters: cached.distanceMeters,
            durationSeconds: cached.durationSeconds,
            startAddress: start,
            endAddress: end,
            startCoord: { lat: startLat!, lng: startLng! },
            endCoord: { lat: endLat!, lng: endLng! },
            provider: 'osrm' as const,
          };
        }
        const fetched = await fetchDirectionsFromCoords(
          { lat: startLat!, lng: startLng! },
          { lat: endLat!, lng: endLng! },
          start,
          end,
        );
        // Never cache a route that still leaves Vietnam (it gets flagged below).
        if (!findForeignSegment(decodePolyline(fetched.polyline))) {
          await setCachedRoute(startLat!, startLng!, endLat!, endLng!, 'osrm', {
            polyline: fetched.polyline,
            distanceMeters: fetched.distanceMeters,
            durationSeconds: fetched.durationSeconds,
          });
        }
        return fetched;
      }
      return fetchDirections(start, end);
    };

    if (provider === 'mapbox') {
      const cached = hasWaypoints ? null : await getCachedRoute(startLat!, startLng!, endLat!, endLng!, 'mapbox');
      if (cached) {
        directions = {
          polyline: cached.polyline,
          distanceMeters: cached.distanceMeters,
          durationSeconds: cached.durationSeconds,
          startAddress: start,
          endAddress: end,
          startCoord: { lat: startLat!, lng: startLng! },
          endCoord: { lat: endLat!, lng: endLng! },
        };
      } else {
        try {
          const mapboxToken = process.env.MAPBOX_ACCESS_TOKEN;
          if (!mapboxToken) {
            throw new Error('Mapbox access token not configured on server');
          }
          const mapboxResult = await fetchDirectionsMapbox(
            startLat!, startLng!, endLat!, endLng!,
            mapboxToken,
            waypoints,
          );
          // Normalize precision-6 polyline to precision-5 for uniform downstream use
          const decoded = decodePolyline(mapboxResult.polyline, 6);
          const normalizedPolyline = encodePolyline(decoded, 5);

          directions = {
            polyline: normalizedPolyline,
            distanceMeters: mapboxResult.distanceMeters,
            durationSeconds: mapboxResult.durationSeconds,
            startAddress: start,
            endAddress: end,
            startCoord: mapboxResult.startCoord,
            endCoord: mapboxResult.endCoord,
          };
          if (!hasWaypoints) {
            await setCachedRoute(startLat!, startLng!, endLat!, endLng!, 'mapbox', {
              polyline: normalizedPolyline,
              distanceMeters: directions.distanceMeters,
              durationSeconds: directions.durationSeconds,
            });
          }
        } catch (mapboxError) {
          // Mapbox unavailable (missing token, 5xx, network). Fall back to the
          // free OSRM path — the mirror of the OSRM→Mapbox fallback in osrm.ts.
          // OSRM returns precision-5 directly, so no polyline normalization here.
          const reason = mapboxError instanceof Error ? mapboxError.message : String(mapboxError);
          console.warn(
            `[routing] Mapbox Directions failed (${reason}); falling back to OSRM.`,
          );
          directions = await fetchViaOsrm();
        }
      }
    } else {
      directions = await fetchViaOsrm();
    }
    mark('directionsMs', directionsStartedAt);

    if (!directions) {
      return NextResponse.json(
        { error: 'Failed to get directions from provider' },
        { status: 502 },
      );
    }

    const totalDistanceKm = directions.distanceMeters / 1000;
    const totalDurationMin = Math.round(directions.durationSeconds / 60);
    const departureMoment = departAt ? new Date(departAt) : new Date();

    // Get charging stations within route corridor bounding box
    const routePoints = decodePolyline(directions.polyline);

    if (routePoints.length === 0) {
      return NextResponse.json(
        { error: 'Route polyline is empty — the directions provider returned no path' },
        { status: 502 },
      );
    }

    // The OSRM client already retried on Mapbox when its route ran through
    // Laos/Cambodia. If the route still leaves Vietnam (no token, Mapbox
    // failed or also crossed), plan anyway but say so up front.
    const foreignSegment = findForeignSegment(routePoints);
    const borderWarning: NoStationWarning | null = foreignSegment
      ? {
          type: 'ROUTE_LEAVES_VIETNAM',
          distanceFromStartKm: Math.round(foreignSegment.firstExitKm),
          messageVi: 'Tuyến đường này đi qua lãnh thổ Lào/Campuchia. Hãy kiểm tra lại điểm đi, điểm đến hoặc thêm một điểm dừng trong Việt Nam.',
          messageEn: 'This route passes through Laos/Cambodia. Check your start and end points, or add a stop inside Vietnam.',
        }
      : null;

    // Use reduce instead of Math.min/max(...array) to avoid stack overflow
    // on large polylines (V8 limits spread to ~65K arguments)
    const BUFFER_DEG = 0.5; // ~55km buffer around route corridor
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const p of routePoints) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }
    minLat -= BUFFER_DEG;
    maxLat += BUFFER_DEG;
    minLng -= BUFFER_DEG;
    maxLng += BUFFER_DEG;

    const stationQueryStartedAt = Date.now();
    const dbStations = await prisma.chargingStation.findMany({
      where: {
        latitude: { gte: minLat, lte: maxLat },
        longitude: { gte: minLng, lte: maxLng },
        OR: [
          { chargingStatus: null },
          { chargingStatus: { notIn: [...EXCLUDED_STATION_STATUSES] } },
        ],
      },
      select: ROUTE_STATION_SELECT,
    });
    mark('stationQueryMs', stationQueryStartedAt);
    const stations: ChargingStationData[] = dbStations.map((s) => ({
      id: s.id,
      name: s.name,
      address: s.address,
      province: s.province,
      latitude: s.latitude,
      longitude: s.longitude,
      chargerTypes: safeJsonArray(s.chargerTypes),
      connectorTypes: safeJsonArray(s.connectorTypes),
      portCount: s.portCount,
      maxPowerKw: s.maxPowerKw,
      stationType: s.stationType as 'public' | 'private',
      isVinFastOnly: s.isVinFastOnly,
      operatingHours: s.operatingHours,
      provider: s.provider,
      chargingStatus: s.chargingStatus ?? null,
      parkingFee: s.parkingFee ?? null,
    }));

    // Filter out stations that are unavailable or inactive, and the few
    // Laos/Cambodia rows the bbox-only station sync let in.
    const availableStations = stations.filter((s) => {
      const status = s.chargingStatus?.toUpperCase();
      return (!status || !EXCLUDED_STATION_STATUS_SET.has(status))
        && !isInNeighbourCountry(s.latitude, s.longitude);
    });

    // Smart station ranking: corridor scoring + Matrix API fallback
    let rankedStationsPerStop: ReadonlyMap<number, readonly RankedStation[]> | undefined;
    const mapboxToken = process.env.MAPBOX_ACCESS_TOKEN;

    const planInput = {
      encodedPolyline: directions.polyline,
      totalDistanceKm,
      vehicle,
      currentBatteryPercent,
      minArrivalPercent,
      rangeSafetyFactor,
      stations: availableStations,
    };

    // Pre-compute decision points once (shared between ranking and planning)
    const baseDecisionPoints = availableStations.length > 0
      ? findChargingDecisionPoints(planInput)
      : [];
    const routeDistancesKm = cumulativeDistances(routePoints, haversineDistance);
    const precautionaryStops = buildPrecautionaryStops({
      enabled: isPrecautionaryStopsEnabled(),
      decisionPoints: baseDecisionPoints,
      routePoints,
      cumulativeRouteKm: routeDistancesKm,
      stations: availableStations,
      vehicle,
      currentBatteryPercent,
      minArrivalPercent,
      rangeSafetyFactor,
      departureMoment,
      totalDistanceKm,
      totalDurationMin,
    });
    const decisionPoints = precautionaryStops.decisionPoints;

    // ADR-0007 — load reliability for every candidate station in one query.
    // Stations missing from the map (no Phase 3 data yet, or below threshold)
    // get default `null` and the ranker's reliability layer is a no-op.
    const reliabilityMap = new Map<string, ReliabilityRecord>();
    if (decisionPoints.length > 0) {
      const allCandidateIds = Array.from(
        new Set(decisionPoints.flatMap((dp) => dp.candidates.map((c) => c.id))),
      );
      if (allCandidateIds.length > 0) {
        try {
          const records = await prisma.stationReliability.findMany({
            where: { stationId: { in: allCandidateIds } },
          });
          for (const r of records) {
            reliabilityMap.set(r.stationId, {
              reliability: Number(r.reliability),
              observationCount: r.observationCount,
              computedAt: r.computedAt,
            });
          }
        } catch (err) {
          // Reliability lookup is best-effort — never block the trip plan
          console.warn('Reliability map load failed; falling back to no-op', err);
        }

        // ADR-0007 calibration telemetry — tracks gating ratio + mean reliability
        // so we can validate the 100-observation threshold and (2 - r) curve.
        let nonGated = 0;
        let reliabilitySum = 0;
        for (const id of allCandidateIds) {
          const rec = reliabilityMap.get(id);
          if (rec && isReliabilityActive(rec)) {
            nonGated += 1;
            reliabilitySum += rec.reliability;
          }
        }
        trackReliabilityCalibration({
          candidateCount: allCandidateIds.length,
          gatedCount: allCandidateIds.length - nonGated,
          meanReliability: nonGated > 0 ? reliabilitySum / nonGated : null,
        });
      }
    }

    if (decisionPoints.length > 0) {
      const isVinFast = vehicle.brand.toLowerCase() === 'vinfast';
      const vehicleMaxChargeKw = vehicle.dcMaxChargingPowerKw ?? undefined;
      const rankedMap = new Map<number, readonly RankedStation[]>();

      for (let dpIdx = 0; dpIdx < decisionPoints.length; dpIdx++) {
        const dp = decisionPoints[dpIdx];
        if (dp.candidates.length === 0) continue;
        const chargeTargetPercent = chargeTargetForDecisionPoint(dp, vehicle);
        const energyToCharge = vehicle.batteryCapacityKwh *
          Math.max(0, chargeTargetPercent - LOW_CHARGE_REFERENCE_PERCENT) / 100;

        try {
          if (dp.useCorridorScoring) {
            // Corridor candidates: estimate detour from distance-to-route
            // This avoids Matrix API bias for stations spread along the route
            const scored = dp.candidates.map((station) => {
              const routeInfo = station as StationWithRouteInfo;
              const detourSec = routeInfo.distanceToRouteKm !== undefined
                ? estimateDetourTimeSec(routeInfo.distanceToRouteKm)
                : 300; // fallback: 5 min

              return scoreStation({
                detourDriveTimeSec: detourSec,
                stationPowerKw: getEffectivePowerKw(station, vehicleMaxChargeKw),
                energyNeededKwh: energyToCharge,
                isVinFastStation: station.isVinFastOnly,
                isVinFastVehicle: isVinFast,
                vehicleMaxChargeKw,
                station,
                reliability: reliabilityMap.get(station.id) ?? null,
              });
            });

            const ranked = rankStations(scored);
            rankedMap.set(dpIdx, ranked);
          } else if (mapboxToken) {
            // Non-corridor (fallback) candidates: use Matrix API for actual drive times
            const matrix = await fetchMatrixDurations(
              dp.point,
              dp.candidates.map(s => ({ lat: s.latitude, lng: s.longitude })),
              mapboxToken,
            );

            const scored = dp.candidates.map((station, j) =>
              scoreStation({
                detourDriveTimeSec: matrix.durations[j] ?? 0,
                stationPowerKw: getEffectivePowerKw(station, vehicleMaxChargeKw),
                energyNeededKwh: energyToCharge,
                isVinFastStation: station.isVinFastOnly,
                isVinFastVehicle: isVinFast,
                vehicleMaxChargeKw,
                station,
                reliability: reliabilityMap.get(station.id) ?? null,
              }),
            );

            const ranked = rankStations(scored);
            rankedMap.set(dpIdx, ranked);
          }
        } catch (scoringError) {
          console.error('Station scoring error at decision point', dpIdx, scoringError);
        }
      }

      if (rankedMap.size > 0) {
        rankedStationsPerStop = rankedMap;
      }
    }

    // Plan charging stops (uses ranked stations if available, else haversine)
    const planningStartedAt = Date.now();
    const plan = planChargingStops({
      encodedPolyline: directions.polyline,
      totalDistanceKm,
      vehicle,
      currentBatteryPercent,
      minArrivalPercent,
      rangeSafetyFactor,
      stations: availableStations,
      rankedStationsPerStop,
      precomputedDecisionPoints: decisionPoints,
    });
    mark('plannerMs', planningStartedAt);

    const totalChargingTimeMin = plan.chargingStops.reduce(
      (sum, stop: ChargingStop | ChargingStopWithAlternatives) =>
        sum + ('selected' in stop ? Math.round(stop.selected.estimatedChargeTimeMin) : stop.estimatedChargingTimeMin),
      0,
    );

    // Generate tripId from route parameters for caching
    const tripIdInput = JSON.stringify({
      start, end, vehicleId,
      customVehicle: customVehicle ? `${customVehicle.brand}-${customVehicle.model}-${customVehicle.batteryCapacityKwh}` : null,
      currentBatteryPercent, minArrivalPercent, rangeSafetyFactor, provider,
    });
    const tripId = createHash('sha256').update(tripIdInput).digest('hex').slice(0, 16);

    // routeProvider is set ONLY when the user requested OSRM and we got a
    // result from the OSRM client (which carries a `provider` field saying
    // whether OSRM succeeded or we fell back to Mapbox). When the user
    // explicitly chose Mapbox, leave routeProvider undefined — the UI note
    // is only meaningful for the "OSRM failed, we used Mapbox" case.
    const routeProvider: 'osrm' | 'mapbox' | undefined =
      provider === 'osrm' && 'provider' in directions
        ? directions.provider
        : undefined;

    // Phase 2 — Departure Intelligence: layer traffic awareness on top of the
    // free-flow route. Heuristic peak-hour callout always available ($0); when
    // the user picked a non-"now" departure within Mapbox's 7-day predictive
    // horizon AND we have coordinates AND a Mapbox token, we ALSO call
    // driving-traffic for a sharper duration estimate. Heuristic stays as the
    // user-visible callout regardless of source so the reasonVi label is
    // consistent.
    const peakWindow = evaluatePeakHour(departureMoment, directions.polyline);
    const holiday = isHoliday(departureMoment);

    let adjustedDurationMin = totalDurationMin;
    let trafficSource: 'heuristic' | 'mapbox-traffic' = 'heuristic';

    if (peakWindow) {
      adjustedDurationMin = Math.round(totalDurationMin * peakWindow.multiplier);
    }

    // Mapbox traffic-aware override (only when we have everything we need)
    const mapboxTokenForTraffic = process.env.MAPBOX_ACCESS_TOKEN;
    const trafficCoordsAvailable = routeCoordsAvailable;
    const futureDepart = departAt != null && new Date(departAt).getTime() > Date.now();
    // Skipped for waypoint trips: the traffic call is origin->destination only, so its
    // duration would replace the real multi-stop one (docs/bugs/2026-11-01-p2-planner-ui-state-and-map.md F1).
    if (futureDepart && trafficCoordsAvailable && mapboxTokenForTraffic && !hasWaypoints) {
      try {
        const trafficResult = await fetchTrafficAwareDirections({
          origin: { lat: startLat!, lng: startLng! },
          destination: { lat: endLat!, lng: endLng! },
          accessToken: mapboxTokenForTraffic,
          departAt: new Date(departAt!),
        });
        adjustedDurationMin = Math.round(trafficResult.durationSeconds / 60);
        trafficSource = 'mapbox-traffic';
      } catch (err) {
        // Fall back to heuristic silently — log only when Mapbox is genuinely
        // misbehaving (5xx, network), not when departure is too far out
        if (err instanceof MapboxTrafficError && err.kind !== 'depart_too_far') {
          console.warn('Mapbox traffic-aware routing failed; using heuristic only', {
            kind: err.kind,
            statusCode: err.statusCode,
          });
        }
      }
    }

    const trafficMetadata = peakWindow || trafficSource === 'mapbox-traffic'
      ? {
          trafficMultiplier: totalDurationMin > 0
            ? Math.round((adjustedDurationMin / totalDurationMin) * 100) / 100
            : 1.0,
          source: trafficSource,
          peakWindowReasonVi: peakWindow?.reasonVi ?? '',
          peakWindowReasonEn: peakWindow?.reasonEn ?? '',
          ...(holiday && holiday.kind === 'travel-heavy'
            ? { holidayId: holiday.id, holidayNameVi: holiday.nameVi, holidayNameEn: holiday.nameEn }
            : {}),
        }
      : undefined;

    // ADR-0006: trim each stop's alternatives based on Backup Pressure Score
    // (5-signal composite of tight margin / low buffer / sparse downstream /
    // peak window / holiday). Runs after traffic adjustment so adjustedDurationMin
    // feeds the arrival-hour computation for the peakWindow signal.
    const usableRangeAfterChargeKm = calculateUsableRange(
      vehicle,
      CHARGE_TARGET_PERCENT,
      minArrivalPercent,
      rangeSafetyFactor,
    ).usableRangeKm;
    const chargingTimePerStopMin = plan.chargingStops.map(
      (s: ChargingStop | ChargingStopWithAlternatives) =>
        'selected' in s ? s.selected.estimatedChargeTimeMin : s.estimatedChargingTimeMin,
    );
    const stopsWithBackupPressure = applyBackupPressure(plan.chargingStops, {
      departureMoment,
      totalDistanceKm,
      totalDurationMin: adjustedDurationMin,
      chargingTimePerStopMin,
      stations: availableStations,
      usableRangeAfterChargeKm,
    });

    // Phase 3b — enrich each stop with a popularity verdict for the user's
    // expected arrival hour at THAT stop. Arrival = departure + drive time
    // to this stop + cumulative charging time at all PRIOR stops. Driving
    // uses uniform-speed (fraction of total × adjusted duration) so traffic
    // and peak-hour adjustments propagate; charging is the explicit per-stop
    // estimate.
    const departureMomentMs = departureMoment.getTime();
    const arrivalOffsetSecPerStop: number[] = [];
    let cumulativeChargeSec = 0;
    for (const stop of stopsWithBackupPressure) {
      const distFromStart =
        'selected' in stop ? stop.distanceAlongRouteKm : stop.distanceFromStartKm;
      const fraction = totalDistanceKm > 0 ? distFromStart / totalDistanceKm : 0;
      const driveSec = (adjustedDurationMin * 60) * fraction;
      arrivalOffsetSecPerStop.push(driveSec + cumulativeChargeSec);
      // After this stop's arrival, the user spends THIS stop's charge time
      // before continuing to the next stop's drive.
      const chargeMin = 'selected' in stop
        ? stop.selected.estimatedChargeTimeMin
        : stop.estimatedChargingTimeMin;
      cumulativeChargeSec += chargeMin * 60;
    }

    const enrichedChargingStops = await Promise.all(
      stopsWithBackupPressure.map(async (stop, idx) => {
        const station = 'selected' in stop ? stop.selected.station : stop.station;
        const arrivalAtIso = new Date(
          departureMomentMs + arrivalOffsetSecPerStop[idx]! * 1000,
        ).toISOString();
        try {
          const popularity = await queryStationPopularity({
            prisma,
            stationId: station.id,
            arrivalAtIso,
          });
          return { ...stop, popularity };
        } catch {
          // Heatmap lookup failure must never break the trip plan
          return stop;
        }
      }),
    );

    const tripPlan: TripPlan = {
      totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
      totalDurationMin: adjustedDurationMin,
      chargingStops: enrichedChargingStops,
      warnings: borderWarning ? [borderWarning, ...plan.warnings] : plan.warnings,
      batterySegments: plan.batterySegments,
      arrivalBatteryPercent: plan.arrivalBatteryPercent,
      totalChargingTimeMin,
      polyline: directions.polyline,
      startAddress: directions.startAddress,
      endAddress: directions.endAddress,
      startCoord: directions.startCoord,
      endCoord: directions.endCoord,
      tripId,
      ...(routeProvider !== undefined ? { routeProvider } : {}),
      ...(departAt ? { departureAtIso: departAt } : {}),
      ...(trafficMetadata ? { traffic: trafficMetadata } : {}),
    };

    const totalMs = Date.now() - routeStartedAt;
    if (totalMs > 5_000) {
      console.warn('Route calculation slow', {
        totalMs,
        timings,
        provider,
        stationRows: dbStations.length,
        decisionPointCount: decisionPoints.length,
        chargingStopCount: enrichedChargingStops.length,
      });
    }

    const response = NextResponse.json(tripPlan);
    if (process.env.NODE_ENV !== 'production') {
      response.headers.set('Server-Timing', Object.entries(timings)
        .map(([name, ms]) => `${name};dur=${ms}`)
        .join(', '));
    }
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    console.error('Route calculation error:', {
      message,
      stack,
      provider,
      totalMs: Date.now() - routeStartedAt,
      timings,
    });

    // Return specific error messages for known failure modes
    if (message.includes('timeout') || message.includes('abort')) {
      return NextResponse.json(
        { error: 'Route provider timed out. Please try again or switch to a different map provider.' },
        { status: 504 },
      );
    }
    if (message.includes('No route found')) {
      return NextResponse.json(
        { error: 'No driving route found between these locations. Please check your start and end points.' },
        { status: 422 },
      );
    }
    if (message.includes('Location not found')) {
      return NextResponse.json(
        { error: message },
        { status: 422 },
      );
    }
    if (message.includes('API error') || message.includes('routing error')) {
      return NextResponse.json(
        { error: `Directions service error: ${message}` },
        { status: 502 },
      );
    }

    return NextResponse.json({ error: 'Route calculation failed. Please try again.' }, { status: 500 });
  }
}
