/** Direct scheduled runner; do not invoke locally against production for testing. */
import { createPrismaClient } from '../src/lib/prisma';
import { aggregatePopularity } from '../src/lib/station/aggregate-popularity';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const prisma = createPrismaClient();

function redact(error: string): string {
  return error.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '<redacted-db-url>');
}

async function main() {
  const start = Date.now();
  const reconcileLegacy = process.argv.includes('--reconcile-legacy');
  const result = await aggregatePopularity({ prisma, reconcileLegacy });
  console.log(JSON.stringify({
    ...result, errors: result.errors.map(redact),
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - start,
  }));
  if (!result.ok || result.cellsComputed <= 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(redact(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
