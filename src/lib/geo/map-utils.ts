import type { ChargingStop, ChargingStopWithAlternatives } from '@/types';
import { getStopStation } from '@/types';
import { formatStationName } from '@/lib/stations/format-station-name';
import type { StationStatusKey } from '@/lib/design-tokens/tokens';

export const VIETNAM_CENTER = { lat: 14.0583, lng: 108.2772 };
export const VIETNAM_ZOOM = 6;

export const PROVIDER_COLORS: Record<string, string> = {
  VinFast: '#34C759',
  EverCharge: '#007AFF',
  EVONE: '#5856D6',
  EVPower: '#FFAB40',
  'CHARGE+': '#FF2D55',
};
export const DEFAULT_MARKER_COLOR = '#6B6B78';

/**
 * Normalizes a station's raw `chargingStatus` into one of the four canonical
 * status keys used to look up the shared status role tokens (D8-A —
 * design-system-research-2026-11-01.md §D8). Both the Leaflet smart marker
 * (smart-marker.ts) and the station mini-card (mini-card.ts) resolve through
 * this one function, so "available" is the same colour on the map and in the
 * list.
 */
export function getStationColorKey(status: string | null): StationStatusKey {
  if (!status) return 'unknown';
  const upper = status.toUpperCase();
  if (upper === 'ACTIVE') return 'available';
  if (upper === 'BUSY') return 'busy';
  if (upper === 'UNAVAILABLE' || upper === 'INACTIVE') return 'unavailable';
  return 'unknown';
}

/** Escape HTML special characters to prevent XSS in map popups. */
export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build sanitized popup HTML for a charging stop. Shared between Leaflet and Mapbox.
 * `navigateLabel` is the translated text for the directions link — callers pass
 * `t('popup_navigate')` so the popup is not hardcoded to English.
 */
export function buildStopPopupHtml(
  stop: ChargingStop | ChargingStopWithAlternatives,
  navigateLabel: string,
): string {
  const station = getStopStation(stop);
  const name = escapeHtml(formatStationName(station.name));
  const address = escapeHtml(station.address);
  const provider = escapeHtml(station.provider);
  const connectors = escapeHtml(station.connectorTypes.join(', '));
  const arrivalBattery = 'selected' in stop ? Math.round(stop.batteryPercentAtArrival) : stop.arrivalBatteryPercent;
  const departureBattery = 'selected' in stop ? Math.round(stop.batteryPercentAfterCharge) : stop.departureBatteryPercent;
  const chargingTime = 'selected' in stop ? Math.round(stop.selected.estimatedChargeTimeMin) : stop.estimatedChargingTimeMin;

  return `
    <div style="font-family:system-ui;max-width:250px">
      <h3 style="font-weight:bold;margin:0 0 4px">${name}</h3>
      <p style="font-size:12px;margin:0 0 4px;color:#666">${address}</p>
      <p style="font-size:12px;margin:0">
        <span style="color:#FF4D4F;font-weight:bold">${arrivalBattery}%</span>
        → <span style="color:#00D4AA;font-weight:bold">${departureBattery}%</span>
        | ~${chargingTime}min
      </p>
      <p style="font-size:11px;margin:4px 0 0;color:#888">
        ${[station.maxPowerKw > 0 ? `${station.maxPowerKw}kW` : '', connectors, provider].filter(Boolean).join(' | ')}
      </p>
      <a href="https://www.google.com/maps/dir/?api=1&destination=${Number(station.latitude).toFixed(6)},${Number(station.longitude).toFixed(6)}"
         target="_blank" rel="noopener noreferrer"
         style="display:inline-block;margin-top:8px;padding:4px 12px;background:#00D4AA;color:#0F0F11;
                border-radius:4px;text-decoration:none;font-size:12px;font-weight:bold">
        ${escapeHtml(navigateLabel)}
      </a>
    </div>
  `;
}

/** Build an SVG marker URL for both map renderers. */
export function createSvgMarkerUrl(color: string, label: string, textColor: string = '#0F0F11'): string {
  // Validate colors are hex to prevent SVG injection
  const safeColor = /^#[0-9A-Fa-f]{3,6}$/.test(color) ? color : '#6B6B78';
  const safeTextColor = /^#[0-9A-Fa-f]{3,6}$/.test(textColor) ? textColor : '#0F0F11';
  const safeLabel = escapeHtml(label);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30">
    <circle cx="15" cy="15" r="13" fill="${safeColor}" stroke="#0F0F11" stroke-width="2"/>
    <text x="15" y="20" text-anchor="middle" font-size="12" font-weight="bold" fill="${safeTextColor}" font-family="system-ui">${safeLabel}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
