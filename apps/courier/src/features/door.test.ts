import { describe, expect, it } from '@jest/globals';
import type { DeliveryDto } from '@bazar/types';

import { doorLines, doorText } from './door';

const due = (amount: number, method: 'CASH' | 'CARD'): DeliveryDto['dueAtDoor'] => ({
  amount: { amount, currency: 'UZS' },
  method,
});

const trip = (over: Partial<DeliveryDto>): DeliveryDto =>
  ({
    id: 'd1',
    orderNumber: 'BZ-1',
    status: 'AT_DROPOFF',
    dueAtDoor: due(5_000_000, 'CASH'),
    ...over,
  }) as DeliveryDto;

describe('what to take at the door', () => {
  it('says the sum and how: cash, or the terminal for a card order', () => {
    expect(doorText(due(5_000_000, 'CASH'))).toBe('Получите 50 000 сум наличными');
    expect(doorText(due(5_000_000, 'CARD'))).toBe('Получите 50 000 сум картой');
    expect(doorText(null)).toBeNull();
  });

  it('is shown once the goods have left the stall, and not before', () => {
    expect(doorLines([trip({ status: 'PICKED_UP' })])).toHaveLength(1);
    expect(doorLines([trip({ status: 'AT_PICKUP' })])).toEqual([]);
    expect(doorLines([trip({ dueAtDoor: null })])).toEqual([]);
  });

  it('names each order of a trip with several, and leaves out the ones paid before', () => {
    expect(
      doorLines([
        trip({}),
        trip({ id: 'd2', orderNumber: 'BZ-2', dueAtDoor: due(1_000_000, 'CARD') }),
        trip({ id: 'd3', orderNumber: 'BZ-3', dueAtDoor: null }),
      ]),
    ).toEqual([
      'Получите 50 000 сум наличными · заказ BZ-1',
      'Получите 10 000 сум картой · заказ BZ-2',
    ]);
  });
});
