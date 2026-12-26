import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyCronSecret } from '@/lib/cron-auth';
import { aggregatePopularity } from '@/lib/station/aggregate-popularity';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Authenticated fallback only. Scheduled work runs directly from Actions.
 * Retention is independent, and this route never performs a legacy re-key.
 */
export async function POST(request: NextRequest) {
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const startedAt = Date.now();
  const result = await aggregatePopularity({ prisma });
  return NextResponse.json({ ...result, durationMs: Date.now() - startedAt });
}
