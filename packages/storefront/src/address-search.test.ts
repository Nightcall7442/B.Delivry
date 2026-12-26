import type { ApiClient } from '@bazar/api-client';
import { describe, expect, it, vi } from 'vitest';

import { ADDRESS_MAX, addressAt, toAddressHits } from './react/address-search.js';

const point = { lat: 41.55, lng: 60.63 };
const client = (reverseGeocode: () => Promise<unknown>) =>
  ({ geo: { reverseGeocode: vi.fn(reverseGeocode) } }) as unknown as ApiClient;

describe('addressAt', () => {
  it('names the spot, within what the field holds', async () => {
    const long = 'а'.repeat(300);
    expect(
      await addressAt(
        client(async () => ({ formattedAddress: ' Ургенч, Аль-Хорезми, 12 ' })),
        point,
      ),
    ).toBe('Ургенч, Аль-Хорезми, 12');
    expect(
      await addressAt(
        client(async () => ({ formattedAddress: long })),
        point,
      ),
    ).toHaveLength(ADDRESS_MAX);
  });

  it('is null when there is no address or no answer, so the caller shows the pin', async () => {
    expect(
      await addressAt(
        client(async () => null),
        point,
      ),
    ).toBeNull();
    expect(
      await addressAt(
        client(async () => Promise.reject(new Error('offline'))),
        point,
      ),
    ).toBeNull();
  });
});

describe('toAddressHits', () => {
  it('shows one row per address, five at most, none empty', () => {
    const found = ['A', 'A', ' ', 'B', 'C', 'D', 'E', 'F'].map((formattedAddress) => ({
      formattedAddress,
      point,
    }));
    expect(toAddressHits(found).map((hit) => hit.text)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
});
