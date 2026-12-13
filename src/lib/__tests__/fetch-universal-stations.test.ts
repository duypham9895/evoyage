import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const upsert = vi.fn();
const disconnect = vi.fn();
const writeFile = vi.fn();
const request = vi.fn<typeof fetch>();
const originalExitCode = process.exitCode;

vi.mock('../prisma', () => ({
  createPrismaClient: () => ({
    chargingStation: { upsert, count: async () => 1 },
    $disconnect: disconnect,
  }),
}));

vi.mock('fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('fs')>()),
  writeFileSync: writeFile,
}));

async function runSeed(key?: string) {
  vi.stubEnv('OPEN_CHARGE_MAP_API_KEY', key);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.resetModules();
  await import('../../../scripts/fetch-universal-stations');
  await vi.waitFor(() => expect(disconnect).toHaveBeenCalled());
  return error.mock.calls.map((args) => args.join(' ')).join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', request);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  process.exitCode = 0;
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Open Charge Map station seed', () => {
  it.each([undefined, '', '  '])('reports a missing key (%s) before any request or write', async (key) => {
    const error = await runSeed(key);

    expect(request).not.toHaveBeenCalled();
    expect(error).toContain('OPEN_CHARGE_MAP_API_KEY');
    expect(process.exitCode).toBe(1);
    expect(writeFile).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('authenticates the Vietnam request by header and seeds the returned stations', async () => {
    request.mockResolvedValueOnce(Response.json([
      {
        ID: 123,
        AddressInfo: { Title: 'Test', Latitude: 10.78, Longitude: 106.7 },
        OperatorInfo: { Title: 'EVPower' },
        Connections: [{ ConnectionType: { Title: 'CCS' }, PowerKW: 60 }],
      },
    ]));
    const error = await runSeed('  test-ocm-key\n');

    expect(error).toBe('');
    expect(process.exitCode).toBe(0);
    expect(request).toHaveBeenCalledTimes(1);
    const [input, options] = request.mock.calls[0];
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://api.openchargemap.io/v3/poi/');
    expect(url.searchParams.get('countrycode')).toBe('VN');
    expect(url.searchParams.get('compact')).not.toBe('true');
    expect(url.href).not.toContain('test-ocm-key');
    const headers = new Headers(options?.headers);
    expect(headers.get('X-API-Key')).toBe('test-ocm-key');
    expect(headers.get('User-Agent')).toMatch(/evoyage/i);
    expect(options?.redirect).toBe('error');
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { ocmId: '123' },
      create: expect.objectContaining({ provider: 'EVPower', connectorTypes: '["CCS2"]' }),
    }));
  });

  it.each([401, 403])('surfaces HTTP %i without logging credentials or saving data', async (status) => {
    request.mockResolvedValueOnce(new Response('test-ocm-key', { status, statusText: 'test-ocm-key' }));
    const error = await runSeed('test-ocm-key');

    expect(error).toContain(String(status));
    expect(error).toContain('OPEN_CHARGE_MAP_API_KEY');
    expect(error).not.toContain('test-ocm-key');
    expect(process.exitCode).toBe(1);
    expect(writeFile).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('keeps a failed request from exposing the key in a transport error', async () => {
    request.mockRejectedValueOnce(new TypeError('Invalid header value test-ocm-key'));
    const error = await runSeed('test-ocm-key');

    expect(error).toContain('Open Charge Map');
    expect(error).not.toContain('test-ocm-key');
    expect(process.exitCode).toBe(1);
    expect(writeFile).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each([
    [503, 'Unavailable', 'HTTP 503'],
    [200, '<html>', 'invalid JSON'],
    [200, '{}', 'invalid station list'],
  ] as const)('rejects unusable responses (%i, %s) before writing', async (status, body, reason) => {
    request.mockResolvedValueOnce(new Response(body, { status }));
    const error = await runSeed('test-ocm-key');

    expect(error).toContain(reason);
    expect(process.exitCode).toBe(1);
    expect(writeFile).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });
});
