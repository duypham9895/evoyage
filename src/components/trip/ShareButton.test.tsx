// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import en from '@/locales/en.json';
import ShareButton from './ShareButton';
import type { TripPlan } from '@/types';

const messages = en as Record<string, string>;

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    t: (key: string) => messages[key] ?? key,
    locale: 'en',
  }),
}));

vi.mock('@/lib/analytics', () => ({ trackShareClicked: vi.fn() }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,') } }));
const renderShareCardToPngBlobMock = vi.fn();
vi.mock('@/lib/trip/share-card-canvas', async () => {
  const actual = await vi.importActual<typeof import('@/lib/trip/share-card-canvas')>(
    '@/lib/trip/share-card-canvas',
  );
  return {
    ...actual,
    renderShareCardToPngBlob: (...args: unknown[]) => renderShareCardToPngBlobMock(...args),
  };
});

const TRIP_PLAN = {
  tripId: 'trip-1',
  startAddress: 'Ho Chi Minh City',
  endAddress: 'Vung Tau',
  startCoord: { lat: 10.7769, lng: 106.7009 },
  endCoord: { lat: 10.346, lng: 107.0843 },
  polyline: 'poly',
  totalDistanceKm: 95,
  totalDurationMin: 120,
  chargingStops: [],
  warnings: [],
  batterySegments: [],
  arrivalBatteryPercent: 60,
  totalChargingTimeMin: 0,
} as unknown as TripPlan;

const SHARED_PATH = '/plan?start=Ho%20Chi%20Minh&end=Vung%20Tau&vid=veh-1';

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.history.replaceState(null, '', SHARED_PATH);
  // Short-link creation fails (server error) so the fallback path runs.
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })));
  writeText = vi.fn();
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openModalAndCopy() {
  render(<ShareButton tripPlan={TRIP_PLAN} />);
  fireEvent.click(screen.getAllByRole('button', { name: messages.share_button })[0]);
  fireEvent.click(await screen.findByRole('button', { name: messages.share_copy_link }));
}

describe('ShareButton — copy link fallback', () => {
  it('copies the full URL and says so when short-link creation fails but the fallback copy succeeds', async () => {
    writeText.mockResolvedValue(undefined);

    await openModalAndCopy();

    expect(await screen.findByText(messages.share_link_error)).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(window.location.href);
  });

  // BUG(p2-sharing-flow): when the fallback clipboard write also fails, the UI still says "The full URL has been copied instead". See docs/bugs/2026-11-01-p2-sharing-flow.md
  it('does not claim the full URL was copied when the fallback clipboard write also fails', async () => {
    writeText.mockRejectedValue(new DOMException('Document is not focused', 'NotAllowedError'));

    await openModalAndCopy();

    // Wait until the fallback attempt has run and the handler has settled.
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: messages.share_copy_link })).not.toBeDisabled(),
    );

    expect(screen.queryByText(/has been copied/i)).not.toBeInTheDocument();
  });

  it('says the copy failed and shows the full URL for manual copy when the fallback clipboard write also fails', async () => {
    writeText.mockRejectedValue(new DOMException('Document is not focused', 'NotAllowedError'));

    await openModalAndCopy();

    expect(
      await screen.findByText(`${messages.share_copy_failed} ${window.location.href}`),
    ).toBeInTheDocument();
  });
});

describe('ShareButton — share card station names', () => {
  it('renders the feed direction tag as plain text, not a raw "<chiều đi>" tag', () => {
    const plan = {
      ...TRIP_PLAN,
      chargingStops: [
        { station: { name: 'Trạm dừng nghỉ Km 45 <chiều đi>', maxPowerKw: 150 }, estimatedChargingTimeMin: 20 },
        { selected: { station: { name: 'Trạm Km 80 <chiều về>', maxPowerKw: 60 }, estimatedChargeTimeMin: 25 } },
      ],
    } as unknown as TripPlan;

    const { container } = render(<ShareButton tripPlan={plan} />);

    expect(container.textContent).not.toMatch(/<chiều/);
    expect(container.textContent).toContain('Trạm dừng nghỉ Km 45 (chiều đi)');
    expect(container.textContent).toContain('Trạm Km 80 (chiều về)');
  });
});

// Finding 3 (p2-sharing-flow): on mobile ShareButton sits inside MobileBottomSheet (`fixed z-40`), whose
// stacking context capped the modal below FeedbackFAB (z 800), so the FAB covered the modal's X.
// jsdom has no layout or stacking, so these pin the two parts of the fix: the modal leaves the sheet's
// subtree, and its own z-index beats the FAB's.
describe('ShareButton — modal layering (Finding 3)', () => {
  const FEEDBACK_FAB_Z = 800;

  function openModalInsideSheet() {
    render(
      <div data-testid="sheet">
        <ShareButton tripPlan={TRIP_PLAN} />
      </div>,
    );
    fireEvent.click(screen.getAllByRole('button', { name: messages.share_button })[0]);
    return screen.getByRole('dialog');
  }

  it('renders the share modal as a direct child of document.body, outside the bottom-sheet container', () => {
    const dialog = openModalInsideSheet();
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByTestId('sheet')).not.toContainElement(dialog);
  });

  it('gives the modal overlay a z-index above the feedback FAB', () => {
    const dialog = openModalInsideSheet();
    const z = Number(/(?:^|\s)z-\[(\d+)\]/.exec(dialog.className)?.[1]);
    expect(z).toBeGreaterThan(FEEDBACK_FAB_Z);
  });

  it('closes the modal when the X button is clicked', () => {
    openModalInsideSheet();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('ShareButton — planned share snapshot (#254) and image error display (#262)', () => {
  it('uses shareParams instead of unsubmitted window.location edits and invalidates cache when shareParams changes (#254)', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://evoyage.duypham.me/s/AbC1234' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://evoyage.duypham.me/s/XyZ9876' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    writeText.mockResolvedValue(undefined);

    window.history.replaceState(null, '', '/plan?start=HCMC&end=Hanoi');
    const firstParams = 'start=HCMC&end=Da+Lat&slat=10.776900&slng=106.700900&elat=11.940400&elng=108.458300&vid=veh-1';
    const { rerender } = render(<ShareButton tripPlan={TRIP_PLAN} shareParams={firstParams} />);

    fireEvent.click(screen.getAllByRole('button', { name: messages.share_button })[0]);
    fireEvent.click(await screen.findByRole('button', { name: messages.share_copy_link }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ params: firstParams });

    const secondParams = 'start=HCMC&end=Vung+Tau&vid=veh-1';
    rerender(<ShareButton tripPlan={TRIP_PLAN} shareParams={secondParams} />);
    fireEvent.click(await screen.findByRole('button', { name: messages.share_copy_link }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({ params: secondParams });
  });

  it('shows the image error alert when PNG rendering fails even while linkState is idle (#262)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderShareCardToPngBlobMock.mockRejectedValueOnce(new Error('canvas failure'));

    render(<ShareButton tripPlan={TRIP_PLAN} />);
    fireEvent.click(screen.getAllByRole('button', { name: messages.share_button })[0]);
    fireEvent.click(await screen.findByRole('button', { name: messages.share_download }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(messages.share_error);
    expect(screen.getByRole('button', { name: messages.share_copy_link })).toBeEnabled();
  });
});
