import { formatStationName } from '@/lib/stations/format-station-name';
import type { TripPlan } from '@/types';

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;
const PIXEL_RATIO = 2;

export interface ShareCardStopInfo {
  readonly name: string;
  readonly powerKw: number;
  readonly chargeTimeMin: number;
  readonly isMore?: boolean;
}

export function getShareStopInfo(stop: TripPlan['chargingStops'][number]): ShareCardStopInfo {
  if ('selected' in stop) {
    return {
      name: formatStationName(stop.selected.station.name),
      powerKw: stop.selected.station.maxPowerKw,
      chargeTimeMin: Math.round(stop.selected.estimatedChargeTimeMin),
    };
  }
  return {
    name: formatStationName(stop.station.name),
    powerKw: stop.station.maxPowerKw,
    chargeTimeMin: stop.estimatedChargingTimeMin,
  };
}

export function formatShareDuration(min: number, locale: string): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}${locale === 'vi' ? ' phút' : 'min'}`;
  if (m === 0) return `${h}h`;
  return `${h}h${m}m`;
}

export function truncateShareText(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max).trimEnd()}...`;
}

function drawTruncatedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
) {
  let output = text;
  if (ctx.measureText(output).width <= maxWidth) {
    ctx.fillText(output, x, y);
    return;
  }
  while (output.length > 1 && ctx.measureText(`${output}...`).width > maxWidth) {
    output = output.slice(0, -1).trimEnd();
  }
  ctx.fillText(`${output}...`, x, y);
}

/**
 * Render the 1200x630 share card directly onto an HTML5 2D canvas at 2x DPI.
 * Avoids `html-to-image` offscreen `<foreignObject>` compositing bugs across
 * Chromium, WebKit, and Firefox.
 */
export async function renderShareCardToPngBlob(
  tripPlan: TripPlan,
  locale: string,
): Promise<Blob> {
  if (typeof document === 'undefined') {
    throw new Error('Canvas rendering requires a browser document');
  }

  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 500)),
    ]);
  }

  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH * PIXEL_RATIO;
  canvas.height = CARD_HEIGHT * PIXEL_RATIO;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  ctx.scale(PIXEL_RATIO, PIXEL_RATIO);
  ctx.textBaseline = 'middle';

  const fontStack = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const stops = tripPlan.chargingStops.map(getShareStopInfo);
  const displayStops: readonly ShareCardStopInfo[] = stops.length > 6
    ? [
        ...stops.slice(0, 2),
        {
          name: locale === 'vi' ? `+${stops.length - 4} điểm dừng khác` : `+${stops.length - 4} more stops`,
          powerKw: 0,
          chargeTimeMin: 0,
          isMore: true,
        },
        ...stops.slice(-2),
      ]
    : stops;

  const totalTime = tripPlan.totalDurationMin + tripPlan.totalChargingTimeMin;
  const startBattery = Math.round(tripPlan.batterySegments[0]?.startBatteryPercent ?? 80);
  const arrivalBattery = Math.round(tripPlan.arrivalBatteryPercent);
  const stopsLabel = locale === 'vi' ? `${stops.length} điểm sạc` : `${stops.length} stops`;

  // Full card background
  ctx.fillStyle = '#0d1117';
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // Header panel
  const heroHeight = 290;
  const grad = ctx.createLinearGradient(0, 0, CARD_WIDTH, heroHeight);
  grad.addColorStop(0, '#161b22');
  grad.addColorStop(1, '#0d1117');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, CARD_WIDTH, heroHeight);

  ctx.strokeStyle = '#30363d';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, heroHeight);
  ctx.lineTo(CARD_WIDTH, heroHeight);
  ctx.stroke();

  ctx.fillStyle = '#e6edf3';
  ctx.font = `700 40px ${fontStack}`;
  ctx.textAlign = 'center';
  drawTruncatedText(
    ctx,
    `${truncateShareText(tripPlan.startAddress, 25)} → ${truncateShareText(tripPlan.endAddress, 25)}`,
    CARD_WIDTH / 2,
    heroHeight / 2,
    CARD_WIDTH - 96,
  );

  // Body section
  const padX = 36;
  ctx.textAlign = 'left';

  ctx.fillStyle = '#e6edf3';
  ctx.font = `700 24px ${fontStack}`;
  drawTruncatedText(
    ctx,
    `${truncateShareText(tripPlan.startAddress, 50)} → ${truncateShareText(tripPlan.endAddress, 50)}`,
    padX,
    heroHeight + 36,
    CARD_WIDTH - padX * 2,
  );

  ctx.fillStyle = '#8b949e';
  ctx.font = `500 16px ${fontStack}`;
  ctx.fillText(
    `${tripPlan.totalDistanceKm} km    ·    ${formatShareDuration(totalTime, locale)}    ·    ${stopsLabel}`,
    padX,
    heroHeight + 68,
  );

  // Stops list divider
  const listTop = heroHeight + 92;
  ctx.strokeStyle = '#21262d';
  ctx.beginPath();
  ctx.moveTo(padX, listTop);
  ctx.lineTo(CARD_WIDTH - padX, listTop);
  ctx.stroke();

  const rows: Array<{ marker: string; color: string; label: string; meta: string }> = [
    {
      marker: 'A',
      color: '#22c55e',
      label: truncateShareText(tripPlan.startAddress, 52),
      meta: `${startBattery}%`,
    },
    ...displayStops.map((s) => ({
      marker: s.isMore ? '...' : '#',
      color: s.isMore ? '#8b949e' : '#eab308',
      label: truncateShareText(s.name, 52),
      meta: s.isMore
        ? ''
        : s.powerKw > 0
          ? `${s.powerKw}kW | ${s.chargeTimeMin}m`
          : `${s.chargeTimeMin}m`,
    })),
    {
      marker: 'B',
      color: '#ef4444',
      label: truncateShareText(tripPlan.endAddress, 52),
      meta: `${arrivalBattery}%`,
    },
  ];

  const footerTop = CARD_HEIGHT - 64;
  const availableRowSpace = Math.max(120, footerTop - (listTop + 14));
  const rowStep = Math.min(28, availableRowSpace / Math.max(rows.length, 1));

  rows.forEach((row, index) => {
    const y = listTop + 20 + index * rowStep;
    ctx.textAlign = 'center';
    ctx.fillStyle = row.color;
    ctx.font = `700 14px ${fontStack}`;
    ctx.fillText(row.marker, padX + 12, y);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#c9d1d9';
    ctx.font = `400 15px ${fontStack}`;
    drawTruncatedText(ctx, row.label, padX + 36, y, CARD_WIDTH - padX * 2 - 180);

    if (row.meta) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#8b949e';
      ctx.font = `500 14px ${fontStack}`;
      ctx.fillText(row.meta, CARD_WIDTH - padX, y);
    }
  });

  // Footer
  ctx.strokeStyle = '#21262d';
  ctx.beginPath();
  ctx.moveTo(padX, footerTop);
  ctx.lineTo(CARD_WIDTH - padX, footerTop);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#58a6ff';
  ctx.font = `600 15px ${fontStack}`;
  ctx.fillText('evoyage.duypham.me', padX, footerTop + 24);

  ctx.fillStyle = '#8b949e';
  ctx.font = `400 12px ${fontStack}`;
  ctx.fillText('EV Road Trip Planner', padX, footerTop + 44);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('Canvas toBlob returned null'));
      }
    }, 'image/png');
  });
}
