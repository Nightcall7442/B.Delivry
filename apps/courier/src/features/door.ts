/**
 * What the courier takes at the door before handing the bag over, as the server will book it
 * (`dueAtDoor` on the trip): the whole bill in cash, or by the terminal for a card order. Nothing
 * for an order paid before (online, from the balance) or billed to a company.
 */
import { PAYMENT_METHOD } from '@bazar/constants';
import type { DeliveryDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';

/** On the way to the door and at it: the moment to have the change or the terminal ready. */
const COLLECTING: readonly DeliveryDto['status'][] = ['PICKED_UP', 'IN_TRANSIT', 'AT_DROPOFF'];

/** «Получите 50 000 сум наличными»; null when nothing is taken at the door. */
export function doorText(due: DeliveryDto['dueAtDoor']): string | null {
  if (due === null) return null;
  const how = due.method === PAYMENT_METHOD.CARD ? 'картой' : 'наличными';
  return `Получите ${formatMoney(due.amount.amount, due.amount.currency)} ${how}`;
}

/**
 * The lines for the trip on screen, once the goods have left the stall. A cross-bazaar trip is
 * several orders handed over at one door, each with its own bill: each line names its order.
 */
export function doorLines(trip: readonly DeliveryDto[]): string[] {
  const [lead] = trip;
  if (lead === undefined || !COLLECTING.includes(lead.status)) return [];
  const several = trip.length > 1;
  return trip.flatMap((row) => {
    const text = doorText(row.dueAtDoor);
    if (text === null) return [];
    return [several && row.orderNumber !== null ? `${text} · заказ ${row.orderNumber}` : text];
  });
}
