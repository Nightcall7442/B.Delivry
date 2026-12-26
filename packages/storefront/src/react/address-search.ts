/**
 * Addresses from the map vendor the API is set to: the name of a spot, and the places that match
 * what is being typed. The API answers signed-in users only — every lookup is paid for.
 */
import type { ApiClient } from '@bazar/api-client';
import type { LatLngDto } from '@bazar/types';
import { useCallback, useEffect, useRef, useState } from 'react';

import { addressLabel } from '../address.js';

/** What the address field holds. */
export const ADDRESS_MAX = 120;
/** The text of a spot describes it while the pin is still about there; beyond, another place. */
export const KEEP_TEXT_METERS = 300;
const MIN_CHARS = 3;
const TYPING_PAUSE_MS = 400;
const SHOWN = 5;

/** «Точка на карте · 41.3, 69.2» names nothing: it gives way to a real address. */
export const isPinText = (text: string) => addressLabel(text) !== text;

export interface AddressHit {
  text: string;
  point: LatLngDto;
}

/** The address at a point; null when the vendor knows none or could not be asked. */
export async function addressAt(api: ApiClient, point: LatLngDto): Promise<string | null> {
  try {
    const hit = await api.geo.reverseGeocode(point.lat, point.lng);
    return hit?.formattedAddress.trim().slice(0, ADDRESS_MAX) || null;
  } catch {
    return null;
  }
}

/** Search answers as rows to pick from: two places under one address are one row. */
export function toAddressHits(
  found: ReadonlyArray<{ formattedAddress: string; point: LatLngDto }>,
): AddressHit[] {
  const rows = new Map<string, AddressHit>();
  for (const { formattedAddress, point } of found) {
    const text = formattedAddress.trim().slice(0, ADDRESS_MAX);
    if (text && !rows.has(text)) rows.set(text, { text, point });
  }
  return [...rows.values()].slice(0, SHOWN);
}

/**
 * Places for the typed text, nearest to the pin first, after a pause in typing. `typing` is null
 * while the text is not being typed (a saved or picked address): then nothing is asked or offered.
 */
export function useAddressSearch(
  api: () => ApiClient,
  typing: string | null,
  near: LatLngDto,
): AddressHit[] {
  const [hits, setHits] = useState<AddressHit[]>([]);
  const around = useRef(near);
  around.current = near;
  const query = typing?.trim() ?? '';

  useEffect(() => {
    if (query.length < MIN_CHARS) {
      setHits([]);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api()
        .geo.geocode({ query, ...around.current })
        .then((found) => current && setHits(toAddressHits(found)))
        .catch(() => current && setHits([]));
    }, TYPING_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [api, query]);

  return hits;
}

/** Only the last call may write: a slow answer about the previous spot must not overwrite the new. */
export function useLatest() {
  const turn = useRef(0);
  return useCallback(() => {
    const mine = ++turn.current;
    return () => mine === turn.current;
  }, []);
}
