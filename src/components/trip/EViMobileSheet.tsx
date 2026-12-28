'use client';

import { useEffect, useRef } from 'react';
import { useLocale } from '@/lib/locale';
import { hapticLight } from '@/lib/haptics';
import EVi from '@/components/EVi';
import type { EViTripParams } from '@/lib/evi/types';

interface EViMobileSheetProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onTripParsed: (params: EViTripParams) => void;
  readonly onPlanTrip: (params: EViTripParams) => void;
  readonly onFindNearbyStations: () => void;
  readonly isPlanning: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function EViMobileSheet({
  isOpen,
  onClose,
  onTripParsed,
  onPlanTrip,
  onFindNearbyStations,
  isPlanning,
}: EViMobileSheetProps) {
  const { t } = useLocale();
  const sheetRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  // Move focus into the sheet on open and restore it to the trigger on close (#247)
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      wasOpenRef.current = true;
      const frame = requestAnimationFrame(() => {
        const root = sheetRef.current;
        if (!root) return;
        const preferred = root.querySelector<HTMLElement>('input:not([disabled])')
          ?? root.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        preferred?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }

    if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      const frame = requestAnimationFrame(() => {
        const fallback = document.querySelector<HTMLElement>('[data-evi-fab-trigger="true"]');
        const target = previous && previous.isConnected && previous !== document.body ? previous : fallback;
        target?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [isOpen]);

  // Trap Tab inside the open sheet and close on Escape (#247)
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && sheetRef.current) {
        const focusable = Array.from(sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || !sheetRef.current.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !sheetRef.current.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  return (
    <div
      ref={sheetRef}
      role="dialog"
      aria-modal="true"
      aria-hidden={!isOpen || undefined}
      inert={!isOpen || undefined}
      aria-label={t('evi_sheet_title')}
      className={`${isOpen ? 'flex' : 'hidden'} fixed inset-0 z-[800] flex-col bg-[var(--color-surface)] lg:hidden`}
    >
      <header className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-surface-hover)] min-h-[52px]">
        <h2 className="font-[family-name:var(--font-heading)] font-semibold text-base text-[var(--color-foreground)]">
          {t('evi_sheet_title')}
        </h2>
        <button
          type="button"
          onClick={() => { hapticLight(); onClose(); }}
          aria-label={t('evi_sheet_close')}
          className="px-3 py-1.5 rounded-md text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)] transition-colors"
        >
          {t('evi_sheet_close')}
        </button>
      </header>
      <div className="flex-1 min-h-0 flex flex-col">
        <EVi
          onTripParsed={onTripParsed}
          onPlanTrip={onPlanTrip}
          onFindNearbyStations={onFindNearbyStations}
          isPlanning={isPlanning}
          isActive={isOpen}
        />
      </div>
    </div>
  );
}
