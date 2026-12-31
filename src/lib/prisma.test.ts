import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { inspect } from 'node:util';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { PrismaPg } from '@prisma/adapter-pg';
import { createPrismaClient, resolveSslConfig } from './prisma';

vi.mock('@prisma/adapter-pg', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisma/adapter-pg')>();
  return {
    ...actual,
    PrismaPg: vi.fn(function (...args: ConstructorParameters<typeof actual.PrismaPg>) {
      return new actual.PrismaPg(...args);
    }),
  };
});

describe('createPrismaClient', () => {
  afterEach(() => vi.restoreAllMocks());

  it('constructs a client with a driver adapter for a local connection string (Prisma 7 throws without one)', async () => {
    const client = createPrismaClient('postgresql://u:p@127.0.0.1:1/none');
    expect(client).toBeDefined();
    await client.$disconnect();
  });

  it('constructs a client with a driver adapter for a remote connection string', async () => {
    const client = createPrismaClient('postgresql://u:p@db.example.com:5432/none');
    expect(client).toBeDefined();
    await client.$disconnect();
  });

  it('returns a lazy guard when DATABASE_URL is empty without throwing at construction or calling PrismaPg (#142)', async () => {
    vi.mocked(PrismaPg).mockClear();
    const client = createPrismaClient('');
    expect(PrismaPg).not.toHaveBeenCalled();
    await expect(client.$disconnect()).resolves.toBeUndefined();
    await expect(client.eVVehicle.findMany()).rejects.toThrow('DATABASE_URL is not set');
    await expect(client.$queryRaw`SELECT 1`).rejects.toThrow('DATABASE_URL is not set');
    await expect(client.$transaction([client.eVVehicle.findMany()])).rejects.toThrow('DATABASE_URL is not set');
    await expect(createPrismaClient('   ').$connect()).rejects.toThrow('DATABASE_URL is not set');
  });
});

describe('missing DATABASE_URL lazy proxy (#142)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  async function importWithEnv(value: string | undefined) {
    const globalForPrisma = globalThis as { prisma?: unknown };
    const prevGlobal = globalForPrisma.prisma;
    const prevEnv = process.env.DATABASE_URL;
    try {
      delete globalForPrisma.prisma;
      if (value === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = value;
      vi.resetModules();
      const adapterMod = await import('@prisma/adapter-pg');
      const pgSpy = vi.spyOn(adapterMod, 'PrismaPg');
      const mod = await import('./prisma');
      return { mod, pgCalled: pgSpy.mock.calls.length };
    } finally {
      if (prevEnv === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevEnv;
      if (prevGlobal === undefined) delete globalForPrisma.prisma;
      else globalForPrisma.prisma = prevGlobal;
    }
  }

  it.each([
    ['unset', undefined],
    ['empty string', ''],
    ['whitespace only', '   \t\n  '],
  ])('imports cleanly without throwing or acting as a Thenable when DATABASE_URL is %s', async (_label, envValue) => {
    const { mod, pgCalled } = await importWithEnv(envValue);
    expect(pgCalled).toBe(0);
    const asRecord = mod.prisma as unknown as Record<string | symbol, unknown>;
    expect(asRecord.then).toBeUndefined();
    const resolved = await Promise.resolve(mod.prisma);
    expect(resolved).toBe(mod.prisma);
    await expect(mod.prisma.$disconnect()).resolves.toBeUndefined();
  });

  it('guards Symbol and Node/Next inspection properties on client and model delegates', () => {
    const client = createPrismaClient('');
    const root = client as unknown as Record<string | symbol, unknown>;
    const delegate = client.chargingStation as unknown as Record<string | symbol, unknown>;
    const inspectSymbol = Symbol.for('nodejs.util.inspect.custom');

    for (const target of [root, delegate]) {
      expect(target.then).toBeUndefined();
      expect(target.toJSON).toBeUndefined();
      expect(target.$$typeof).toBeUndefined();
      expect(target.__esModule).toBeUndefined();
      expect(target[Symbol.toStringTag]).toBeUndefined();
      expect(target[Symbol.iterator]).toBeUndefined();
      expect(target[Symbol.toPrimitive]).toBeUndefined();
      expect(target[inspectSymbol]).toBeUndefined();
    }

    expect(() => inspect(client)).not.toThrow();
    expect(() => String(client)).not.toThrow();
    expect(() => JSON.stringify(client)).not.toThrow();
    expect(() => JSON.stringify(client.chargingStation)).not.toThrow();
  });

  it('rejects first DB operations with DATABASE_URL is not set and makes zero TCP socket attempts', async () => {
    vi.mocked(PrismaPg).mockClear();
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    try {
      const client = createPrismaClient('');
      const interactiveCb = vi.fn(async () => 'should-not-run');
      const queryRawTyped = (client as unknown as { $queryRawTyped: () => Promise<unknown> }).$queryRawTyped;

      await expect(client.chargingStation.findMany()).rejects.toThrow('DATABASE_URL is not set');
      await expect(client.eVVehicle.findMany()).rejects.toThrow('DATABASE_URL is not set');
      await expect(client.$connect()).rejects.toThrow('DATABASE_URL is not set');
      await expect(client.$queryRaw`SELECT 1`).rejects.toThrow('DATABASE_URL is not set');
      await expect(client.$queryRawUnsafe('SELECT 1')).rejects.toThrow('DATABASE_URL is not set');
      await expect(client.$executeRaw`SELECT 1`).rejects.toThrow('DATABASE_URL is not set');
      await expect(client.$executeRawUnsafe('SELECT 1')).rejects.toThrow('DATABASE_URL is not set');
      await expect(queryRawTyped()).rejects.toThrow('DATABASE_URL is not set');
      await expect(
        client.$transaction([client.chargingStation.findMany(), client.eVVehicle.count()]),
      ).rejects.toThrow('DATABASE_URL is not set');
      await expect(client.$transaction(interactiveCb)).rejects.toThrow('DATABASE_URL is not set');

      expect(interactiveCb).not.toHaveBeenCalled();
      expect(PrismaPg).not.toHaveBeenCalled();
      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
    }
  });
});

