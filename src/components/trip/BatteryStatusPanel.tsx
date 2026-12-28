'use client';

import { useState, useMemo, useRef, useCallback, useId } from 'react';
import { useLocale } from '@/lib/locale';
import { hapticTick } from '@/lib/haptics';
import Dialog from '@/components/ui/Dialog';
import { calculateUsableRange, getRangeSafetyWarning } from '@/lib/routing/range-calculator';
import {
  DEFAULT_RANGE_SAFETY_FACTOR,
  CONFIRMATION_THRESHOLD,
} from '@/types';

interface VehicleForPanel {
  readonly brand: string;
  readonly model: string;
  readonly variant?: string | null;
  readonly officialRangeKm: number;
}

interface BatteryStatusPanelProps {
  readonly vehicle: VehicleForPanel | null;
  readonly currentBattery: number;
  readonly minArrival: number;
  readonly rangeSafetyFactor: number;
  readonly onCurrentBatteryChange: (value: number) => void;
  readonly onMinArrivalChange: (value: number) => void;
  readonly onRangeSafetyFactorChange: (value: number) => void;
  readonly disabled?: boolean;
}

const BATTERY_QUICK_SELECT = [50, 60, 70, 80, 90, 100] as const;
const RSF_QUICK_SELECT = [0.60, 0.70, 0.80, 0.90, 1.00] as const;

/** Returns inline style for a filled slider track gradient */
function sliderFillStyle(value: number, min: number, max: number): React.CSSProperties {
  const pct = ((value - min) / (max - min)) * 100;
  return {
    background: `linear-gradient(to right, var(--color-accent) 0%, var(--color-accent) ${pct}%, var(--color-surface-hover) ${pct}%, var(--color-surface-hover) 100%)`,
  };
}

