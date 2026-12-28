import { describe, it, expect } from 'vitest';
import { buildTripOgMetadata, sanitizePlaceForOg } from './og-metadata';

describe('sanitizePlaceForOg', () => {
  it('keeps single city names intact', () => {
    expect(sanitizePlaceForOg('Ho Chi Minh')).toBe('Ho Chi Minh');
    expect(sanitizePlaceForOg('Đà Lạt')).toBe('Đà Lạt');
  });

  it('strips house numbers, streets, and wards from full geocoded addresses', () => {
    expect(
      sanitizePlaceForOg('123 Lê Lợi, Phường Bến Nghé, Quận 1, Thành phố Hồ Chí Minh, Việt Nam'),
    ).toBe('Thành phố Hồ Chí Minh');
    expect(sanitizePlaceForOg('45 Nguyen Hue, District 1, Ho Chi Minh City, Vietnam')).toBe(
      'Ho Chi Minh City',
    );
  });

  it('drops raw coordinates, coordinate fragments, street addresses, and empty values', () => {
    expect(sanitizePlaceForOg('10.7769, 106.7009')).toBe('');
    expect(sanitizePlaceForOg('10.7769, 106.7009, Vietnam')).toBe('');
    expect(sanitizePlaceForOg('123 Lê Lợi')).toBe('');
    expect(sanitizePlaceForOg('Hẻm 45 Nguyễn Trãi')).toBe('');
    expect(sanitizePlaceForOg('Đường Nguyễn Huệ')).toBe('');
    expect(sanitizePlaceForOg('Phố Hàng Bông')).toBe('');
    expect(sanitizePlaceForOg('Hẻm Bà Hom')).toBe('');
    expect(sanitizePlaceForOg('Số nhà 12 Nguyễn Trãi')).toBe('');
    expect(sanitizePlaceForOg('   ')).toBe('');
    expect(sanitizePlaceForOg(null)).toBe('');
  });
});

describe('buildTripOgMetadata', () => {
  it('builds trip-specific OG and Twitter tags with sanitized city labels', () => {
    const metadata = buildTripOgMetadata(
      'start=123%20Le%20Loi%2C%20Ward%201%2C%20Ho%20Chi%20Minh&end=Vung%20Tau',
    );
    expect(metadata.openGraph?.title).toBe('Ho Chi Minh → Vung Tau | eVoyage');
    expect(metadata.openGraph?.images).toEqual([
      {
        url: 'https://evoyage.duypham.me/api/og?from=Ho%20Chi%20Minh&to=Vung%20Tau',
        width: 1200,
        height: 630,
        alt: 'Ho Chi Minh → Vung Tau | eVoyage',
      },
    ]);
    expect(metadata.twitter?.images).toEqual([
      'https://evoyage.duypham.me/api/og?from=Ho%20Chi%20Minh&to=Vung%20Tau',
    ]);
  });

  it('mirrors start as end for loop trips', () => {
    const metadata = buildTripOgMetadata('start=Da%20Lat&loop=1');
    expect(metadata.openGraph?.title).toBe('Da Lat → Da Lat | eVoyage');
  });

  it('falls back to default site OG metadata when coordinates or missing fields leave no place name', () => {
    const metadata = buildTripOgMetadata('start=10.7769,106.7009&end=10.346,107.0843');
    expect(metadata.openGraph?.title).toBe('eVoyage — Plan your EV road trip');
    expect(metadata.openGraph?.images).toEqual([
      {
        url: 'https://evoyage.duypham.me/api/og',
        width: 1200,
        height: 630,
        alt: 'eVoyage — Plan your EV road trip',
      },
    ]);
  });
});
