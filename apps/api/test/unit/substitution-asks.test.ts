/**
 * «Позвонить мне» without the call: only the courier buying the order asks, only about its lines,
 * only for customers who asked to be called, and once per line; the customer or the desk answers in
 * time, the clock answers after; one answer wins any race; and the answer is announced to all ends.
 * Plus the customer's bill limit: what the checkout promise comes to.
 */
import { ORDER_STATUS } from '@bazar/constants';
import { describe, expect, it } from 'vitest';
import { askMsLeft } from '../../src/common/dto/index.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext, type RequestContext } from '../../src/common/types/request-context.js';
import { billLimit } from '../../src/modules/orders/domain/order-weighing.js';
import { effectiveAnswer } from '../../src/modules/orders/domain/substitution.js';
import { SubstitutionsService } from '../../src/modules/orders/service/substitutions.service.js';
import { contextAs, silentLogger } from '../support/index.js';

const NOW = new Date('2026-12-10T09:00:00.000Z');

const courier = contextAs(['COURIER'], { courierId: 'courier-1' });
const otherCourier = contextAs(['COURIER'], { courierId: 'courier-2' });
const customer = contextAs(['CUSTOMER'], { customerId: 'cust-1' });
const stranger = contextAs(['CUSTOMER'], { customerId: 'cust-2' });
const desk = contextAs(['OPERATOR']);
const platform = systemContext('t1', 'job', 'uz');

interface Ask {
  id: string;
  orderId: string;
  orderItemId: string;
  courierId: string;
  fallback: string;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: Date | null;
  dueAt: Date;
  createdAt: Date;
}

function setup(order: Record<string, unknown> = {}, logger: object = silentLogger) {
  let clock = NOW;
  const asks = new Map<string, Ask>();
  const published: { name: string; payload: Record<string, unknown> }[] = [];
  const enqueued: { name: string; payload: unknown; options: unknown }[] = [];
  const theOrder = {
    id: 'o1',
    number: 'BZ-1',
    customerId: 'cust-1',
    storeId: 's1',
    addressCityId: 'tashkent',
    courierId: 'courier-1',
    status: ORDER_STATUS.PICKING_UP,
    substitutionPolicy: 'CALL',
    items: [{ id: 'i1', name: { ru: 'Укроп' } }],
    ...order,
  };
  const repository = {
    async byItem(orderItemId: string) {
      return [...asks.values()].find((ask) => ask.orderItemId === orderItemId) ?? null;
    },
    async byId(id: string) {
      const ask = asks.get(id);
      return ask === undefined ? null : { ...ask };
    },
    async create(data: Omit<Ask, 'id' | 'answer' | 'answeredBy' | 'answeredAt' | 'createdAt'>) {
      if ([...asks.values()].some((ask) => ask.orderItemId === data.orderItemId)) return null;
      const ask: Ask = {
        ...data,
        id: `ask-${asks.size + 1}`,
        answer: null,
        answeredBy: null,
        answeredAt: null,
        createdAt: clock,
      };
      asks.set(ask.id, ask);
      return { ...ask };
    },
    // The real query's condition, kept: open, and in time for a person / due for the clock.
    async settle(id: string, answer: string, answeredBy: string, now: Date) {
      const ask = asks.get(id);
      if (ask === undefined || ask.answer !== null) return null;
      const due = ask.dueAt.getTime() <= now.getTime();
      if (answeredBy === 'timeout' ? !due : due) return null;
      Object.assign(ask, { answer, answeredBy, answeredAt: now });
      return { ...ask };
    },
    async overdue(orderId: string, now: Date) {
      return [...asks.values()].filter(
        (ask) => ask.orderId === orderId && ask.answer === null && ask.dueAt <= now,
      );
    },
    async allOverdue(now: Date) {
      return [...asks.values()].filter((ask) => ask.answer === null && ask.dueAt <= now);
    },
  };
  const service = new SubstitutionsService({
    logger: logger as never,
    events: {
      async publish(event: { name: string; payload: Record<string, unknown> }) {
        published.push(event);
      },
    } as never,
    repository: repository as never,
    orders: {
      async get() {
        return theOrder as never;
      },
    },
    queue: {
      async enqueue(_queue: string, name: string, payload: unknown, options: unknown) {
        enqueued.push({ name, payload, options });
      },
    } as never,
    policy: async () => ({ askMinutes: 3, unanswered: 'REMOVE' }),
    now: () => clock,
  });
  const run = <T>(context: RequestContext, fn: () => Promise<T>) => runWithContext(context, fn);
  const later = (minutes: number) => {
    clock = new Date(NOW.getTime() + minutes * 60_000);
  };
  return { service, run, asks, published, enqueued, later, theOrder };
}

