import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { resolveShortUrl, incrementAccessCount, type ResolveShortUrlResult } from '@/lib/short-url';
import { buildDefaultOgMetadata, buildTripOgMetadata } from '@/lib/trip/og-metadata';

interface ShortUrlPageProps {
  readonly params: Promise<{ code: string }>;
}

const SHORT_CODE_PATTERN = /^[A-Za-z0-9]{7}$/;

export async function generateMetadata({ params }: ShortUrlPageProps): Promise<Metadata> {
  const { code } = await params;
  if (!SHORT_CODE_PATTERN.test(code)) {
    return buildDefaultOgMetadata();
  }

  try {
    const result = await resolveShortUrl(code);
    if (result.status !== 'ok') {
      return buildDefaultOgMetadata();
    }
    return buildTripOgMetadata(result.params);
  } catch (err) {
    console.error(`[short-url] Metadata lookup failed for code "${code}":`, err);
    return buildDefaultOgMetadata();
  }
}

export default async function ShortUrlRedirect({ params }: ShortUrlPageProps) {
  const { code } = await params;

  // Validate code format: 7 chars, base62
  if (!SHORT_CODE_PATTERN.test(code)) {
    redirect('/plan?error=link-not-found');
  }

  let result: ResolveShortUrlResult | null = null;

  try {
    result = await resolveShortUrl(code);
  } catch (err) {
    console.error(`[short-url] Resolution failed for code "${code}":`, err);
    redirect('/plan?error=link-unavailable');
  }

  if (result.status === 'expired') {
    redirect('/plan?error=link-expired');
  }

  if (result.status === 'not-found') {
    redirect('/plan?error=link-not-found');
  }

  // Fire-and-forget: increment access counter without blocking redirect
  incrementAccessCount(code);

  // 307 Temporary Redirect to the plan page with full params
  redirect(`/plan?${result.params}`);
}
