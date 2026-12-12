/**
 * The bill-limit choice (0, 10 or 20 % above the estimate) is the customer's, and a weekly order
 * placed from a subscription must keep it: the subscription takes the same three choices.
 */
import { describe, expect, it } from 'vitest';

import { overrunPercentSchema } from './order.schema.js';
import { createSubscriptionSchema, updateSubscriptionSchema } from './subscription.schema.js';

const ID = '3f2b8c1e-9d4a-4b7e-8a51-2c6d0e9f1a34';

describe('the bill-limit choice', () => {
  it('is one of the offered percentages', () => {
    for (const percent of [0, 10, 20]) expect(overrunPercentSchema.parse(percent)).toBe(percent);
    for (const percent of [5, 15, -10, 10.5]) {
      expect(overrunPercentSchema.safeParse(percent).success).toBe(false);
    }
  });

  it('may be set on a subscription, or left to the order it copies', () => {
    const base = { orderId: ID, weekday: 6, hour: 12 };
    expect(createSubscriptionSchema.parse({ ...base, overrunPercent: 0 })).toMatchObject({
      overrunPercent: 0,
    });
    expect(createSubscriptionSchema.parse(base)).not.toHaveProperty('overrunPercent');
    expect(updateSubscriptionSchema.parse({ overrunPercent: 20 })).toEqual({ overrunPercent: 20 });
    expect(updateSubscriptionSchema.safeParse({ overrunPercent: 15 }).success).toBe(false);
  });
});
