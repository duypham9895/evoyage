import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

// D1: Prisma 6's engine connected over TLS but did not verify the server
// certificate. The pg driver behind the Prisma 7 adapter defaults to no TLS
// at all, which Supabase refuses when "Enforce SSL" is on. Restore the old
// behaviour — except for local dev/test connections, which never speak TLS.
// Local returns `false`, not `undefined`: `undefined` would let pg fall back
// to the PGSSLMODE env var (#139).
export function resolveSslConfig(connectionString: string): { rejectUnauthorized: false } | false {
  try {
    const { hostname } = new URL(connectionString);
    if (hostname === 'localhost' || hostname === '127.0.0.1') return false;
  } catch {
    // Unparsable connection string: fall through to the secure default below.
  }
  return { rejectUnauthorized: false };
}

// #139: pg merges parse(connectionString) AFTER the explicit config, so an
// `sslmode`/`sslcert`/`sslkey`/`sslrootcert`/`ssl` query param would replace
// the ssl config above (sslmode=require becomes verify-full and fails against
// Supabase's CA). A regenerated Supabase URL may append sslmode, so drop every
// ssl* param and let resolveSslConfig be the only source of TLS settings.
export function stripSslParams(connectionString: string): string {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return connectionString;
  }
  const sslKeys = [...url.searchParams.keys()].filter((key) => key.toLowerCase().startsWith('ssl'));
  if (sslKeys.length === 0) return connectionString;
  for (const key of sslKeys) url.searchParams.delete(key);
  return url.toString();
}

// Prisma 7 requires a driver adapter. DATABASE_URL is the Supabase pooler
// (6543); pg uses unnamed prepared statements, so transaction mode is safe.
//
// D8: DATABASE_URL carries `connection_limit=1` for the pooler, but `pg`'s
// PoolConfig does not recognize that query param — it's silently dropped,
// and pg-pool defaults `max` to 10. Cap it explicitly so a cold start can't
// open more than the one connection Supabase's plan allows.
// #142: When DATABASE_URL is unset (e.g. Preview deploys without DB scoping),
// return a lazy proxy instead of letting pg dial 127.0.0.1:5432. Must not throw
// at module import or `next build` breaks.
const MISSING_DB_URL_ERROR = 'DATABASE_URL is not set';
const NON_QUERY_PROPS = new Set<string | symbol>(['then', 'toJSON', '$$typeof', '__esModule']);

function createMissingEnvPrismaProxy(): PrismaClient {
  const reject = () => Promise.reject(new Error(MISSING_DB_URL_ERROR));
  const delegate = new Proxy({}, {
    get(target, prop) {
      if (typeof prop === 'symbol' || NON_QUERY_PROPS.has(prop)) return undefined;
      if (prop in Object.prototype) return Reflect.get(target, prop);
      return reject;
    },
  });

  return new Proxy({}, {
    get(target, prop) {
      if (typeof prop === 'symbol' || NON_QUERY_PROPS.has(prop)) return undefined;
      if (prop in Object.prototype) return Reflect.get(target, prop);
      if (prop === '$disconnect') return async () => {};
      if (prop === '$transaction') {
        return (arg?: unknown) => {
          // Drain already-rejected batch array items to avoid unhandled rejections (#142).
          if (Array.isArray(arg)) {
            for (const item of arg) {
              Promise.resolve(item).catch(() => {});
            }
          }
          return reject();
        };
      }
      if (typeof prop === 'string' && prop.startsWith('$')) {
        return reject;
      }
      return delegate;
    },
  }) as unknown as PrismaClient;
}

export function createPrismaClient(connectionString = process.env.DATABASE_URL ?? ''): PrismaClient {
  if (!connectionString.trim()) {
    return createMissingEnvPrismaProxy();
  }
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: stripSslParams(connectionString),
      ssl: resolveSslConfig(connectionString),
      max: 1,
    }),
  });
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
