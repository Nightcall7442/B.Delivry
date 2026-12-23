import { describe, expect, it } from 'vitest';

import { withinReach } from './shops.js';

const CHORSU = { lat: 41.3266, lng: 69.2347 };
const URGENCH_STALL = { lat: 41.5513, lng: 60.6317 };

describe('stores within reach of an address', () => {
  it('keeps the stalls of the address’s own city', () => {
    expect(withinReach(CHORSU, { lat: 41.357, lng: 69.291 })).toBe(true);
    expect(withinReach(URGENCH_STALL, { lat: 41.52, lng: 60.7 })).toBe(true);
  });

  it('leaves out the stalls of another city, both ways', () => {
    expect(withinReach(CHORSU, URGENCH_STALL)).toBe(false);
    expect(withinReach(URGENCH_STALL, CHORSU)).toBe(false);
  });
});
