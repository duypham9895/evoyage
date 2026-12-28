// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import BatteryStatusPanel from '@/components/trip/BatteryStatusPanel';
import vi_dict from '@/locales/vi.json';
import en_dict from '@/locales/en.json';
import { AA_NORMAL_TEXT, contrastRatio, textColorToken, tokenHex } from '@/lib/__tests__/wcag-contrast';

const mockLocaleState = { current: 'vi' as 'vi' | 'en' };
const dicts = { vi: vi_dict, en: en_dict } as const;

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    locale: mockLocaleState.current,
    toggleLocale: () => {},
    t: (key: string, params?: Record<string, string | number>) => {
      const raw = (dicts[mockLocaleState.current] as Record<string, string>)[key] ?? key;
      if (!params) return raw;
      return Object.entries(params).reduce(
        (acc, [k, v]) => acc.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v)),
        raw,
      );
    },
    tBi: (obj: { messageVi: string; messageEn: string }) =>
      mockLocaleState.current === 'vi' ? obj.messageVi : obj.messageEn,
  }),
}));

vi.mock('@/lib/haptics', () => ({
  hapticTick: () => {},
  hapticLight: () => {},
}));

const baseProps = {
  vehicle: {
    brand: 'VinFast',
    model: 'VF8',
    variant: null,
    officialRangeKm: 420,
  },
  currentBattery: 80,
  minArrival: 15,
  rangeSafetyFactor: 0.8,
  onCurrentBatteryChange: vi.fn(),
  onMinArrivalChange: vi.fn(),
  onRangeSafetyFactorChange: vi.fn(),
};

describe('BatteryStatusPanel — input lock (spec: trip-calc-input-lock §3.1)', () => {
  beforeEach(() => {
    mockLocaleState.current = 'vi';
    baseProps.onCurrentBatteryChange = vi.fn();
    baseProps.onMinArrivalChange = vi.fn();
    baseProps.onRangeSafetyFactorChange = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders all sliders disabled when disabled=true', () => {
    render(<BatteryStatusPanel {...baseProps} disabled />);
    const sliders = screen.getAllByRole('slider');
    expect(sliders.length).toBeGreaterThanOrEqual(2); // current battery + min arrival
    sliders.forEach((slider) => expect(slider).toBeDisabled());
  });

  it('renders all quick-select buttons disabled when disabled=true', () => {
    render(<BatteryStatusPanel {...baseProps} disabled />);
    // Battery quick-select (50/60/70/80/90/100) + driving-style presets (3)
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(0);
    buttons.forEach((btn) => expect(btn).toBeDisabled());
  });

  it('does not call onCurrentBatteryChange when a disabled quick-select button is clicked', () => {
    render(<BatteryStatusPanel {...baseProps} disabled />);
    const fiftyPctButton = screen.getByRole('button', { name: '50%' });
    fireEvent.click(fiftyPctButton);
    expect(baseProps.onCurrentBatteryChange).not.toHaveBeenCalled();
  });

  it('renders sliders enabled when disabled=false (default)', () => {
    render(<BatteryStatusPanel {...baseProps} />);
    const sliders = screen.getAllByRole('slider');
    sliders.forEach((slider) => expect(slider).not.toBeDisabled());
  });

  it('gives all three sliders distinct accessible names with percent valuetext (#226)', () => {
    render(<BatteryStatusPanel {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(vi_dict.range_safety_factor) }));

    expect(screen.getByRole('slider', { name: vi_dict.current_battery_label })).toHaveAttribute('aria-valuetext', '80%');
    expect(screen.getByRole('slider', { name: vi_dict.min_arrival_battery })).toHaveAttribute('aria-valuetext', '15%');
    expect(screen.getByRole('slider', { name: vi_dict.range_safety_factor })).toHaveAttribute('aria-valuetext', '80%');
  });

  it('opens a modal dialog for 100% RSF and Escape cancels while preserving the previous value (#225)', async () => {
    const onRangeSafetyFactorChange = vi.fn();
    render(
      <BatteryStatusPanel
        {...baseProps}
        rangeSafetyFactor={0.9}
        onRangeSafetyFactorChange={onRangeSafetyFactorChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: new RegExp(vi_dict.range_safety_factor) }));
    const hundredBtn = screen.getAllByRole('button', { name: '100%' }).at(-1)!;
    hundredBtn.focus();
    fireEvent.click(hundredBtn);

    const dialog = await screen.findByRole('dialog', { name: vi_dict.confirm_high_risk_title });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onRangeSafetyFactorChange).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(hundredBtn));
  });

  it('allows closing the 100% RSF confirmation dialog by clicking the backdrop (#225)', async () => {
    const onRangeSafetyFactorChange = vi.fn();
    render(
      <BatteryStatusPanel
        {...baseProps}
        rangeSafetyFactor={0.9}
        onRangeSafetyFactorChange={onRangeSafetyFactorChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: new RegExp(vi_dict.range_safety_factor) }));
    fireEvent.click(screen.getAllByRole('button', { name: '100%' }).at(-1)!);

    const dialog = await screen.findByRole('dialog', { name: vi_dict.confirm_high_risk_title });
    expect(dialog.className).toContain('pointer-events-none');
    expect((dialog.firstElementChild as HTMLElement).className).toContain('pointer-events-auto');
    expect(onRangeSafetyFactorChange).not.toHaveBeenCalled();
  });
});

describe('BatteryStatusPanel — information text contrast (DESIGN.md D5)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders battery labels and the min-arrival value with at least 4.5:1 contrast on the panel background', () => {
    mockLocaleState.current = 'vi';
    render(<BatteryStatusPanel {...baseProps} />);
    const infoText = [
      screen.getByText(vi_dict.current_battery_label),
      screen.getByText(vi_dict.min_arrival_battery),
      screen.getByText(vi_dict.driving_style),
      screen.getByText(`${baseProps.minArrival}%`),
    ];
    for (const el of infoText) {
      const fg = tokenHex(textColorToken(el.className));
      expect(contrastRatio(fg, tokenHex('background'))).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
  });
});