// D1: Prisma 6's engine connected with TLS but did not verify the
// certificate. The pg driver used by the Prisma 7 adapter defaults to no
// TLS at all, which is a silent downgrade for Supabase. Force the old
// behaviour back on — except for local dev/test connections, which never
// speak TLS.
describe('resolveSslConfig (D1: match Prisma 6 TLS behaviour, except local dev/test)', () => {
  // #139 (LOW): `undefined` let pg fall back to PGSSLMODE; `false` makes
  // "local connections never use TLS" explicit and immune to the environment.
  it('disables TLS explicitly for localhost', () => {
    expect(resolveSslConfig('postgresql://u:p@localhost:5432/db')).toBe(false);
  });

  it('disables TLS explicitly for 127.0.0.1', () => {
    expect(resolveSslConfig('postgresql://u:p@127.0.0.1:5432/db')).toBe(false);
  });

  it('enables TLS without certificate verification for a remote host, matching Prisma 6', () => {
    expect(resolveSslConfig('postgresql://u:p@db.supabase.co:6543/db')).toEqual({
      rejectUnauthorized: false,
    });
  });

  it('enables TLS without certificate verification when the connection string cannot be parsed', () => {
    expect(resolveSslConfig('not-a-url')).toEqual({ rejectUnauthorized: false });
  });
});

// D8 (security review, HIGH): DATABASE_URL carries `connection_limit=1` for
// Supabase's pooler, but `pg`'s PoolConfig does not recognize that query
// param (pg-pool silently drops it and defaults `max` to 10). Without an
// explicit cap, every cold start could open up to 10 real connections.
describe('createPrismaClient pool size (D8: match Supabase connection_limit=1)', () => {
  afterEach(() => vi.clearAllMocks());

  it('caps the adapter pool at 1 connection', () => {
    createPrismaClient('postgresql://u:p@db.example.com:5432/none');
    expect(PrismaPg).toHaveBeenCalledWith(expect.objectContaining({ max: 1 }));
  });
});

// #139: pg's ConnectionParameters merges parse(connectionString) AFTER the
// explicit config, so an `sslmode`/`sslcert`/... query param in DATABASE_URL
// would replace `{ rejectUnauthorized: false }` and break TLS to Supabase.
// Assert the config pg actually ends up with, not just what we pass in.
describe('createPrismaClient merged pg ssl config (#139: URL ssl params must not override)', () => {
  const require = createRequire(import.meta.url);
  const ConnectionParameters = require('pg/lib/connection-parameters') as new (config: unknown) => {
    ssl: unknown;
    host: string;
    database: string;
  };

  const mergedConfigFor = (url: string) => {
    vi.mocked(PrismaPg).mockClear();
    createPrismaClient(url);
    return new ConnectionParameters(vi.mocked(PrismaPg).mock.calls[0][0]);
  };

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it('keeps TLS without certificate verification when the URL has sslmode=require', () => {
    const params = mergedConfigFor('postgresql://u:p@db.supabase.co:6543/postgres?sslmode=require');
    expect(params.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('ignores other ssl query params (sslrootcert, sslcert, sslkey, ssl) instead of reading files or overriding', () => {
    const params = mergedConfigFor(
      'postgresql://u:p@db.supabase.co:6543/postgres?ssl=true&sslmode=verify-full&sslrootcert=/nope/ca.pem&sslcert=/nope/c.pem&sslkey=/nope/k.pem',
    );
    expect(params.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('keeps non-ssl query params and the rest of the URL intact', () => {
    vi.mocked(PrismaPg).mockClear();
    createPrismaClient('postgresql://u:p@db.supabase.co:6543/postgres?sslmode=require&pgbouncer=true&connection_limit=1');
    const passed = vi.mocked(PrismaPg).mock.calls[0][0] as { connectionString: string };
    const url = new URL(passed.connectionString);
    expect(url.searchParams.get('pgbouncer')).toBe('true');
    expect(url.searchParams.get('connection_limit')).toBe('1');
    expect(url.searchParams.has('sslmode')).toBe(false);
    expect(url.host).toBe('db.supabase.co:6543');
    expect(url.pathname).toBe('/postgres');
  });

  it('does not use TLS for localhost even when PGSSLMODE is set', () => {
    vi.stubEnv('PGSSLMODE', 'require');
    const params = mergedConfigFor('postgresql://u:p@localhost:5432/db?sslmode=require');
    expect(params.ssl).toBe(false);
  });
});

describe('PrismaClient instantiation guard', () => {
  it('no file outside src/lib/prisma.ts calls `new PrismaClient(` (scripts/ is not type-checked)', () => {
    const root = path.resolve(__dirname, '../..');
    const offenders: string[] = [];
    for (const dir of ['src', 'scripts']) {
      const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
            if (p.endsWith(path.join('src', 'lib', 'prisma.ts'))) continue;
            if (/new PrismaClient\(/.test(readFileSync(p, 'utf8'))) offenders.push(path.relative(root, p));
          }
        }
      };
      walk(path.join(root, dir));
    }
    expect(offenders).toEqual([]);
  });
});
