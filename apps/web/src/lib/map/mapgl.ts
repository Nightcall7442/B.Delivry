/**
 * 2GIS MapGL JS API loader. The key comes from the API at run time, so a new one (a trial key lives
 * a month) needs no rebuild. Null — no key, or 2GIS did not load — and the map falls back.
 */
import { api } from '@/lib/api';

import type { LngLat } from './ymaps';

const SCRIPT = 'https://mapgl.2gis.com/api/js/v1';
const TIMEOUT_MS = 8_000;

/** The handful of mapgl members the storefront uses. */
export interface MapglMap {
  on(event: 'moveend', handler: (event: { isUser: boolean }) => void): void;
  on(event: 'error', handler: (event: { type: string }) => void): void;
  getCenter(): number[];
  setCenter(center: LngLat, options?: { duration?: number }): void;
  setZoom(zoom: number, options?: { duration?: number }): void;
  destroy(): void;
}

export interface MapglMarker {
  setCoordinates(coordinates: LngLat): void;
  destroy(): void;
}

interface MapglApi {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => MapglMap;
  HtmlMarker: new (
    map: MapglMap,
    options: { coordinates: LngLat; html: HTMLElement; zIndex?: number; interactive?: boolean },
  ) => MapglMarker;
}

export interface Mapgl {
  api: MapglApi;
  key: string;
}

declare global {
  interface Window {
    mapgl?: MapglApi;
  }
}

/** A map that says one of these draws nothing, and will not start to. */
export const FATAL_ERRORS: readonly string[] = [
  'invalidtilekey',
  'styleloaderror',
  'webglcontextlost',
  'webgpucontextlost',
  'webgpuinitfailed',
];

const within = <T>(promise: Promise<T | null>): Promise<T | null> =>
  Promise.race([
    promise.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS)),
  ]);

const loadScript = () =>
  new Promise<MapglApi | null>((resolve) => {
    if (window.mapgl) return resolve(window.mapgl);
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve(window.mapgl ?? null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

/**
 * A key 2GIS does not know or no longer serves. The library asks the same, but on a refusal it only
 * retries in silence over an empty map. No answer at all is not a refusal.
 */
const refused = (key: string) =>
  fetch(
    `https://keys.api.2gis.com/public/v1/keys/${encodeURIComponent(key)}/services/mapgl-js-api`,
  ).then(
    ({ status }) => [400, 401, 402, 403, 404].includes(status),
    () => false,
  );

let loading: Promise<Mapgl | null> | null = null;

export function loadMapgl(): Promise<Mapgl | null> {
  loading ??= within(
    (async () => {
      const { dgis: key } = await api().geo.mapKey();
      if (!key) return null;
      const [mapgl, bad] = await Promise.all([loadScript(), refused(key)]);
      return mapgl && !bad ? { api: mapgl, key } : null;
    })(),
  );
  return loading;
}

/** 2GIS refused the key: every later map on this visit starts with the fallback. */
export function forgetMapgl(): void {
  loading = Promise.resolve(null);
}
