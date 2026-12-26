/**
 * The name of a spot: from the API's map vendor for a signed-in user (it answers no one else), from
 * the phone's own geocoder otherwise; null when neither knows one.
 */
import { api } from '@bazar/mobile';
import { placeLabel } from '@bazar/storefront';
import { addressAt } from '@bazar/storefront/react';
import type { LatLngDto } from '@bazar/types';
import * as Location from 'expo-location';

export async function describe(point: LatLngDto, signedIn: boolean): Promise<string | null> {
  const found = signedIn ? await addressAt(api(), point) : null;
  if (found) return found;
  try {
    const [hit] = await Location.reverseGeocodeAsync({ latitude: point.lat, longitude: point.lng });
    return hit ? placeLabel(hit) : null;
  } catch {
    return null;
  }
}