export default function BatteryStatusPanel({
  vehicle,
  currentBattery,
  minArrival,
  rangeSafetyFactor,
  onCurrentBatteryChange,
  onMinArrivalChange,
  onRangeSafetyFactorChange,
  disabled = false,
}: BatteryStatusPanelProps) {
  const { t, tBi } = useLocale();
  const idPrefix = useId();
  const currentBatteryId = `${idPrefix}-current-battery`;
  const minArrivalId = `${idPrefix}-min-arrival`;
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [pendingRSF, setPendingRSF] = useState<number | null>(null);
  const [isDraggingSlider, setIsDraggingSlider] = useState(false);
  const sliderRef = useRef<HTMLInputElement>(null);

  const vehicleForCalc = useMemo(() => vehicle
    ? {
        brand: vehicle.brand,
        model: vehicle.model,
        variant: vehicle.variant ?? null,
        officialRangeKm: vehicle.officialRangeKm,
      }
    : null, [vehicle]);

  const rangeResult = useMemo(() => {
    if (!vehicleForCalc) return null;
    return calculateUsableRange(vehicleForCalc, currentBattery, minArrival, rangeSafetyFactor);
  }, [vehicleForCalc, currentBattery, minArrival, rangeSafetyFactor]);

  const warning = useMemo(() => getRangeSafetyWarning(rangeSafetyFactor), [rangeSafetyFactor]);

  const vehicleName = vehicleForCalc
    ? vehicleForCalc.variant
      ? `${vehicleForCalc.brand} ${vehicleForCalc.model} ${vehicleForCalc.variant}`
      : `${vehicleForCalc.brand} ${vehicleForCalc.model}`
    : null;

  const handleRSFChange = (newValue: number) => {
    if (newValue >= CONFIRMATION_THRESHOLD) {
      setPendingRSF(newValue);
      setShowConfirmDialog(true);
    } else {
      onRangeSafetyFactorChange(newValue);
    }
  };

  const confirmRSF = () => {
    if (pendingRSF !== null) {
      onRangeSafetyFactorChange(pendingRSF);
    }
    setShowConfirmDialog(false);
    setPendingRSF(null);
  };

  const resetRSF = () => {
    onRangeSafetyFactorChange(DEFAULT_RANGE_SAFETY_FACTOR);
    setShowConfirmDialog(false);
    setPendingRSF(null);
  };

  const cancelConfirmRSF = () => {
    setShowConfirmDialog(false);
    setPendingRSF(null);
  };

  const getSliderLabelPosition = useCallback((value: number, min: number, max: number): string => {
    const pct = ((value - min) / (max - min)) * 100;
    // Offset to center the label over the thumb, accounting for thumb width
    return `calc(${pct}% - ${(pct - 50) * 0.3}px)`;
  }, []);

  const warningBorderColor =
    warning.level === 'danger'
      ? 'border-[var(--color-danger)]'
      : warning.level === 'warning'
        ? 'border-[var(--color-warn)]'
        : 'border-[var(--color-surface-hover)]';

  return (
    <div className={`space-y-4 p-3 rounded-lg bg-[var(--color-background)] border ${warningBorderColor} transition-colors`}>
      <h2 className="text-sm font-semibold font-[family-name:var(--font-heading)] text-[var(--color-text-secondary)] uppercase tracking-wider">
        {t('current_battery_title')}
      </h2>

      {/* Current battery slider */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <label htmlFor={currentBatteryId} className="text-xs text-[var(--color-text-secondary)]">
            {t('current_battery_label')}
          </label>
          <span className="text-lg font-bold font-[family-name:var(--font-mono)] text-[var(--color-accent)]">
            {currentBattery}%
          </span>
        </div>
        <div className="relative">
          {isDraggingSlider && (
            <div
              className="absolute -top-8 transform -translate-x-1/2 px-2 py-0.5 rounded-md bg-[var(--color-accent)] text-[var(--color-background)] text-xs font-bold pointer-events-none transition-opacity"
              style={{ left: getSliderLabelPosition(currentBattery, 10, 100) }}
            >
              {currentBattery}%
            </div>
          )}
          <input
            ref={sliderRef}
            id={currentBatteryId}
            type="range"
            min={10}
            max={100}
            step={5}
            value={currentBattery}
            aria-valuetext={`${currentBattery}%`}
            onChange={(e) => onCurrentBatteryChange(parseInt(e.target.value, 10))}
            onPointerDown={() => setIsDraggingSlider(true)}
            onPointerUp={() => setIsDraggingSlider(false)}
            onPointerLeave={() => setIsDraggingSlider(false)}
            onPointerCancel={() => setIsDraggingSlider(false)}
            disabled={disabled}
            aria-disabled={disabled}
            className="w-full disabled:opacity-60 disabled:cursor-not-allowed"
            style={sliderFillStyle(currentBattery, 10, 100)}
          />
        </div>
        <div className="flex gap-1.5 mt-2">
          {BATTERY_QUICK_SELECT.map((val) => (
            <button
              key={val}
              onClick={() => { hapticTick(); onCurrentBatteryChange(val); }}
              disabled={disabled}
              className={`flex-1 py-2 text-xs rounded-lg transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                currentBattery === val
                  ? 'bg-[var(--color-accent)] text-[var(--color-background)] font-semibold'
                  : 'bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              {val}%
            </button>
          ))}
        </div>
      </div>

      {/* Min arrival slider */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <label htmlFor={minArrivalId} className="text-xs text-[var(--color-text-secondary)]">
            {t('min_arrival_battery')}
          </label>
          <span className="text-sm font-[family-name:var(--font-mono)] text-[var(--color-text-secondary)]">
            {minArrival}%
          </span>
        </div>
        <input
          id={minArrivalId}
          type="range"
          min={5}
          max={30}
          step={5}
          value={minArrival}
          aria-valuetext={`${minArrival}%`}
          onChange={(e) => onMinArrivalChange(parseInt(e.target.value, 10))}
          disabled={disabled}
          aria-disabled={disabled}
          className="w-full disabled:opacity-60 disabled:cursor-not-allowed"
          style={sliderFillStyle(minArrival, 5, 30)}
        />
      </div>

      {/* Live range readout */}
      {rangeResult && vehicleName && (
        <div className="p-3 bg-[var(--color-surface)] rounded-lg">
          <div className="text-xs text-[var(--color-text-secondary)] mb-1">
            {t('usable_range')}
          </div>
          <div className="text-2xl font-bold font-[family-name:var(--font-mono)] text-[var(--color-accent)]">
            ~{Math.round(rangeResult.usableRangeKm)} km
          </div>
          <div className="text-xs text-[var(--color-text-secondary)] mt-1">
            {t('vehicle_at_battery', { vehicle: vehicleName, percent: currentBattery })}
          </div>
        </div>
      )}

      {/* Driving style presets */}
      <div>
        <label className="text-xs text-[var(--color-text-secondary)] mb-2 block">{t('driving_style' as Parameters<typeof t>[0])}</label>
        <div className="flex gap-1.5">
          {([
            { label: 'driving_style_eco', value: 0.70 },
            { label: 'driving_style_normal', value: 0.80 },
            { label: 'driving_style_sport', value: 0.90 },
          ] as const).map(({ label: lbl, value }) => {
            const isSelected = Math.abs(rangeSafetyFactor - value) < 0.05;
            return (
              <button
                key={lbl}
                onClick={() => { hapticTick(); onRangeSafetyFactorChange(value); }}
                disabled={disabled}
                className={`flex-1 py-2.5 text-xs rounded-lg transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                  isSelected
                    ? 'bg-[var(--color-accent)] text-[var(--color-background)] font-semibold'
                    : 'bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                {t(lbl as Parameters<typeof t>[0])}
              </button>
            );
          })}
        </div>
      </div>

      {/* Advanced: Range Safety Factor */}
      <div>
        <button
          onClick={() => setShowAdvanced(!showAdvanced)}
          disabled={disabled}
          className="text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-foreground)] transition-colors flex items-center gap-1 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <span className={`transition-transform ${showAdvanced ? 'rotate-90' : ''}`}>
            ▶
          </span>
          {t('range_safety_factor')}
        </button>

        {showAdvanced && (
          <div className="mt-3 space-y-3 animate-in slide-in-from-top-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-[var(--color-text-secondary)]">
                {t('trust_range', { percent: Math.round(rangeSafetyFactor * 100) })}
              </span>
              <span className="text-sm font-bold font-[family-name:var(--font-mono)]">
                {Math.round(rangeSafetyFactor * 100)}%
              </span>
            </div>

            <input
              type="range"
              min={50}
              max={100}
              step={5}
              value={Math.round(rangeSafetyFactor * 100)}
              aria-label={t('range_safety_factor')}
              aria-valuetext={`${Math.round(rangeSafetyFactor * 100)}%`}
              onChange={(e) => handleRSFChange(parseInt(e.target.value, 10) / 100)}
              disabled={disabled}
              aria-disabled={disabled}
              className="w-full disabled:opacity-60 disabled:cursor-not-allowed"
              style={sliderFillStyle(Math.round(rangeSafetyFactor * 100), 50, 100)}
            />

            <div className="flex gap-1.5">
              {RSF_QUICK_SELECT.map((val) => (
                <button
                  key={val}
                  onClick={() => handleRSFChange(val)}
                  disabled={disabled}
                  className={`flex-1 py-2 text-xs rounded-lg transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                    rangeSafetyFactor === val
                      ? 'bg-[var(--color-accent)] text-[var(--color-background)] font-semibold'
                      : 'bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]'
                  }`}
                >
                  {Math.round(val * 100)}%
                </button>
              ))}
            </div>

            {/* Warning message */}
            <div
              className={`p-3 rounded-lg text-xs leading-relaxed transition-all ${
                warning.color === 'green'
                  ? 'bg-[var(--color-safe)]/10 text-[var(--color-safe)]'
                  : warning.color === 'orange'
                    ? 'bg-[var(--color-warn)]/10 text-[var(--color-warn)]'
                    : 'bg-[var(--color-danger)]/10 text-[var(--color-danger)]'
              }`}
            >
              <div>{tBi(warning)}</div>
            </div>
          </div>
        )}
      </div>

      {/* Confirmation dialog for 95%+ RSF — owned by Base UI Dialog (#225) */}
      <Dialog
        open={showConfirmDialog}
        onOpenChange={(open) => {
          if (!open) cancelConfirmRSF();
        }}
        title={t('confirm_high_risk_title')}
        titleClassName="text-[var(--color-danger)]"
        surfaceClassName="border border-[var(--color-danger)]/30"
      >
        <p className="text-sm text-[var(--color-foreground)] mb-4 leading-relaxed">
          {t('confirm_high_risk_body', { percent: Math.round((pendingRSF ?? 0.95) * 100) })}
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={resetRSF}
            className="flex-1 px-4 py-2 text-sm bg-[var(--color-accent)] text-[var(--color-background)] rounded-lg font-semibold hover:opacity-90 transition-opacity"
          >
            {t('reset_to_80')}
          </button>
          <button
            type="button"
            onClick={confirmRSF}
            className="flex-1 px-4 py-2 text-sm border border-[var(--color-danger)] text-[var(--color-danger)] rounded-lg hover:bg-[var(--color-danger)]/10 transition-colors"
          >
            {t('understand_risk')}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
