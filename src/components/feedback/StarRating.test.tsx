// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, cleanup } from '@testing-library/react';
import StarRating from './StarRating';
import vi_dict from '@/locales/vi.json';
import en_dict from '@/locales/en.json';

let currentLocale: 'vi' | 'en' = 'en';
const dicts = { vi: vi_dict, en: en_dict } as const;

vi.mock('@/lib/locale', () => ({
  useLocale: () => ({
    locale: currentLocale,
    t: (key: string, params?: Record<string, string | number>) => {
      let raw = (dicts[currentLocale] as Record<string, string>)[key] ?? key;
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          raw = raw.replace(`{{${k}}}`, String(v));
        }
      }
      return raw;
    },
  }),
}));

describe('StarRating localization (#236)', () => {
  afterEach(cleanup);

  it('uses English accessible names for the group and stars when locale is EN', () => {
    currentLocale = 'en';
    render(<StarRating value={3} onChange={vi.fn()} />);

    expect(screen.getByRole('radiogroup', { name: 'Rating' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Rate 1 star' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'Rate 3 stars' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Rate 5 stars' })).toHaveAttribute('aria-checked', 'false');
  });

  it('uses Vietnamese accessible names when locale is VI', () => {
    currentLocale = 'vi';
    render(<StarRating value={2} onChange={vi.fn()} />);

    expect(screen.getByRole('radiogroup', { name: 'Đánh giá' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Đánh giá 1 sao' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Đánh giá 2 sao' })).toHaveAttribute('aria-checked', 'true');
  });
});
