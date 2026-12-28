import { ImageResponse } from 'next/og';
import type { NextRequest } from 'next/server';
import { sanitizePlaceForOg } from '@/lib/trip/og-metadata';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const from = sanitizePlaceForOg(searchParams.get('from'));
  const to = sanitizePlaceForOg(searchParams.get('to'));
  const hasTrip = Boolean(from && to);

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '64px',
          background: 'linear-gradient(135deg, #0d1117 0%, #161b22 100%)',
          color: '#e6edf3',
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '16px',
            fontSize: '28px',
            fontWeight: 700,
            color: '#00D4AA',
          }}
        >
          eVoyage
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div style={{ fontSize: hasTrip ? '58px' : '54px', fontWeight: 700, lineHeight: 1.15 }}>
            {hasTrip ? `${from} → ${to}` : 'Plan your EV road trip'}
          </div>
          <div style={{ fontSize: '28px', color: '#8b949e', maxWidth: '920px' }}>
            {hasTrip
              ? 'EV route with smart charging stops and realistic range estimates.'
              : 'Accurate range calculations, smart charging stops, and the 80% real-world range rule.'}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            borderTop: '1px solid #30363d',
            paddingTop: '24px',
            fontSize: '22px',
            color: '#8b949e',
          }}
        >
          <span>evoyage.duypham.me</span>
          <span>EV Road Trip Planner</span>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
