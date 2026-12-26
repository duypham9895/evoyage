import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const aggregatePopularityMock = vi.fn();
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/station/aggregate-popularity', () => ({
  aggregatePopularity: (...args: unknown[]) => aggregatePopularityMock(...args),
}));
import { POST } from './route';

const SECRET = 'test-cron-secret-0123456789abcdef';
const ORIGINAL_SECRET = process.env.CRON_SECRET;
const makeRequest = (authorization?: string) => new NextRequest(
  'http://localhost/api/cron/aggregate-popularity',
  { method: 'POST', headers: authorization ? { authorization } : {} },
);
const ok = { ok: true, cellsComputed: 5040, popularityRowsUpserted: 0, obsoleteCellsRemoved: 0, errors: [] };

beforeEach(() => {
  aggregatePopularityMock.mockReset();
  process.env.CRON_SECRET = SECRET;
});
afterEach(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL_SECRET;
  vi.restoreAllMocks();
});

describe('POST /api/cron/aggregate-popularity', () => {
  it.each([undefined, 'Bearer wrong-secret'])('rejects an absent or wrong secret (%s)', async authorization => {
    expect((await POST(makeRequest(authorization))).status).toBe(401);
    expect(aggregatePopularityMock).not.toHaveBeenCalled();
  });
  it('fails closed if the server has no secret', async () => {
    delete process.env.CRON_SECRET;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await POST(makeRequest(`Bearer ${SECRET}`))).status).toBe(401);
    expect(aggregatePopularityMock).not.toHaveBeenCalled();
  });
  it('returns healthy with zero material writes when cells were computed', async () => {
    aggregatePopularityMock.mockResolvedValue(ok);
    const result = await (await POST(makeRequest(`Bearer ${SECRET}`))).json();
    expect(result).toMatchObject(ok);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(aggregatePopularityMock).toHaveBeenCalledExactlyOnceWith({ prisma: {} });
  });
  it('returns unhealthy when input is stale or empty, not a false green', async () => {
    const failure = { ...ok, ok: false, cellsComputed: 0, errors: ['no fresh observations'] };
    aggregatePopularityMock.mockResolvedValue(failure);
    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(failure);
  });
  it('propagates an unexpected failure', async () => {
    aggregatePopularityMock.mockRejectedValue(new Error('database down'));
    await expect(POST(makeRequest(`Bearer ${SECRET}`))).rejects.toThrow('database down');
  });
});
