/** The 2GIS renderer of MapView. */
'use client';

import type { LatLngDto } from '@bazar/types';
import { useEffect, useRef } from 'react';

import {
  FATAL_ERRORS,
  forgetMapgl,
  type Mapgl,
  type MapglMap,
  type MapglMarker,
} from '@/lib/map/mapgl';
import type { LngLat } from '@/lib/map/ymaps';

import { pinElement } from './map-pins';
import type { RendererProps } from './map-view';

const EASE_MS = 400;
/** 2GIS counts zoom over 256 px tiles, the other maps over 512: the same view is one step more. */
const ZOOM_STEP = 1;

const toLngLat = (p: LatLngDto): LngLat => [p.lng, p.lat];

export function DgisMap({
  mapgl,
  center,
  zoom,
  markers,
  onMoveEnd,
  interactive,
  onFail,
}: RendererProps & { mapgl: Mapgl; onFail: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<MapglMap | null>(null);
  const pins = useRef(new Map<string, MapglMarker>());
  const moveEnd = useRef(onMoveEnd);
  moveEnd.current = onMoveEnd;
  const fail = useRef(onFail);
  fail.current = onFail;

  useEffect(() => {
    if (!host.current) return;
    const giveUp = () => {
      forgetMapgl();
      fail.current();
    };
    let instance: MapglMap;
    try {
      instance = new mapgl.api.Map(host.current, {
        key: mapgl.key,
        center: toLngLat(center),
        zoom: zoom + ZOOM_STEP,
        maxZoom: 18 + ZOOM_STEP,
        lang: window.location.pathname.split('/')[1] === 'uz' ? 'uz' : 'ru',
        zoomControl: false,
        // Off by default, and then a resized map reports a centre that is not under the pin.
        enableTrackResize: true,
        // The pin is placed on a flat map that points north.
        disableRotationByUserInteraction: true,
        disablePitchByUserInteraction: true,
        disableDragging: !interactive,
        disableZoomOnScroll: !interactive,
      });
    } catch {
      giveUp();
      return;
    }
    // Only a hand moves the pin: our own easing ends in a moveend too.
    instance.on('moveend', ({ isUser }) => {
      if (!isUser) return;
      const [lng, lat] = instance.getCenter();
      if (lng !== undefined && lat !== undefined) moveEnd.current?.({ lat, lng });
    });
    instance.on('error', ({ type }) => {
      if (FATAL_ERRORS.includes(type)) giveUp();
    });
    map.current = instance;
    const pinsOfThisMap = pins.current;
    return () => {
      for (const pin of pinsOfThisMap.values()) pin.destroy();
      pinsOfThisMap.clear();
      instance.destroy();
      map.current = null;
    };
    // Created once; centre/zoom changes go through the easing below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapgl]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const [lng, lat] = instance.getCenter();
    // Already there: the hand that moved the map brought it here.
    if (lng !== center.lng || lat !== center.lat)
      instance.setCenter(toLngLat(center), { duration: EASE_MS });
  }, [center.lat, center.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    map.current?.setZoom(zoom + ZOOM_STEP, { duration: EASE_MS });
  }, [zoom]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const seen = new Set<string>();
    for (const marker of markers) {
      seen.add(marker.id);
      const existing = pins.current.get(marker.id);
      if (existing) {
        existing.setCoordinates(toLngLat(marker.point));
        continue;
      }
      // The point is the element's top-left corner: the wrapper pulls the tip onto it.
      const wrapper = document.createElement('div');
      wrapper.className = 'map-pin-anchor';
      wrapper.appendChild(pinElement(marker));
      pins.current.set(
        marker.id,
        new mapgl.api.HtmlMarker(instance, {
          coordinates: toLngLat(marker.point),
          html: wrapper,
          zIndex: marker.kind === 'courier' ? 2 : 1,
          interactive: false,
        }),
      );
    }
    for (const [id, existing] of pins.current) {
      if (seen.has(id)) continue;
      existing.destroy();
      pins.current.delete(id);
    }
  }, [mapgl, markers]);

  return <div ref={host} className="h-full w-full" />;
}
