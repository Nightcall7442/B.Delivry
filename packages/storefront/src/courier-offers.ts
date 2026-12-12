import type { DeliveryOfferDto } from '@bazar/types';

/**
 * An offer as this device received it, its deadline moved onto the device's own clock: the moment
 * it arrived plus the time the server said was left. A phone set a minute fast would otherwise drop
 * every 30-second offer before the courier saw it, and one set slow would show offers the server has
 * already closed. Apply once, where an offer comes in (the socket, the list of open offers); never
 * twice to the same copy — as `receiveAsk` does for substitution questions.
 */
export function receiveOffer(
  offer: DeliveryOfferDto,
  receivedAt: number = Date.now(),
): DeliveryOfferDto {
  return { ...offer, expiresAt: new Date(receivedAt + Math.max(0, offer.msLeft)).toISOString() };
}

/** Offers that arrived together, each moved onto this device's clock (see `receiveOffer`). */
export const receiveOffers = (
  offers: readonly DeliveryOfferDto[],
  receivedAt: number = Date.now(),
): DeliveryOfferDto[] => offers.map((offer) => receiveOffer(offer, receivedAt));

/**
 * The offer cards on the courier's screen: what the socket pushed and what the server says is still
 * open, once each. The server's copy wins (it is the fresher one), a card the courier turned down
 * stays gone even if a poll that was already in flight still lists it, and a card past its deadline
 * is not shown — the caller drops those a second early so a tap never lands on a corpse. Deadlines
 * are on this device's clock: offers go through `receiveOffer` before they are merged.
 */
export function mergeOffers(
  current: readonly DeliveryOfferDto[],
  fetched: readonly DeliveryOfferDto[],
  dismissed: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
): DeliveryOfferDto[] {
  const byDelivery = new Map<string, DeliveryOfferDto>();
  for (const offer of current) byDelivery.set(offer.deliveryId, offer);
  for (const offer of fetched) byDelivery.set(offer.deliveryId, offer);
  return [...byDelivery.values()]
    .filter((offer) => !dismissed.has(offer.deliveryId) && Date.parse(offer.expiresAt) > now)
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
}
