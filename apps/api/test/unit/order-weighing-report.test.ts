/**
 * What a courier's weighing report tells the customer: the lines that are newly missing, and the
 * scale photos that are a fresh look at the goods. Pure: the order's lines as read, and the report.
 */
import { describe, expect, it } from 'vitest';
import {
  freshScalePhotos,
  newlyMissing,
  replacedGoods,
  replacedLineIds,
  type WeighedLine,
} from '../../src/modules/orders/domain/order-weighing.js';
import { orderRef } from '../../src/modules/orders/domain/order.events.js';

const line = (over: Partial<WeighedLine> & Pick<WeighedLine, 'id' | 'unit'>): WeighedLine => ({
  productId: `product-${over.id}`,
  name: { ru: over.id },
  quantity: 3,
  actualQuantity: null,
  weighingPhotoUrl: null,
  ...over,
});

const tomatoes = line({ id: 'kg', unit: 'KG', quantity: 2 });
const flatbreads = line({ id: 'pcs', unit: 'PCS', quantity: 6 });
const lines = [tomatoes, flatbreads];

describe('the lines newly missing from a report', () => {
  it('names a line the stall did not have at all, weighed or counted', () => {
    expect(newlyMissing(lines, [{ orderItemId: 'kg', actualQuantity: 0 }])).toEqual([
      { orderItemId: 'kg', productId: 'product-kg', name: { ru: 'kg' }, quantity: 0 },
    ]);
    expect(newlyMissing(lines, [{ orderItemId: 'pcs', actualQuantity: 0 }])).toMatchObject([
      { orderItemId: 'pcs', quantity: 0 },
    ]);
  });

  it('names counted goods bought short, but not weighed goods that came out lighter', () => {
    expect(newlyMissing(lines, [{ orderItemId: 'pcs', actualQuantity: 4 }])).toMatchObject([
      { orderItemId: 'pcs', quantity: 4 },
    ]);
    expect(newlyMissing(lines, [{ orderItemId: 'kg', actualQuantity: 1.6 }])).toEqual([]);
  });

  it('is no news when an earlier report already said so', () => {
    const toldBefore = [{ ...flatbreads, actualQuantity: 4 }];
    expect(newlyMissing(toldBefore, [{ orderItemId: 'pcs', actualQuantity: 4 }])).toEqual([]);
    expect(newlyMissing(toldBefore, [{ orderItemId: 'pcs', actualQuantity: 2 }])).toMatchObject([
      { orderItemId: 'pcs', quantity: 2 },
    ]);
  });

  it('ignores report lines that are not this order’s', () => {
    expect(newlyMissing(lines, [{ orderItemId: 'elsewhere', actualQuantity: 0 }])).toEqual([]);
  });
});

describe('the fresh scale photos of a report', () => {
  const photo = 'https://cdn.example/weighing/a.jpg';

  it('are of goods bought, with a good behind them', () => {
    expect(
      freshScalePhotos(lines, [{ orderItemId: 'kg', actualQuantity: 2, photoUrl: photo }]),
    ).toEqual([{ productId: 'product-kg', url: photo }]);
    expect(
      freshScalePhotos(lines, [{ orderItemId: 'kg', actualQuantity: 0, photoUrl: photo }]),
    ).toEqual([]);
    const gone = [{ ...tomatoes, productId: null }];
    expect(
      freshScalePhotos(gone, [{ orderItemId: 'kg', actualQuantity: 2, photoUrl: photo }]),
    ).toEqual([]);
  });

  it('leave out a photo sent again, and lines without one', () => {
    const shotBefore = [{ ...tomatoes, weighingPhotoUrl: photo }];
    expect(
      freshScalePhotos(shotBefore, [{ orderItemId: 'kg', actualQuantity: 2, photoUrl: photo }]),
    ).toEqual([]);
    expect(freshScalePhotos(lines, [{ orderItemId: 'kg', actualQuantity: 2 }])).toEqual([]);
  });

  it('leave out a line filled with a replacement: the photo is not of the ordered good', () => {
    const replaced = replacedLineIds([
      { orderItemId: 'kg', answer: 'REPLACE' },
      { orderItemId: 'pcs', answer: 'REMOVE' },
    ]);
    expect(
      freshScalePhotos(
        lines,
        [{ orderItemId: 'kg', actualQuantity: 2, photoUrl: photo }],
        replaced,
      ),
    ).toEqual([]);
  });
});

describe('the goods a report filled with a replacement', () => {
  it('are the ordered goods of reported lines the customer agreed to swap', () => {
    const replaced = replacedLineIds([
      { orderItemId: 'kg', answer: 'REPLACE' },
      { orderItemId: 'pcs', answer: null },
    ]);
    expect([...replaced]).toEqual(['kg']);
    const report = [
      { orderItemId: 'kg', actualQuantity: 1.8 },
      { orderItemId: 'pcs', actualQuantity: 6 },
    ];
    expect(replacedGoods(lines, report, replaced)).toEqual(['product-kg']);
    // Not reported in this one, or the good was deleted since: nothing to take off sale.
    expect(replacedGoods(lines, [{ orderItemId: 'pcs', actualQuantity: 6 }], replaced)).toEqual([]);
    const gone = [{ ...tomatoes, productId: null }];
    expect(replacedGoods(gone, report, replaced)).toEqual([]);
  });
});

describe('the reference every order event starts with', () => {
  it('names the order, its customer, its stall and the delivery city', () => {
    expect(
      orderRef({
        id: 'o1',
        number: 'BZ-1',
        customerId: 'cust-1',
        storeId: 'st-1',
        addressCityId: 'city-1',
      }),
    ).toEqual({
      orderId: 'o1',
      number: 'BZ-1',
      customerId: 'cust-1',
      storeId: 'st-1',
      cityId: 'city-1',
    });
  });
});
