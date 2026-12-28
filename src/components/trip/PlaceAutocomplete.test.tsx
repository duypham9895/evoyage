// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import PlaceAutocomplete from './PlaceAutocomplete';
import { searchPlaces } from '@/lib/geo/nominatim';
import { AA_NORMAL_TEXT, contrastRatio, textColorToken, tokenHex } from '@/lib/__tests__/wcag-contrast';

vi.mock('@/lib/geo/nominatim', () => ({
  searchPlaces: vi.fn().mockResolvedValue([]),
}));

function renderOrigin(value = '') {
  return render(
    <PlaceAutocomplete
      value={value}
      onChange={vi.fn()}
      onSelect={vi.fn()}
      label="Điểm đi"
      placeholder="VD: Thủ Thiêm, TP.HCM"
    />,
  );
}

describe('PlaceAutocomplete accessibility', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  // BUG(p3-accessibility-wcag): the visible <label> is not associated with the combobox, so its name is the placeholder. See docs/bugs/2026-11-01-p3-accessibility-wcag.md
  it('names the combobox by its visible label, not by the example placeholder (WCAG 1.3.1 / 4.1.2)', () => {
    renderOrigin();
    expect(screen.getByRole('combobox', { name: 'Điểm đi' })).toBeInTheDocument();
  });

  // BUG(p3-accessibility-wcag): the visible <label> is not associated with the combobox, so getByLabelText cannot find it. See docs/bugs/2026-11-01-p3-accessibility-wcag.md
  it('keeps the field label reachable after the user has typed a value', () => {
    renderOrigin('Quận 1');
    expect(screen.getByLabelText('Điểm đi')).toHaveValue('Quận 1');
  });

  it('keeps the placeholder as the accessible name when the label is empty (waypoint inputs)', () => {
    render(
      <PlaceAutocomplete
        value=""
        onChange={vi.fn()}
        onSelect={vi.fn()}
        label=""
        placeholder="Tìm điểm dừng"
      />,
    );
    expect(screen.getByRole('combobox', { name: 'Tìm điểm dừng' })).toBeInTheDocument();
  });

  // BUG(p3-accessibility-wcag): the field label uses --color-muted (#6B6B78), 3.30:1 on the surface card. Fixed: text-secondary. See docs/bugs/2026-11-01-p3-accessibility-wcag.md
  it('renders the field label with at least 4.5:1 contrast on the surface card (WCAG 1.4.3)', () => {
    renderOrigin();
    const label = screen.getByText('Điểm đi');
    const fg = tokenHex(textColorToken(label.className));
    expect(contrastRatio(fg, tokenHex('surface'))).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });
});

describe('PlaceAutocomplete clear-search and active descendant (#268, #269)', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stops loading and restores the GPS button when cleared before debounce fires (#268)', () => {
    vi.useFakeTimers();
    function Controlled() {
      const [val, setVal] = useState('');
      return (
        <PlaceAutocomplete
          value={val}
          onChange={setVal}
          onSelect={vi.fn()}
          label="Điểm đi"
          placeholder="VD: Thủ Thiêm, TP.HCM"
          showGpsButton
        />
      );
    }

    render(<Controlled />);
    const input = screen.getByRole('combobox', { name: 'Điểm đi' });
    fireEvent.change(input, { target: { value: 'Da' } });
    expect(screen.queryByRole('button', { name: 'use_my_current_location' })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '' } });
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByRole('button', { name: 'use_my_current_location' })).toBeInTheDocument();
  });

  it('links combobox aria-activedescendant to the highlighted option on arrow keys and clears on Escape (#269)', async () => {
    vi.useFakeTimers();
    vi.mocked(searchPlaces).mockResolvedValueOnce([
      { placeId: 1, displayName: 'Ho Chi Minh City, Vietnam', lat: 10.77, lng: 106.7, type: 'city' },
      { placeId: 2, displayName: 'Da Lat, Lam Dong, Vietnam', lat: 11.94, lng: 108.45, type: 'city' },
    ]);
    function Controlled() {
      const [val, setVal] = useState('');
      return (
        <PlaceAutocomplete
          value={val}
          onChange={setVal}
          onSelect={vi.fn()}
          label="Điểm đi"
          placeholder="VD: Thủ Thiêm, TP.HCM"
        />
      );
    }

    render(<Controlled />);
    const input = screen.getByRole('combobox', { name: 'Điểm đi' });
    fireEvent.change(input, { target: { value: 'Ho Chi' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const options = screen.getAllByRole('option');
    expect(options[0].id).toBeTruthy();
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).not.toHaveAttribute('aria-activedescendant');
  });
});
