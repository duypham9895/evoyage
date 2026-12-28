// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import FeedbackModal from './FeedbackModal';
import { AA_NORMAL_TEXT, contrastRatio, textColorToken, tokenHex } from '@/lib/__tests__/wcag-contrast';

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({ t: (key: string) => key }),
}));

describe('FeedbackModal — category-specific submission fields', () => {
  const select = (category: string) => fireEvent.click(screen.getByText(`feedback_cat_${category}`));
  const back = () => fireEvent.click(screen.getByRole('button', { name: 'feedback_back' }));
  const fill = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  async function submit() {
    const post = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', post);
    fill(/feedback_field_description/, 'Feedback for the current category');
    fireEvent.click(screen.getByRole('button', { name: 'feedback_submit' }));
    await screen.findByText('feedback_success_title');
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe('/api/feedback');
    return JSON.parse(String(post.mock.calls[0][1]?.body)) as Record<string, unknown>;
  }

  beforeEach(() => {
    localStorage.clear();
    render(<FeedbackModal isOpen onClose={() => {}} />);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('omits hidden support contacts when switching to general feedback (#232)', async () => {
    select('contact_support');
    fill('feedback_field_name', 'Test User');
    fill('feedback_field_phone', '0000000000');
    back();
    select('general_feedback');
    expect(screen.queryByLabelText('feedback_field_phone')).not.toBeInTheDocument();

    const body = await submit();
    expect(body.category).toBe('GENERAL_FEEDBACK');
    expect(body).not.toHaveProperty('name');
    expect(body).not.toHaveProperty('phone');
  });

  it('retains the support draft and sends trimmed contacts when returning to support', async () => {
    select('contact_support');
    fill(/feedback_field_email/, 'qa@example.com');
    fill('feedback_field_name', ' Test User ');
    fill('feedback_field_phone', ' 0000000000 ');
    back();
    select('general_feedback');
    back();
    select('contact_support');

    expect(await submit()).toMatchObject({
      category: 'CONTACT_SUPPORT', email: 'qa@example.com', name: 'Test User', phone: '0000000000',
    });
  });

  it('does not carry contacts into a different category after a failed support request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
    select('contact_support');
    fill(/feedback_field_email/, 'qa@example.com');
    fill('feedback_field_phone', '0000000000');
    fill(/feedback_field_description/, 'Support request while offline');
    fireEvent.click(screen.getByRole('button', { name: 'feedback_submit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'feedback_retry' }));
    back();
    select('report_issue');

    const body = await submit();
    expect(body).toMatchObject({ category: 'REPORT_ISSUE', email: 'qa@example.com' });
    expect(body).not.toHaveProperty('phone');
  });

  it.each([
    ['request_feature', { useCase: 'Plan a weekend trip' }],
    ['report_issue', { stepsToReproduce: 'Steps for a different report' }],
    ['station_data_error', { stationName: 'Test station', correctInfo: 'Updated station address' }],
    ['missing_station', { stationName: 'Test station' }],
    ['route_feedback', { rating: 4 }],
  ] as const)('only sends the applicable details for %s after switching categories', async (category, expected) => {
    select('report_issue');
    fill('feedback_field_steps', 'Steps for a different report');
    back();
    select('station_data_error');
    fill('feedback_field_station', 'Test station');
    fill('feedback_field_correct_info', 'Updated station address');
    back();
    select('route_feedback');
    fireEvent.click(screen.getAllByRole('radio')[3]);
    back();
    select('request_feature');
    fill('feedback_field_use_case', 'Plan a weekend trip');
    back();
    select(category);

    const body = await submit();
    expect(body).toMatchObject({ category: category.toUpperCase(), ...expected });
    for (const field of ['stepsToReproduce', 'stationName', 'correctInfo', 'rating', 'useCase']) {
      if (!(field in expected)) expect(body).not.toHaveProperty(field);
    }
  });
});

describe('FeedbackModal — characterization (react-hooks compiler refactor)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('starts on the category step when no stationContext is given', () => {
    render(<FeedbackModal isOpen={true} onClose={() => {}} />);

    expect(screen.getByText('feedback_category_prompt')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('feedback_ph_general')).not.toBeInTheDocument();
  });

  it('lands on the form with STATION_DATA_ERROR when stationContext is given', async () => {
    render(
      <FeedbackModal
        isOpen={true}
        onClose={() => {}}
        stationContext={{ stationId: 's1', stationName: 'Station One' }}
      />,
    );

    // findBy* passes whether the step is set during the initial render or
    // lands one render later via an effect.
    expect(await screen.findByText('feedback_cat_station_data_error')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('feedback_ph_station')).toBeInTheDocument();
  });

  it('prefills email from localStorage evoyage-feedback-email', async () => {
    localStorage.setItem('evoyage-feedback-email', 'saved@example.com');

    render(
      <FeedbackModal
        isOpen={true}
        onClose={() => {}}
        stationContext={{ stationId: 's1', stationName: 'Station One' }}
      />,
    );

    expect(await screen.findByDisplayValue('saved@example.com')).toBeInTheDocument();
  });

  it('submits a numeric formOpenedAt stamped no later than submit time', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(
      <FeedbackModal
        isOpen={true}
        onClose={() => {}}
        stationContext={{ stationId: 's1', stationName: 'Station One' }}
      />,
    );

    const description = await screen.findByPlaceholderText('feedback_ph_station');
    fireEvent.change(description, {
      target: { value: 'This description is definitely long enough.' },
    });

    const submitButton = screen.getByRole('button', { name: 'feedback_submit' });
    const beforeSubmit = Date.now();
    fireEvent.click(submitButton);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body as string) as { formOpenedAt: unknown };

    expect(body).toMatchObject({ category: 'STATION_DATA_ERROR', stationId: 's1', stationName: 'Station One' });
    expect(typeof body.formOpenedAt).toBe('number');
    expect(body.formOpenedAt as number).toBeGreaterThan(0);
    expect(body.formOpenedAt as number).toBeLessThanOrEqual(beforeSubmit + 1);
  });
  it('submits formElapsedMs measured on the client between form open and submit', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as unknown as typeof fetch;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);

    render(
      <FeedbackModal
        isOpen={true}
        onClose={() => {}}
        stationContext={{ stationId: 's1', stationName: 'Station One' }}
      />,
    );

    fireEvent.change(await screen.findByPlaceholderText('feedback_ph_station'), {
      target: { value: 'This description is definitely long enough.' },
    });

    nowSpy.mockReturnValue(1_007_500);
    fireEvent.click(screen.getByRole('button', { name: 'feedback_submit' }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as { formElapsedMs: unknown };
    expect(body.formElapsedMs).toBe(7_500);
  });

  // BUG(p2-feedback-form-failures): a decimal-comma coordinate ('10,7626') is sent as Number() -> NaN -> JSON null, which the API rejects. See docs/bugs/2026-11-01-p2-feedback-form-failures.md
  it('normalises decimal-comma coordinates for MISSING_STATION instead of sending null', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<FeedbackModal isOpen={true} onClose={() => {}} />);
    fireEvent.click(screen.getByText('feedback_cat_missing_station'));

    fireEvent.change(await screen.findByPlaceholderText('feedback_ph_missing_station'), {
      target: { value: 'A new charging station near District 1.' },
    });
    fireEvent.change(screen.getByLabelText('feedback_field_proposed_lat'), { target: { value: '10,7626' } });
    fireEvent.change(screen.getByLabelText('feedback_field_proposed_lng'), { target: { value: '106,6602' } });
    fireEvent.click(screen.getByRole('button', { name: 'feedback_submit' }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
    expect(body.proposedLatitude).toBe(10.7626);
    expect(body.proposedLongitude).toBe(106.6602);
  });

  // BUG(p2-feedback-form-failures): a 400 whose details name a field the form does not render (e.g. proposedLatitude) is swallowed silently. See docs/bugs/2026-11-01-p2-feedback-form-failures.md
  it('shows a visible error when the server rejects a field the form does not render', async () => {
    const jsonMock = vi.fn().mockResolvedValue({
      success: false,
      error: 'Dữ liệu không hợp lệ',
      details: [{ path: ['proposedLatitude'], message: 'Invalid input: expected number, received null' }],
    });
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 400, json: jsonMock });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<FeedbackModal isOpen={true} onClose={() => {}} />);
    fireEvent.click(screen.getByText('feedback_cat_missing_station'));
    fireEvent.change(await screen.findByPlaceholderText('feedback_ph_missing_station'), {
      target: { value: 'A new charging station near District 1.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'feedback_submit' }));

    // Accept either fix: the error step (submit button gone, retry shown) or an inline message on the form.
    // Do not wait on the submit button here: setStep('error') removes it.
    await vi.waitFor(() => expect(jsonMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      const errorStepShown = screen.queryByText('feedback_error_message') !== null;
      const detailShown = screen.queryByText(/expected number, received null/) !== null;
      const invalidInputShown = screen.queryByText('feedback_invalid_input') !== null;
      expect(errorStepShown || detailShown || invalidInputShown).toBe(true);
    });
  });

  it('shows an inline error and sends nothing for an unparseable or out-of-range coordinate', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<FeedbackModal isOpen={true} onClose={() => {}} />);
    fireEvent.click(screen.getByText('feedback_cat_missing_station'));
    fireEvent.change(await screen.findByPlaceholderText('feedback_ph_missing_station'), {
      target: { value: 'A new charging station near District 1.' },
    });
    fireEvent.change(screen.getByLabelText('feedback_field_proposed_lat'), { target: { value: '10.7626, 106.6602' } });
    fireEvent.change(screen.getByLabelText('feedback_field_proposed_lng'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: 'feedback_submit' }));

    expect(await screen.findByText('feedback_lat_invalid')).toBeInTheDocument();
    expect(screen.getByText('feedback_lng_invalid')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // BUG(D5-feedback-admin-shell): helper text used --color-muted (#6B6B78), below 4.5:1 on the modal surface. Fixed: text-secondary (DESIGN.md D5).
  it('renders the category prompt with at least 4.5:1 contrast on the modal surface (WCAG 1.4.3)', () => {
    render(<FeedbackModal isOpen={true} onClose={() => {}} />);
    const prompt = screen.getByText('feedback_category_prompt');
    const fg = tokenHex(textColorToken(prompt.className));
    expect(contrastRatio(fg, tokenHex('surface'))).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });

  it('clears support email validation error when switching to general feedback (#233)', async () => {
    render(<FeedbackModal isOpen={true} onClose={() => {}} />);
    fireEvent.click(screen.getByText('feedback_cat_contact_support'));
    fireEvent.change(await screen.findByLabelText(/feedback_field_description/), {
      target: { value: 'Need help with my trip plan.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'feedback_submit' }));
    expect(await screen.findByText('feedback_email_required')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'feedback_back' }));
    fireEvent.click(screen.getByText('feedback_cat_general_feedback'));
    expect(screen.queryByText('feedback_email_required')).not.toBeInTheDocument();
  });

  it('portals to document.body, traps Tab/Shift+Tab inside the dialog, and skips hidden honeypot (#234)', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open feedback';
    document.body.appendChild(opener);
    opener.focus();

    const { unmount } = render(
      <div data-testid="app-root">
        <FeedbackModal isOpen={true} onClose={() => {}} />
      </div>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Move to form step to include honeypot input in DOM
    fireEvent.click(screen.getByText('feedback_cat_report_issue'));
    const honeypot = document.getElementById('feedback-website') as HTMLInputElement;
    expect(honeypot).toBeInTheDocument();

    // Tabbing around from Shift+Tab on first focusable stays inside dialog and never lands on honeypot
    const firstBtn = dialog.querySelector<HTMLButtonElement>('button')!;
    firstBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(honeypot);

    // Forward Tab from last focusable wraps back to first focusable inside dialog
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>('button, input, textarea'))
      .filter((el) => !el.hasAttribute('disabled') && !el.closest('[aria-hidden="true"]') && el.tabIndex !== -1);
    const lastEl = focusables[focusables.length - 1]!;
    lastEl.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false });
    expect(document.activeElement).toBe(focusables[0]);

    unmount();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('restores focus to remounted feedback FAB trigger when opener unmounted as document.body (#234)', async () => {
    const { unmount } = render(<FeedbackModal isOpen={true} onClose={() => {}} />);
    // Simulate FeedbackFAB having unmounted the trigger before the modal mounted
    document.body.focus();

    const remountedFab = document.createElement('button');
    remountedFab.setAttribute('data-feedback-fab-trigger', 'true');
    document.body.appendChild(remountedFab);

    unmount();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    expect(document.activeElement).toBe(remountedFab);
    remountedFab.remove();
  });
});
