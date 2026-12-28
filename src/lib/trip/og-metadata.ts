import type { Metadata } from 'next';

const DEFAULT_BASE_URL = 'https://evoyage.duypham.me';
const DEFAULT_TITLE = 'eVoyage — Plan your EV road trip';
const DEFAULT_DESCRIPTION =
  'Plan your EV road trip with accurate range calculations, smart charging stops, and the 80% real-world range rule.';
const MAX_OG_PLACE_LENGTH = 48;

const RAW_COORD_PATTERN = /^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/;
const NUMERIC_SEGMENT_PATTERN = /^-?\d+(?:\.\d+)?$/;
const CITY_PROVINCE_PATTERN = /^(?:thành phố|thủ đô|tp\.?|tỉnh)\s+/i;
const SINGLE_STREET_PATTERN = /^(?:\d+[a-z/-]*\s+|(?:số\s+nhà|số|hẻm|ngõ|ngách|đường|phố)\s+\S+)/i;

function truncateOgText(value: string): string {
  return value.length <= MAX_OG_PLACE_LENGTH
    ? value
    : `${value.slice(0, MAX_OG_PLACE_LENGTH - 1).trimEnd()}…`;
}

/**
 * Strip street-level details and raw coordinates before exposing place names
 * in public Open Graph tags or OG preview images.
 */
export function sanitizePlaceForOg(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || RAW_COORD_PATTERN.test(trimmed)) return '';

  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .filter((part) => !NUMERIC_SEGMENT_PATTERN.test(part))
    .filter((part) => {
      const lower = part.toLowerCase();
      return lower !== 'việt nam' && lower !== 'vietnam';
    });

  if (parts.length === 0) return '';
  if (parts.length === 1) {
    return SINGLE_STREET_PATTERN.test(parts[0]!) ? '' : truncateOgText(parts[0]!);
  }

  const cityMatch = parts.find((part) => CITY_PROVINCE_PATTERN.test(part));
  return truncateOgText(cityMatch ?? parts[parts.length - 1]!);
}

function readParam(
  input: URLSearchParams | Record<string, string | string[] | undefined>,
  key: string,
): string | null {
  if (input instanceof URLSearchParams) {
    return input.get(key);
  }
  const value = input[key];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export function buildDefaultOgMetadata(baseUrl = DEFAULT_BASE_URL): Metadata {
  const imageUrl = `${baseUrl}/api/og`;
  return {
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    openGraph: {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      type: 'website',
      images: [{ url: imageUrl, width: 1200, height: 630, alt: DEFAULT_TITLE }],
    },
    twitter: {
      card: 'summary_large_image',
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      images: [imageUrl],
    },
  };
}

export function buildTripOgMetadata(
  paramsInput: string | URLSearchParams | Record<string, string | string[] | undefined>,
  baseUrl = DEFAULT_BASE_URL,
): Metadata {
  const params = typeof paramsInput === 'string'
    ? new URLSearchParams(paramsInput)
    : paramsInput;

  const safeStart = sanitizePlaceForOg(readParam(params, 'start'));
  const isLoop = readParam(params, 'loop') === '1';
  const safeEnd = isLoop && safeStart
    ? safeStart
    : sanitizePlaceForOg(readParam(params, 'end'));

  if (!safeStart || !safeEnd) {
    return buildDefaultOgMetadata(baseUrl);
  }

  const title = `${safeStart} → ${safeEnd} | eVoyage`;
  const description = `EV road trip plan from ${safeStart} to ${safeEnd} with smart charging stops on eVoyage.`;
  const imageUrl = `${baseUrl}/api/og?from=${encodeURIComponent(safeStart)}&to=${encodeURIComponent(safeEnd)}`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: 'website',
      images: [{ url: imageUrl, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [imageUrl],
    },
  };
}
