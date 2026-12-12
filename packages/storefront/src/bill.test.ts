import type { HaggleDto } from '@bazar/types';
import { describe, expect, it } from 'vitest';

import {
  agreedLineTotal,
  balanceCovers,
  billCap,
  billTotal,
  checkoutBillLimit,
  hasWeighedLines,
  isBillPaid,
  overrunChoices,
  priceLines,
  shownBillLimit,
  stallBillLimits,
  tripBillLimit,
} from './bill.js';

const sum = (amount: number) => ({ amount, currency: 'UZS' as const });

describe('bill limit at checkout', () => {
  const lines = [
    { unit: 'KG' as const, total: 60_000_00 },
    { unit: 'PCS' as const, total: 20_000_00 },
  ];

  it('adds the share of the weighed lines only, rounded up', () => {
    expect(checkoutBillLimit(120_000_00, lines, 20)).toBe(132_000_00);
    expect(checkoutBillLimit(120_000_00, lines, 0)).toBe(120_000_00);
    expect(checkoutBillLimit(100, [{ unit: 'G', total: 333 }], 10)).toBe(134);
  });

  it('asks only when something is weighed', () => {
    expect(hasWeighedLines(lines)).toBe(true);
    expect(hasWeighedLines([{ unit: 'PCS' }])).toBe(false);
  });

  it('labels every choice', () => {
    expect(overrunChoices('ru').map((c) => c.label)).toEqual(['Не дороже', 'до +10%', 'до +20%']);
  });

  it('gives each stall with weighed goods its own limit, once every quote is in', () => {
    const stalls = [
      { store: 'meat', lines: [{ unit: 'KG' as const, total: 100_00 }] },
      { store: 'bread', lines: [{ unit: 'PCS' as const, total: 50_00 }] },
    ];
    const quotes = [{ totals: { total: sum(120_00) } }, { totals: { total: sum(60_00) } }];
    expect(stallBillLimits(stalls, quotes, 10)).toEqual([{ store: 'meat', limit: 130_00 }]);
    expect(stallBillLimits(stalls, quotes.slice(0, 1), 10)).toBeNull();
    expect(stallBillLimits(stalls.slice(0, 1), quotes.slice(0, 1), 10)).toBeNull();
  });

  it('adds up the whole trip’s limit, stalls without weighed goods at their total', () => {
    const stalls = [
      { lines: [{ unit: 'KG' as const, total: 100_00 }] },
      { lines: [{ unit: 'PCS' as const, total: 50_00 }] },
    ];
    const quotes = [{ totals: { total: sum(120_00) } }, { totals: { total: sum(60_00) } }];
    expect(tripBillLimit(stalls, quotes, 10)).toBe(130_00 + 60_00);
    expect(tripBillLimit(stalls.slice(0, 1), quotes.slice(0, 1), 0)).toBe(120_00);
    // Not every quote in yet: no limit to hold the wallet to.
    expect(tripBillLimit(stalls, quotes.slice(0, 1), 10)).toBeNull();
    expect(tripBillLimit([], [], 10)).toBeNull();
  });

  it('offers the wallet only when it covers the limit, and never before the limit is known', () => {
    expect(balanceCovers(190_00, 190_00)).toBe(true);
    expect(balanceCovers(189_99, 190_00)).toBe(false);
    expect(balanceCovers(1_000_000_00, null)).toBe(false);
  });
});

describe('basket lines at checkout', () => {
  const line = {
    product: { id: 'p1', unit: 'KG' as const },
    quantity: 1.5,
    unitPrice: sum(10_000),
    total: sum(15_000),
  };
  const haggle = (over: Partial<HaggleDto>): HaggleDto =>
    ({
      productId: 'p1',
      status: 'ACCEPTED',
      offeredPrice: sum(8_001),
      expiresAt: '2999-01-01T00:00:00Z',
      ...over,
    }) as HaggleDto;

  it('prices a line at the agreed price where it is below its own', () => {
    expect(agreedLineTotal(line, [])).toBe(15_000);
    expect(agreedLineTotal(line, [haggle({})])).toBe(12_002);
    expect(agreedLineTotal(line, [haggle({ offeredPrice: sum(12_000) })])).toBe(15_000);
    expect(agreedLineTotal(line, [haggle({ status: 'PENDING' })])).toBe(15_000);
  });

  it('keeps the unit beside the price', () => {
    expect(priceLines([line], [])).toEqual([{ unit: 'KG', total: 15_000 }]);
  });
});

describe('bill at the stall', () => {
  const order = (over: Partial<Parameters<typeof billCap>[0]> = {}) => ({
    billLimit: null,
    paymentStatus: 'PENDING' as const,
    totals: { total: sum(100_00) },
    ...over,
  });

  it('counts goods, delivery and service, less the discount, never below zero', () => {
    const totals = { deliveryFee: sum(10_00), serviceFee: sum(2_00), discount: sum(5_00) };
    expect(billTotal(80_00, totals)).toBe(87_00);
    expect(billTotal(0, { ...totals, discount: sum(50_00) })).toBe(0);
  });

  it('caps at the limit, and once paid at what was paid', () => {
    expect(billCap(order())).toBeNull();
    expect(billCap(order({ billLimit: sum(110_00) }))).toBe(110_00);
    expect(billCap(order({ paymentStatus: 'CAPTURED' }))).toBe(100_00);
    expect(billCap(order({ billLimit: sum(110_00), paymentStatus: 'AUTHORIZED' }))).toBe(100_00);
    expect(isBillPaid({ paymentStatus: 'PARTIALLY_REFUNDED' })).toBe(true);
    expect(isBillPaid({ paymentStatus: 'PENDING' })).toBe(false);
  });

  it('shows the limit only while the scale may still move the bill', () => {
    const shown = {
      status: 'PICKING_UP' as const,
      items: [{ unit: 'KG' as const }],
      billLimit: sum(110_00),
      totals: { total: sum(100_00) },
    };
    expect(shownBillLimit(shown)).toBe(110_00);
    expect(shownBillLimit({ ...shown, status: 'PICKED_UP' })).toBeNull();
    expect(shownBillLimit({ ...shown, items: [{ unit: 'PCS' }] })).toBeNull();
    expect(shownBillLimit({ ...shown, billLimit: sum(100_00) })).toBeNull();
    expect(shownBillLimit({ ...shown, billLimit: null })).toBeNull();
  });
});
