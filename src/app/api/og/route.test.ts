import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const { imageResponseMock } = vi.hoisted(() => ({
  imageResponseMock: vi.fn().mockImplementation(function (
    element: unknown,
    options: { width: number; height: number },
  ) {
    return new Response(JSON.stringify({ rendered: Boolean(element), options }), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    });
  }),
}));

vi.mock('next/og', () => ({
  ImageResponse: imageResponseMock,
}));

import { GET } from './route';

beforeEach(() => {
  imageResponseMock.mockClear();
});

describe('GET /api/og', () => {
  it('renders a 1200x630 PNG response with sanitized city names', async () => {
    const req = new NextRequest(
      'https://evoyage.duypham.me/api/og?from=123%20Le%20Loi%2C%20Ho%20Chi%20Minh&to=Vung%20Tau',
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
    expect(imageResponseMock).toHaveBeenCalledTimes(1);
    const tree = JSON.stringify(imageResponseMock.mock.calls[0][0]);
    expect(tree).toContain('Ho Chi Minh → Vung Tau');
    expect(tree).not.toContain('123 Le Loi');
  });

  it('falls back to generic headline when inputs are raw coordinates', async () => {
    const req = new NextRequest(
      'https://evoyage.duypham.me/api/og?from=10.7769,106.7009&to=10.346,107.0843',
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    const tree = JSON.stringify(imageResponseMock.mock.calls[0][0]);
    expect(tree).toContain('Plan your EV road trip');
    expect(tree).not.toContain('10.7769');
  });
});