describe('asking', () => {
  it('is the buying courier’s: the question, its clock, and the news to everyone', async () => {
    const { service, run, published, enqueued } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    expect(ask).toMatchObject({
      orderItemId: 'i1',
      courierId: 'courier-1',
      fallback: 'REMOVE',
      answer: null,
      dueAt: new Date(NOW.getTime() + 3 * 60_000),
    });
    expect(published.map((event) => event.name)).toEqual(['order.substitution_asked']);
    expect(published[0]?.payload).toMatchObject({ askId: ask.id, name: { ru: 'Укроп' } });
    expect(enqueued).toEqual([
      {
        name: 'settle-substitution',
        payload: { tenantId: 't1', askId: ask.id, dueAt: '2026-12-10T09:03:00.000Z' },
        options: { jobId: `substitution:${ask.id}`, delayMs: 180_000 },
      },
    ]);
  });

  it('asked again, returns the first question: the clock does not restart', async () => {
    const { service, run, published, later } = setup();
    const first = await run(courier, () => service.ask('o1', 'i1'));
    later(1);
    const second = await run(courier, () => service.ask('o1', 'i1'));
    expect(second.id).toBe(first.id);
    expect(second.dueAt).toEqual(first.dueAt);
    expect(published).toHaveLength(1);
  });

  it('is refused to another courier, a customer, and the desk', async () => {
    for (const who of [otherCourier, customer, desk]) {
      const { service, run, asks } = setup();
      await expect(run(who, () => service.ask('o1', 'i1'))).rejects.toBeInstanceOf(ForbiddenError);
      expect(asks.size).toBe(0);
    }
  });

  it('happens at the counter, for customers who asked to be called, about this order’s lines', async () => {
    for (const [order, code] of [
      [{ status: ORDER_STATUS.IN_DELIVERY }, 'WEIGHING_CLOSED'],
      [{ substitutionPolicy: 'REMOVE' }, 'POLICY_NOT_CALL'],
      [{ substitutionPolicy: 'REPLACE' }, 'POLICY_NOT_CALL'],
    ] as const) {
      const { service, run } = setup(order);
      const refused = run(courier, () => service.ask('o1', 'i1'));
      await expect(refused).rejects.toBeInstanceOf(ConflictError);
      await expect(refused).rejects.toMatchObject({ code });
    }
    const { service, run } = setup();
    await expect(run(courier, () => service.ask('o1', 'not-a-line'))).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('answering', () => {
  it('the customer answers in time, and everyone hears it', async () => {
    const { service, run, published, later } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    later(2);
    const answered = await run(customer, () => service.answer('o1', ask.id, 'REPLACE'));
    expect(answered).toMatchObject({ answer: 'REPLACE', answeredBy: 'customer' });
    expect(published.at(-1)).toMatchObject({
      name: 'order.substitution_answered',
      payload: { askId: ask.id, answer: 'REPLACE', answeredBy: 'customer' },
    });
    // The same tap again is fine; changing a settled answer is not.
    await expect(
      run(customer, () => service.answer('o1', ask.id, 'REPLACE')),
    ).resolves.toMatchObject({ answer: 'REPLACE' });
    const changed = run(customer, () => service.answer('o1', ask.id, 'REMOVE'));
    await expect(changed).rejects.toBeInstanceOf(ConflictError);
    await expect(changed).rejects.toMatchObject({
      code: 'ASK_SETTLED',
      message: 'This question is already answered',
    });
  });

  it('the desk may answer for a customer on the phone; nobody else may', async () => {
    const { service, run } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    for (const who of [stranger, courier]) {
      await expect(run(who, () => service.answer('o1', ask.id, 'REMOVE'))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }
    expect(await run(desk, () => service.answer('o1', ask.id, 'REMOVE'))).toMatchObject({
      answeredBy: 'desk',
    });
  });

  it('after the time is up, the customer is too late and the clock’s answer stands', async () => {
    const { service, run, later, published } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    later(3);
    await expect(run(customer, () => service.answer('o1', ask.id, 'REPLACE'))).rejects.toThrow(
      'The time to answer is up',
    );
    expect(await run(platform, () => service.settleDue(ask.id))).toBe(true);
    expect(published.at(-1)?.payload).toMatchObject({ answer: 'REMOVE', answeredBy: 'timeout' });
    await expect(run(customer, () => service.answer('o1', ask.id, 'REPLACE'))).rejects.toThrow(
      'The time to answer is up',
    );
  });

  it('is only while the courier is buying', async () => {
    const { service, run, theOrder } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    (theOrder as { status: string }).status = ORDER_STATUS.PICKED_UP;
    await expect(
      run(customer, () => service.answer('o1', ask.id, 'REMOVE')),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('names only questions of this order', async () => {
    const { service, run } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    await expect(
      run(customer, () => service.answer('o2', ask.id, 'REMOVE')),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('the clock', () => {
  it('does nothing early, nothing on an answered question, and is the platform’s alone', async () => {
    const { service, run, later } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    expect(await run(platform, () => service.settleDue(ask.id))).toBe(false);
    await expect(run(customer, () => service.settleDue(ask.id))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await run(customer, () => service.answer('o1', ask.id, 'REPLACE'));
    later(5);
    expect(await run(platform, () => service.settleDue(ask.id))).toBe(false);
  });

  it('the sweep settles every overdue question once', async () => {
    const { service, run, later, asks } = setup({
      items: [
        { id: 'i1', name: { ru: 'Укроп' } },
        { id: 'i2', name: { ru: 'Кинза' } },
      ],
    });
    await run(courier, () => service.ask('o1', 'i1'));
    await run(courier, () => service.ask('o1', 'i2'));
    later(4);
    expect(await run(platform, () => service.settleAllOverdue())).toBe(2);
    expect(await run(platform, () => service.settleAllOverdue())).toBe(0);
    expect([...asks.values()].map((ask) => ask.answeredBy)).toEqual(['timeout', 'timeout']);
  });

  it('lets a weighing settle what is due in the courier’s own request, before any timer', async () => {
    // The timer is late (queue lag, a deploy): the courier's report must not be refused for it.
    const { service, run, later, asks, published } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    later(4);
    await run(courier, () => service.settleOverdueOf('o1'));
    expect(asks.get(ask.id)).toMatchObject({ answer: 'REMOVE', answeredBy: 'timeout' });
    expect(published.at(-1)?.name).toBe('order.substitution_answered');
    // The clock's own entry point stays the platform's.
    await expect(run(courier, () => service.settleDue(ask.id))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('settles a question that outlived the counter quietly: written, not announced', async () => {
    for (const [status, warned] of [
      [ORDER_STATUS.IN_DELIVERY, true],
      [ORDER_STATUS.CANCELLED, false],
    ] as const) {
      const warnings: Record<string, unknown>[] = [];
      const { service, run, later, asks, published, theOrder } = setup(
        {},
        { ...silentLogger, warn: (fields: Record<string, unknown>) => warnings.push(fields) },
      );
      const ask = await run(courier, () => service.ask('o1', 'i1'));
      const before = published.length;
      (theOrder as { status: string }).status = status;
      later(4);
      expect(await run(platform, () => service.settleDue(ask.id))).toBe(true);
      expect(asks.get(ask.id)).toMatchObject({ answer: 'REMOVE', answeredBy: 'timeout' });
      expect(published).toHaveLength(before);
      // An open order past the stall with a question unanswered is a person's to look at.
      expect(warnings).toEqual(warned ? [expect.objectContaining({ askId: ask.id })] : []);
    }
  });

  it('tells the courier carrying the order now, not the one who asked', async () => {
    const { service, run, published, theOrder } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    (theOrder as { courierId: string }).courierId = 'courier-2';
    await run(customer, () => service.answer('o1', ask.id, 'REPLACE'));
    expect(published.at(-1)?.payload).toMatchObject({
      courierId: 'courier-1',
      currentCourierId: 'courier-2',
    });
  });

  it('tells the courier again when the same answer is sent twice', async () => {
    const { service, run, published } = setup();
    const ask = await run(courier, () => service.ask('o1', 'i1'));
    await run(customer, () => service.answer('o1', ask.id, 'REPLACE'));
    await run(customer, () => service.answer('o1', ask.id, 'REPLACE'));
    expect(published.filter((event) => event.name === 'order.substitution_answered')).toHaveLength(
      2,
    );
  });
});

describe('the time left, as the server tells it', () => {
  // Phones' clocks drift by minutes; the apps count down from this, not from `dueAt`.
  it('is what is left by the server clock, and nothing once answered or past', () => {
    const now = Date.parse('2026-12-10T10:00:00Z');
    const dueAt = new Date(now + 90_000);
    expect(askMsLeft({ answer: null, dueAt }, now)).toBe(90_000);
    expect(askMsLeft({ answer: 'REMOVE', dueAt }, now)).toBe(0);
    expect(askMsLeft({ answer: null, dueAt: new Date(now - 1) }, now)).toBe(0);
  });
});

describe('what stands for a line', () => {
  const dueAt = new Date(NOW.getTime() + 60_000);
  it('is the answer, else the fallback once due, else nothing yet', () => {
    expect(effectiveAnswer({ answer: 'REPLACE', fallback: 'REMOVE', dueAt }, NOW)).toBe('REPLACE');
    expect(effectiveAnswer({ answer: null, fallback: 'REMOVE', dueAt }, NOW)).toBeNull();
    expect(effectiveAnswer({ answer: null, fallback: 'REMOVE', dueAt }, dueAt)).toBe('REMOVE');
  });
});

describe('the customer’s bill limit', () => {
  it('adds their share of the weighed goods only, rounded up', () => {
    const lines = [
      { unit: 'KG' as const, total: 30_000_00 },
      { unit: 'G' as const, total: 1_001 },
      { unit: 'PCS' as const, total: 50_000_00 },
    ];
    // 10 % of 3 001 001 tiyin of weighed goods is 300 100.1 → 300 101.
    expect(billLimit(9_000_000, lines, 10)).toBe(9_300_101);
    expect(billLimit(9_000_000, lines, 0)).toBe(9_000_000);
    expect(billLimit(9_000_000, [{ unit: 'PCS', total: 100 }], 20)).toBe(9_000_000);
  });
});
