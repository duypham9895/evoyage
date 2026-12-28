// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { buildSearchParams, parseUrlState, parseAltStopsParam, serializeAltStops } from './useUrlState';

afterEach(() => {
  window.history.replaceState(null, '', '/plan');
});

describe('useUrlState (#255, #256, #265)', () => {
  it('round-trips departAt via dep param', () => {
    const dep = '2026-12-29T08:30:00.000Z';
    const params = buildSearchParams({
      start: 'HCMC',
      end: 'Da Lat',
      startLat: 10.7769,
      startLng: 106.7009,
      endLat: 11.9404,
      endLng: 108.4583,
      waypoints: [],
      isLoopTrip: false,
      vehicleId: 'veh-1',
      customVehicle: null,
      currentBattery: 80,
      minArrival: 15,
      rangeSafetyFactor: 0.8,
      departAt: dep,
    });
    expect(params.get('dep')).toBe(dep);
    expect(params.get('rsf')).toBeNull();

    window.history.replaceState(null, '', `/plan?${params.toString()}`);
    expect(parseUrlState().departAt).toBe(dep);
  });

  it('ignores malformed dep values', () => {
    window.history.replaceState(null, '', '/plan?start=A&end=B&dep=not-a-date');
    expect(parseUrlState().departAt).toBeUndefined();
  });

  it('serializes and parses validated altStops via alts param', () => {
    const serialized = serializeAltStops({ 2: 'st_2', 0: 'st-0', 1: 'bad id!' });
    expect(serialized).toBe('0:st-0,2:st_2');
    expect(parseAltStopsParam('0:st-0,bad,1:has space,3:st_3')).toEqual({ 0: 'st-0', 3: 'st_3' });

    const params = buildSearchParams({
      start: 'HCMC',
      end: 'Da Lat',
      startLat: 10.7769,
      startLng: 106.7009,
      endLat: 11.9404,
      endLng: 108.4583,
      waypoints: [],
      isLoopTrip: false,
      vehicleId: 'veh-1',
      customVehicle: null,
      currentBattery: 80,
      minArrival: 15,
      rangeSafetyFactor: 0.8,
      altStops: { 0: 'alt-station-1' },
    });
    window.history.replaceState(null, '', `/plan?${params.toString()}`);
    expect(parseUrlState().altStops).toEqual({ 0: 'alt-station-1' });
  });
});
