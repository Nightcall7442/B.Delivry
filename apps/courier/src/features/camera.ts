/**
 * The camera, and only the camera: a scale or a good as it lies on the counter right now. A photo
 * from the gallery could be any day's, and the customer is told the shot is live.
 */
import { api } from '@bazar/mobile';
import * as ImagePicker from 'expo-image-picker';

/** A shot the camera took: where it is on the phone, and its type when the camera said. */
export interface Shot {
  uri: string;
  mimeType: string | undefined;
}

/**
 * What came of opening the camera. `denied`: the courier refused the camera, and the system will
 * not ask again (only the phone's settings can allow it now); `failed`: it did not open.
 */
export type Capture =
  { kind: 'shot'; shot: Shot } | { kind: 'cancelled' } | { kind: 'denied' } | { kind: 'failed' };

export async function captureFromCamera(): Promise<Capture> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { kind: 'denied' };
    const picked = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
    const asset = picked.canceled ? undefined : picked.assets?.[0];
    return asset
      ? { kind: 'shot', shot: { uri: asset.uri, mimeType: asset.mimeType } }
      : { kind: 'cancelled' };
  } catch {
    return { kind: 'failed' };
  }
}

/** Uploads a shot as a weighing photo; resolves with its URL for the request that cites it. */
export async function uploadShot(shot: Shot): Promise<string> {
  const blob = await fetch(shot.uri).then((response) => response.blob());
  const uploaded = await api().uploads.image(
    'weighing',
    blob,
    shot.mimeType ?? blob.type ?? 'image/jpeg',
  );
  return uploaded.url;
}
