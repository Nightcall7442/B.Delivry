import { describe, expect, it } from '@jest/globals';
import type { OrderItemDto } from '@bazar/types';

import {
  cleanWeight,
  goodsTotal,
  hasUnreadableWeight,
  lineOf,
  nothingBought,
  relined,
  shortfall,
  weighingReport,
} from './lines';

const item = (over: Partial<OrderItemDto> = {}): OrderItemDto => ({
  id: 'i1',
  createdAt: '2026-12-10T10:00:00Z',
  updatedAt: '2026-12-10T10:00:00Z',
  productId: 'p1',
  name: { ru: 'Помидоры' },
  unit: 'KG',
  quantity: 2,
  unitPrice: { amount: 10_000, currency: 'UZS' },
  total: { amount: 20_000, currency: 'UZS' },
  comment: null,
  actualQuantity: null,
  actualTotal: null,
  weighingPhotoUrl: null,
  ...over,
});

const eggs = item({
  id: 'i2',
  unit: 'PCS',
  quantity: 10,
  unitPrice: { amount: 1_500, currency: 'UZS' },
});

describe('weighing lines', () => {
  it('reads a scale the way it is typed', () => {
    expect(cleanWeight('1,2345')).toBe('1.234');
    expect(cleanWeight('1.2.3кг')).toBe('1.23');
    expect(cleanWeight('12')).toBe('12');
  });

  it('starts from what the server has, and keeps the courier’s entries on a re-read', () => {
    const typed = { ...lineOf(item()), weight: '2.150' };
    const [again] = relined([typed], [item({ weighingPhotoUrl: 'https://x/p.jpg' })]);
    expect(again?.weight).toBe('2.150');
    expect(again?.item.weighingPhotoUrl).toBe('https://x/p.jpg');
    expect(lineOf(item({ actualQuantity: 0 })).missing).toBe(true);
  });

  it('prices what was bought and counts what was not', () => {
    const lines = [
      { ...lineOf(item()), weight: '2.15' },
      { ...lineOf(eggs), count: 8 },
    ];
    expect(goodsTotal(lines)).toBe(21_500 + 12_000);
    expect(shortfall(lines)).toEqual({ absent: 0, less: 1 });
    expect(nothingBought(lines)).toBe(false);
    expect(nothingBought(lines.map((line) => ({ ...line, missing: true })))).toBe(true);
    expect(hasUnreadableWeight([{ ...lineOf(item()), weight: '0' }])).toBe(true);
  });

  it('reports weighed lines always, counted ones when short, and only new photos', () => {
    const weighed = {
      ...lineOf(item({ weighingPhotoUrl: 'old' })),
      weight: '1.9',
      photoUrl: 'old',
    };
    const shot = { ...lineOf(item({ id: 'i3' })), photoUrl: 'new' };
    const full = lineOf(eggs);
    const short = { ...lineOf(eggs), count: 9 };
    expect(weighingReport([weighed, shot, full])).toEqual([
      { orderItemId: 'i1', actualQuantity: 1.9 },
      { orderItemId: 'i3', actualQuantity: 2, photoUrl: 'new' },
    ]);
    expect(weighingReport([short])).toEqual([{ orderItemId: 'i2', actualQuantity: 9 }]);
  });
});
