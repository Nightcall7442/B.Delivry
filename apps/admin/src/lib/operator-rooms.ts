import type { ApiClient } from '@bazar/api-client';

import { api } from './api';

/** A city's desk room: every order move, overdue answer and customer ask in that city. */
const operatorRoom = (cityId: string): string => `operator:${cityId}`;

/**
 * Opens the socket and joins the operator room of every city: the desk runs the whole bazaar, not
 * one city of it. Rooms rejoin themselves after a reconnect, so a page does this once per visit,
 * after it has subscribed to the events it wants. Returns the cancel for a page left before the
 * cities arrived; the rooms stay joined, as the socket outlives the page.
 */
export function joinOperatorRooms(client: Pick<ApiClient, 'realtime' | 'geo'> = api()): () => void {
  let cancelled = false;
  const realtime = client.realtime;
  void realtime.connect();
  client.geo
    .cities()
    .then((cities) => {
      if (cancelled) return;
      for (const city of cities) realtime.join(operatorRoom(city.id));
    })
    .catch(() => undefined);
  return () => {
    cancelled = true;
  };
}
