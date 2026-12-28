// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import LandingPageContent from './LandingPageContent';
import { AA_NORMAL_TEXT, contrastRatio, textColorToken, tokenHex } from '@/lib/__tests__/wcag-contrast';

vi.mock('./VietnamMap', () => ({
  default: () => <div data-testid="vietnam-map" />,
}));

class MockIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '';
  readonly thresholds = [];

  disconnect() {}
  observe() {}
  takeRecords(): IntersectionObserverEntry[] { return []; }
  unobserve() {}
}

describe('LandingPageContent', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the Route E wordmark in the footer instead of the old italic text logo', () => {
    const { container } = render(<LandingPageContent />);
    const footer = container.querySelector('footer');

    expect(footer?.querySelector('svg[viewBox="0 0 112 84"]')).toBeInTheDocument();
    expect(footer?.querySelector('.italic')).not.toBeInTheDocument();
  });

  it('links to the privacy page from the footer', () => {
    const { container } = render(<LandingPageContent />);
    const footer = container.querySelector('footer');
    const privacyLink = Array.from(footer?.querySelectorAll('a') ?? []).find(
      (a) => a.getAttribute('href') === '/privacy',
    );
    expect(privacyLink).toBeDefined();
    expect(privacyLink?.textContent).toBe('Quyền riêng tư');
  });

  it('never skips a heading level, so screen-reader heading navigation stays in order', () => {
    const { container } = render(<LandingPageContent />);
    const levels = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6'))
      .map((h) => Number(h.tagName[1]));

    expect(levels.length).toBeGreaterThan(0);
    levels.forEach((level, i) => {
      const previous = i === 0 ? 1 : levels[i - 1];
      expect(level - previous, `heading ${i} jumps from h${previous} to h${level}`).toBeLessThanOrEqual(1);
    });
  });

  // Landing navy is the darkest-contrast landing background for light text (see the bug doc's table).
  it('renders every token-coloured text at least 4.5:1 on the landing navy background (WCAG 1.4.3)', () => {
    const { container } = render(<LandingPageContent />);
    const tokenPattern = /(?:^|\s)text-\[var\(--color-/;
    // Dark-on-accent buttons (the background token) sit on the accent fill, not on navy.
    // Glyph-only elements (the FAQ "+") are state graphics under WCAG 1.4.11 (3:1), not text.
    const coloured = Array.from(container.querySelectorAll<HTMLElement>('[class]'))
      .filter((el) => tokenPattern.test(el.className) && textColorToken(el.className) !== 'background')
      .filter((el) => /\p{L}|\p{N}/u.test(el.textContent ?? ''));

    expect(coloured.length).toBeGreaterThan(0);
    const failing = coloured
      .map((el) => ({ token: textColorToken(el.className), text: el.textContent?.trim().slice(0, 40) }))
      .filter(({ token }) => contrastRatio(tokenHex(token), tokenHex('landing-navy')) < AA_NORMAL_TEXT);
    expect(failing).toEqual([]);
  });

  it('makes the horizontal vehicle scroller keyboard-focusable on narrow viewports (#274)', () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    try {
      render(<LandingPageContent />);
      const region = screen.getByRole('region', { name: /Xe điện được hỗ trợ/i });
      expect(region).toHaveAttribute('tabindex', '0');

      const scrollBy = vi.fn();
      region.scrollBy = scrollBy;
      fireEvent.keyDown(region, { key: 'ArrowRight' });
      expect(scrollBy).toHaveBeenCalledWith({ left: 200, behavior: 'smooth' });
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: prevWidth, configurable: true });
    }
  });
});
