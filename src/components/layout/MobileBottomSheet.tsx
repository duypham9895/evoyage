'use client';

import {
  useState,
  useRef,
  useCallback,
  useEffect,
  type ReactNode,
  type KeyboardEvent,
} from 'react';
import { useLocale } from '@/lib/locale';

type SnapPoint = 'peek' | 'half' | 'full';

const SNAP_HEIGHTS: Record<SnapPoint, number> = {
  peek: 120,  // Handle + tab bar + context hint
  half: 55,   // Percentage of viewport
  full: 92,   // Almost full screen
};

const SNAP_ORDER: readonly SnapPoint[] = ['peek', 'half', 'full'];

interface MobileBottomSheetProps {
  readonly children: ReactNode;
  readonly initialSnap?: SnapPoint;
  /** Set snap + increment trigger to force re-snap even to the same point */
  readonly snapTo?: { point: SnapPoint; trigger: number };
  readonly onSwipeLeft?: () => void;
  readonly onSwipeRight?: () => void;
  /** Called with the settled snap point whenever it changes (drag or snapTo). */
  readonly onSnapChange?: (point: SnapPoint) => void;
}

export default function MobileBottomSheet({
  children,
  initialSnap = 'half',
  snapTo,
  onSwipeLeft,
  onSwipeRight,
  onSnapChange,
}: MobileBottomSheetProps) {
  const { t } = useLocale();
  const [snap, setSnap] = useState<SnapPoint>(initialSnap);
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 800,
  );
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState(0);
  const startYRef = useRef(0);
  const didDragRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const lastTouchEndAtRef = useRef(0);
  const suppressClickTimerRef = useRef<number | null>(null);
  const [startHeight, setStartHeight] = useState(0);
  const sheetRef = useRef<HTMLDivElement>(null);

  // Recalculate snap height on resize / orientation change so landscape
  // rotation never pushes the handle and tab bar offscreen (#221).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateHeight = () => {
      setViewportHeight(Math.round(window.innerHeight));
    };
    window.addEventListener('resize', updateHeight);
    window.addEventListener('orientationchange', updateHeight);
    return () => {
      window.removeEventListener('resize', updateHeight);
      window.removeEventListener('orientationchange', updateHeight);
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    };
  }, []);

  // Allow parent to control snap point (e.g., auto-expand on results).
  // Adjusted during render rather than in an effect so the sheet never paints
  // at the old snap point first. `trigger` is the parent's force-resnap knob.
  const [lastSnapTrigger, setLastSnapTrigger] = useState<number | null>(null);
  if (snapTo && snapTo.trigger !== lastSnapTrigger) {
    setLastSnapTrigger(snapTo.trigger);
    setSnap(snapTo.point);
  }

  useEffect(() => {
    onSnapChange?.(snap);
  }, [snap, onSnapChange]);

  const peekHeightPx = Math.min(SNAP_HEIGHTS.peek, Math.round(viewportHeight * 0.85));

  const getHeightPx = useCallback((point: SnapPoint): number => {
    if (point === 'peek') return peekHeightPx;
    return (viewportHeight * SNAP_HEIGHTS[point]) / 100;
  }, [peekHeightPx, viewportHeight]);

  const currentHeight = isDragging
    ? startHeight - dragOffset
    : getHeightPx(snap);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      didDragRef.current = false;
      setIsDragging(true);
      startYRef.current = e.touches[0].clientY;
      setStartHeight(getHeightPx(snap));
    },
    [snap, getHeightPx],
  );

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!isDragging) return;
    const deltaY = e.touches[0].clientY - startYRef.current;
    if (Math.abs(deltaY) > 5) didDragRef.current = true;
    setDragOffset(deltaY);
  }, [isDragging]);

  const finishDrag = useCallback((fromTouch: boolean) => {
    if (!isDragging) return;
    setIsDragging(false);

    const finalHeight = startHeight - dragOffset;

    // Snap to nearest point
    const peekH = peekHeightPx;
    const halfH = (viewportHeight * SNAP_HEIGHTS.half) / 100;
    const fullH = (viewportHeight * SNAP_HEIGHTS.full) / 100;

    const distances: [SnapPoint, number][] = [
      ['peek', Math.abs(finalHeight - peekH)],
      ['half', Math.abs(finalHeight - halfH)],
      ['full', Math.abs(finalHeight - fullH)],
    ];

    distances.sort((a, b) => a[1] - b[1]);
    setSnap(distances[0][0]);
    setDragOffset(0);
    if (fromTouch) {
      lastTouchEndAtRef.current = Date.now();
    }
    if (didDragRef.current) {
      suppressNextClickRef.current = true;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
      suppressClickTimerRef.current = window.setTimeout(() => {
        suppressNextClickRef.current = false;
        didDragRef.current = false;
        suppressClickTimerRef.current = null;
      }, 500);
    }
  }, [isDragging, dragOffset, startHeight, peekHeightPx, viewportHeight]);

  const handleTouchEnd = useCallback(() => {
    finishDrag(true);
  }, [finishDrag]);

  // Also handle mouse for testing on desktop
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging) return;
      const deltaY = e.clientY - startYRef.current;
      if (Math.abs(deltaY) > 5) didDragRef.current = true;
      setDragOffset(deltaY);
    };
    const handleMouseUp = () => {
      if (isDragging) finishDrag(false);
    };

    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, finishDrag]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      // Ignore synthetic compatibility mousedown emitted right after touchend (#224).
      if (Date.now() - lastTouchEndAtRef.current < 500) return;
      didDragRef.current = false;
      setIsDragging(true);
      startYRef.current = e.clientY;
      setStartHeight(getHeightPx(snap));
    },
    [snap, getHeightPx],
  );

  // Keyboard & single-tap snap cycling (#224)
  const handleHandleClick = useCallback(() => {
    if (didDragRef.current || suppressNextClickRef.current) {
      didDragRef.current = false;
      suppressNextClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      return;
    }
    setSnap((prev) => {
      const idx = SNAP_ORDER.indexOf(prev);
      return SNAP_ORDER[(idx + 1) % SNAP_ORDER.length]!;
    });
  }, []);

  const handleHandleKeyDown = useCallback((e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSnap((prev) => {
        const idx = SNAP_ORDER.indexOf(prev);
        return SNAP_ORDER[Math.min(SNAP_ORDER.length - 1, idx + 1)]!;
      });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSnap((prev) => {
        const idx = SNAP_ORDER.indexOf(prev);
        return SNAP_ORDER[Math.max(0, idx - 1)]!;
      });
    }
  }, []);

  // ─── Horizontal swipe detection for tab switching ───
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const handleContentTouchStart = useCallback((e: React.TouchEvent) => {
    // Do not hijack horizontal gestures on range sliders or opt-out controls (#222).
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('input[type="range"], [role="slider"], [data-no-sheet-swipe="true"]')) {
      swipeStartRef.current = null;
      return;
    }
    swipeStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  }, []);

  const handleContentTouchEnd = useCallback((e: React.TouchEvent) => {
    if (!swipeStartRef.current) return;
    const endX = e.changedTouches[0].clientX;
    const endY = e.changedTouches[0].clientY;
    const deltaX = endX - swipeStartRef.current.x;
    const deltaY = endY - swipeStartRef.current.y;
    swipeStartRef.current = null;

    // Only trigger if horizontal swipe is dominant and exceeds threshold
    if (Math.abs(deltaX) > 60 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
      if (deltaX < 0 && onSwipeLeft) {
        onSwipeLeft();
      } else if (deltaX > 0 && onSwipeRight) {
        onSwipeRight();
      }
    }
  }, [onSwipeLeft, onSwipeRight]);

  const handleAriaLabel =
    snap === 'peek'
      ? t('sheet_handle_aria_peek')
      : snap === 'full'
        ? t('sheet_handle_aria_full')
        : t('sheet_handle_aria_half');

  return (
    <div
      ref={sheetRef}
      data-testid="bottom-sheet"
      className="fixed bottom-0 left-0 right-0 z-40 flex flex-col bg-[var(--color-surface)] rounded-t-2xl shadow-[0_-8px_30px_rgba(0,0,0,0.5)] border-t border-[var(--color-surface-hover)] lg:hidden"
      style={{
        height: `${Math.max(peekHeightPx, Math.min(currentHeight, viewportHeight * 0.92))}px`,
        transition: isDragging ? 'none' : 'height 0.3s cubic-bezier(0.32, 0.72, 0, 1)',
        willChange: 'height',
      }}
    >
      {/* Drag / tap / keyboard handle (#224) */}
      <button
        type="button"
        data-testid="sheet-handle"
        aria-label={handleAriaLabel}
        aria-expanded={snap !== 'peek'}
        className="w-full min-h-[44px] shrink-0 flex flex-col items-center justify-center cursor-grab active:cursor-grabbing touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-accent)]"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onClick={handleHandleClick}
        onKeyDown={handleHandleKeyDown}
      >
        <div className="w-12 h-1.5 rounded-full bg-[var(--color-text-secondary)]/60" />
      </button>

      {/* Content area — flex column so EVi can use flex-1 for its layout */}
      <div
        className="flex-1 min-h-0 flex flex-col overflow-hidden overscroll-contain px-4 pb-safe"
        onTouchStart={handleContentTouchStart}
        onTouchEnd={handleContentTouchEnd}
      >
        {children}
      </div>
    </div>
  );
}
