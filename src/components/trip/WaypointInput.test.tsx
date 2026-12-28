// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import WaypointInput, { type WaypointData } from './WaypointInput';

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    t: (key: string, params?: Record<string, string>) => {
      if (key === 'waypoints_reorder') return 'Drag to reorder';
      if (key === 'waypoints_return_to') return `Return to ${params?.name ?? ''}`;
      return key;
    },
  }),
}));

vi.mock('@/lib/geo/nominatim', () => ({
  searchPlaces: vi.fn().mockResolvedValue([]),
}));

afterEach(cleanup);

describe('WaypointInput reordering (#260)', () => {
  const waypoints = [
    { name: 'Bao Loc', coords: { lat: 11.54, lng: 107.8 } },
    { name: 'Duc Trong', coords: { lat: 11.73, lng: 108.37 } },
  ];

  it('makes only the drag handle draggable so text selection inside inputs stays intact', () => {
    const onReorder = vi.fn();
    const { container } = render(
      <WaypointInput
        waypoints={waypoints}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onUpdate={vi.fn()}
        onReorder={onReorder}
        isLoopTrip={false}
        onToggleLoop={vi.fn()}
        startName="HCMC"
      />,
    );

    const row0 = container.querySelector('[data-waypoint-row="0"]')!;
    const row1 = container.querySelector('[data-waypoint-row="1"]')!;
    const handle0 = screen.getByRole('button', { name: 'Drag to reorder 1' });

    expect(row0).not.toHaveAttribute('draggable', 'true');
    expect(handle0).toHaveAttribute('draggable', 'true');

    const data = new Map<string, string>();
    const dt = {
      effectAllowed: '',
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
    };
    fireEvent.dragStart(handle0, { dataTransfer: dt });
    fireEvent.dragOver(row1, { dataTransfer: dt });
    fireEvent.drop(row1, { dataTransfer: dt });
    expect(onReorder).toHaveBeenCalledWith(0, 1);
  });

  it('moves focus along with the reordered waypoint across consecutive ArrowDown and ArrowUp presses', () => {
    function Controlled() {
      const [items, setItems] = useState<WaypointData[]>([
        { name: 'Alpha', coords: { lat: 11.1, lng: 107.1 } },
        { name: 'Beta', coords: { lat: 11.2, lng: 107.2 } },
        { name: 'Gamma', coords: { lat: 11.3, lng: 107.3 } },
      ]);
      return (
        <WaypointInput
          waypoints={items}
          onAdd={vi.fn()}
          onRemove={vi.fn()}
          onUpdate={vi.fn()}
          onReorder={(from, to) => {
            setItems((prev) => {
              const next = [...prev];
              const [moved] = next.splice(from, 1);
              next.splice(to, 0, moved);
              return next;
            });
          }}
          isLoopTrip={false}
          onToggleLoop={vi.fn()}
          startName="HCMC"
        />
      );
    }

    render(<Controlled />);
    const handle1 = screen.getByRole('button', { name: 'Drag to reorder 1' });
    handle1.focus();

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getAllByRole('combobox').map((el) => (el as HTMLInputElement).value)).toEqual(['Beta', 'Alpha', 'Gamma']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Drag to reorder 2' }));

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getAllByRole('combobox').map((el) => (el as HTMLInputElement).value)).toEqual(['Beta', 'Gamma', 'Alpha']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Drag to reorder 3' }));

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(screen.getAllByRole('combobox').map((el) => (el as HTMLInputElement).value)).toEqual(['Beta', 'Alpha', 'Gamma']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Drag to reorder 2' }));
  });
});
