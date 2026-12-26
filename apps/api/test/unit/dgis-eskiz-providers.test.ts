/**
 * 2GIS and Eskiz as they really answer: a refusal must be logged and reported, never mistaken for
 * "no such address" or a delivered login code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapsConfig } from '../../src/config/maps.config.js';
import type { Logger } from '../../src/infrastructure/logger/index.js';
import { DgisMapProvider } from '../../src/integrations/maps/providers/dgis.provider.js';
import { EskizSmsProvider } from '../../src/integrations/sms/providers/eskiz.provider.js';

const fetchMock = vi.fn<typeof fetch>();
const warn = vi.fn();
const error = vi.fn();
const logger = { warn, error } as unknown as Logger;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const urlOf = (call: number) => new URL(String(fetchMock.mock.calls[call]?.[0]));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('2GIS', () => {
  const maps = new DgisMapProvider({ timeoutMs: 1000 } as MapsConfig, logger, 'key');
  const point = { lat: 41.31, lng: 69.28 };

  it('reports a wrong key, which 2GIS answers with HTTP 200', async () => {
    fetchMock.mockResolvedValue(json({ meta: { code: 403, error: { message: 'incorrect key' } } }));
    expect(await maps.geocode('Chorsu')).toEqual([]);
    expect(warn).toHaveBeenCalledWith({ code: 403, reason: 'incorrect key' }, expect.any(String));
  });

  it('stays quiet when nothing was found', async () => {
    fetchMock.mockResolvedValue(json({ meta: { code: 404 } }));
    expect(await maps.geocode('zzz')).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  const items = (...list: object[]) => json({ meta: { code: 200 }, result: { items: list } });
  const at = { point: { lat: 1, lon: 2 } };
  const street = { ...at, id: 's', type: 'street', name: 'Навои', full_name: 'Ташкент, Навои' };

  it('names the house at a point, past the street and the nameless buildings', async () => {
    fetchMock.mockResolvedValue(
      items(
        street,
        { ...at, id: 'o', type: 'building', name: 'Объект', full_name: 'Ташкент, Объект' },
        {
          ...at,
          id: 'h',
          type: 'building',
          name: 'Lake park, гостиница',
          address_name: 'Навои, 5',
          full_address_name: 'Ташкент, Навои, 5',
        },
      ),
    );
    const found = await maps.reverseGeocode(point);
    expect(urlOf(0).pathname).toBe('/3.0/items/geocode');
    expect(urlOf(0).searchParams.get('type')).toBe('building,street');
    expect(found).toMatchObject({
      formattedAddress: 'Ташкент, Навои, 5',
      point: { lat: 1, lng: 2 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('names the street where there is no house', async () => {
    fetchMock.mockResolvedValue(items(street));
    expect((await maps.reverseGeocode(point))?.formattedAddress).toBe('Ташкент, Навои');
  });

  it('asks OpenStreetMap where 2GIS has no addresses, and takes nothing less than a street', async () => {
    const osm = (address: object) =>
      json({ lat: '41.55', lon: '60.63', display_name: 'Кафе, 27, …, Узбекистан', address });
    fetchMock
      .mockResolvedValueOnce(json({ meta: { code: 404 } }))
      .mockResolvedValueOnce(
        osm({ city: 'Ургенч', road: 'улица Ал-Хорезмий', house_number: '27' }),
      );
    expect((await maps.reverseGeocode(point))?.formattedAddress).toBe(
      'Ургенч, улица Ал-Хорезмий, 27',
    );
    expect(urlOf(1).hostname).toBe('nominatim.openstreetmap.org');

    fetchMock
      .mockResolvedValueOnce(json({ meta: { code: 404 } }))
      .mockResolvedValueOnce(osm({ county: 'Ургенчский район' }));
    expect(await maps.reverseGeocode(point)).toBeNull();

    fetchMock
      .mockResolvedValueOnce(json({ meta: { code: 404 } }))
      .mockResolvedValueOnce(json({ error: 'Unable to geocode' }));
    expect(await maps.reverseGeocode(point)).toBeNull();
  });

  it('prices by the estimate when routing refuses, and says so in the log', async () => {
    fetchMock.mockResolvedValue(json({ type: 'forbidden', message: 'invalid_key' }, 403));
    expect((await maps.distance(point, { lat: 41.3, lng: 69.24 })).source).toBe('haversine');
    expect(warn).toHaveBeenCalled();
  });
});

describe('Eskiz', () => {
  const sms = () => new EskizSmsProvider({ email: 'e', password: 'p', from: '4546' }, logger);
  const login = () => json({ data: { token: 't' } });

  it('sends the number without the plus and keeps the message id', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(json({ id: 7, status: 'waiting' }));
    expect(await sms().send('+998901234567', 'hi')).toEqual({ accepted: true, externalId: '7' });
    const body = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect(body.get('mobile_phone')).toBe('998901234567');
  });

  it('says why a message was refused', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(json({ status: 'error', message: 'not approved' }, 400));
    const result = await sms().send('+998901234567', 'hi');
    expect(result).toMatchObject({ accepted: false, failureReason: 'HTTP 400: "not approved"' });
    expect(error).toHaveBeenCalled();
  });

  it('signs in again once when the token has expired', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(json({ id: 'a', status: 'waiting' }));
    expect((await sms().send('+998901234567', 'hi')).accepted).toBe(true);
  });

  it('logs a refused login', async () => {
    fetchMock.mockResolvedValue(json({}, 401));
    expect((await sms().send('+998901234567', 'hi')).accepted).toBe(false);
    expect(error).toHaveBeenCalledWith({ status: 401 }, 'eskiz refused the login');
  });

  it('reads the message status, not the status of the lookup', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(json({ status: 'success', data: { status: 'REJECTED' } }));
    expect(await sms().deliveryStatus('a')).toBe('failed');
  });
});
