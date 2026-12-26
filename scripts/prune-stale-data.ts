/** Independent bounded retention runner. */
import { createPrismaClient } from '../src/lib/prisma';
import { pruneStaleCaches } from '../src/lib/maintenance/prune-stale-caches';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const prisma = createPrismaClient();

function redact(error: string): string {
  return error.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '<redacted-db-url>');
}

async function main() {
  const startedAt = Date.now();
  const result = await pruneStaleCaches({ prisma });
  console.log(JSON.stringify({
    ...result, errors: result.errors.map(redact),
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
  }));
  if (!result.ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(redact(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
