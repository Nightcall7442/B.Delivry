/**
 * The courier as the desk's eyes. Their weighing report takes a missing (or replaced) good off sale
 * for the tenant's hours (a good already off on a report stays off longer, a good the desk took off
 * is left alone), queues it back on sale, and tells the city's desk; a scale photo answers the
 * waiting «Покажите товар». Each is off when the policy says so. Only the platform hides and
 * restores, and a restore never overrides the desk's own hand.
 */
import { WS_EVENT } from '@bazar/types';
import { describe, expect, it } from 'vitest';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerSensorHandlers } from '../../src/events/handlers/sensors.handler.js';
import { restoreHiddenProductJob } from '../../src/jobs/workers/restore-hidden-product.job.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';
import { ProductsService } from '../../src/modules/products/service/products.service.js';
import { contextAs, platform, silentLogger } from '../support/index.js';

const system = platform();

type Sensors = {
  hideMissingHours: number | null;
  scalePhotoMinutes: number | null;
  courierLooks: boolean;
};

function handler(
  sensors: Sensors,
  alreadyOff: string[] = [],
  broken: string[] = [],
  offOnReport: string[] = [],
) {
  const events = new InProcessEventBus(silentLogger);
  const hidden: { productId: string; until: Date }[] = [];
  const answered: [string, string][] = [];
  const jobs: {
    name: string;
    payload: Record<string, unknown>;
    options: Record<string, unknown>;
  }[] = [];
  const emitted: { room: string; event: string; data: Record<string, unknown> }[] = [];
  const errors: Record<string, unknown>[] = [];
  registerSensorHandlers(events, {
    automation: { sensors: async () => sensors } as never,
    products: {
      async hideAsMissing(productId: string, until: Date) {
        if (broken.includes(productId)) throw new Error('row lost');
        if (alreadyOff.includes(productId)) return null;
        hidden.push({ productId, until });
        const extended = offOnReport.includes(productId);
        return { storeId: 'st1', name: { ru: 'Укроп', uz: 'Shivit' }, extended };
      },
    } as never,
    looks: {
      async answerFromScale(productId: string, url: string) {
        if (broken.includes(productId)) throw new Error('row lost');
        answered.push([productId, url]);
        return 1;
      },
    } as never,
    queue: {
      async enqueue(_q: string, name: string, payload: never, options: never) {
        jobs.push({ name, payload, options });
      },
    } as never,
    realtime: {
      async emit(room: string, event: string, data: never) {
        emitted.push({ room, event, data });
      },
    } as never,
    logger: {
      warn() {},
      info() {},
      debug() {},
      error(fields: Record<string, unknown>) {
        errors.push(fields);
      },
    } as never,
  });
  const report = (
    missing: (string | null)[],
    photos: { productId: string; url: string }[] = [],
    replaced: string[] = [],
  ) =>
    runWithContext(system, () =>
      events.publish(
        createEvent(ORDER_EVENT.REPRICED, {
          orderId: 'o1',
          number: 'B-1',
          customerId: 'c1',
          storeId: 'st1',
          cityId: 'tashkent',
          previousTotal: 100,
          total: 80,
          currency: 'UZS',
          missing: missing.map((productId, index) => ({
            orderItemId: `i${index}`,
            productId,
            name: { ru: 'x' },
            quantity: 0,
          })),
          replaced,
          photos,
        }),
      ),
    );
  return { hidden, answered, jobs, emitted, errors, report };
}

const ON: Sensors = { hideMissingHours: 3, scalePhotoMinutes: 90, courierLooks: true };

describe('a courier’s weighing report', () => {
  it('takes what ran out off sale, queues it back, and tells the city’s desk', async () => {
    const { hidden, jobs, emitted, report } = handler(ON);
    const before = Date.now();
    // The same good on two lines, and a line whose good was deleted since.
    await report(['dill', 'dill', null]);
    expect(hidden.map((each) => each.productId)).toEqual(['dill']);
    const until = hidden[0]!.until.getTime();
    expect(until - before).toBeGreaterThanOrEqual(3 * 3_600_000 - 50);
    expect(until - before).toBeLessThanOrEqual(3 * 3_600_000 + 1000);
    expect(jobs).toEqual([
      {
        name: 'restore-hidden-product',
        payload: { tenantId: 't1', productId: 'dill', until: new Date(until).toISOString() },
        options: { jobId: `restore-hidden:dill:${until}`, delayMs: expect.any(Number) },
      },
    ]);
    expect(emitted).toEqual([
      {
        room: 'operator:tashkent',
        event: WS_EVENT.OPERATOR_ATTENTION,
        data: {
          kind: 'product.hidden',
          productId: 'dill',
          storeId: 'st1',
          cityId: 'tashkent',
          name: 'Укроп',
          until: new Date(until).toISOString(),
        },
      },
    ]);
  });

  it('leaves a good the desk already took off alone: no job, no alarm', async () => {
    const { jobs, emitted, report } = handler(ON, ['dill']);
    await report(['dill']);
    expect(jobs).toEqual([]);
    expect(emitted).toEqual([]);
  });

  it('takes off sale a good whose line was filled with a replacement', async () => {
    const { hidden, jobs, emitted, report } = handler(ON);
    await report([], [], ['dill']);
    expect(hidden.map((each) => each.productId)).toEqual(['dill']);
    expect(jobs.map((job) => job.payload['productId'])).toEqual(['dill']);
    expect(emitted.map((each) => each.data['kind'])).toEqual(['product.hidden']);
  });

  it('keeps a good off longer on a later report: a restore for the new time, no second alarm', async () => {
    const { jobs, emitted, report } = handler(ON, [], [], ['dill']);
    await report(['dill']);
    expect(jobs.map((job) => job.payload['productId'])).toEqual(['dill']);
    expect(emitted).toEqual([]);
  });

  it('answers «Покажите товар» from the scale photos', async () => {
    const { answered, report } = handler(ON);
    await report([], [{ productId: 'melon', url: 'https://x/m.jpg' }]);
    expect(answered).toEqual([['melon', 'https://x/m.jpg']]);
  });

  it('one good or photo that fails is logged and skipped; the rest of the report still counts', async () => {
    const { hidden, answered, jobs, errors, report } = handler(ON, [], ['dill', 'melon']);
    await report(
      ['dill', 'mint'],
      [
        { productId: 'melon', url: 'https://x/m.jpg' },
        { productId: 'grapes', url: 'https://x/g.jpg' },
      ],
    );
    expect(hidden.map((each) => each.productId)).toEqual(['mint']);
    expect(jobs.map((job) => job.payload['productId'])).toEqual(['mint']);
    expect(answered).toEqual([['grapes', 'https://x/g.jpg']]);
    expect(errors).toEqual([
      expect.objectContaining({ productId: 'dill', orderId: 'o1' }),
      expect.objectContaining({ productId: 'melon', orderId: 'o1' }),
    ]);
  });

  it('hides nothing when the tenant says never', async () => {
    const { hidden, report } = handler({ ...ON, hideMissingHours: null });
    await report(['dill']);
    expect(hidden).toEqual([]);
  });
});

describe('hiding and restoring a good', () => {
  function products() {
    const calls: string[] = [];
    let hiddenUntil: Date | null = null;
    const service = new ProductsService({
      logger: silentLogger,
      events: { async publish() {} } as never,
      stores: {} as never,
      cache: {
        async invalidateByTag(tag: string) {
          calls.push(`invalidate:${tag}`);
        },
      } as never,
      repository: {
        async findById(id: string) {
          return { id, storeId: 'st1', name: { ru: 'Укроп' } };
        },
        async hideUntil(_id: string, until: Date) {
          if (hiddenUntil === null) {
            hiddenUntil = until;
            return 'hidden';
          }
          if (hiddenUntil >= until) return null;
          hiddenUntil = until;
          return 'extended';
        },
        async restoreIfDue(_id: string, now: Date) {
          if (hiddenUntil === null || hiddenUntil > now) return false;
          hiddenUntil = null;
          return true;
        },
      } as never,
    });
    return { service, calls };
  }
  const operator = contextAs(['OPERATOR'], {}, { userId: 'op' });

  it('is the platform’s alone, on a report, and drops the stall’s cached shelf', async () => {
    const { service, calls } = products();
    await expect(
      runWithContext(operator, () => service.hideAsMissing('dill', new Date())),
    ).rejects.toThrow();
    const until = new Date(Date.now() + 1000);
    expect(await runWithContext(system, () => service.hideAsMissing('dill', until))).toEqual({
      storeId: 'st1',
      name: { ru: 'Укроп' },
      extended: false,
    });
    expect(calls).toContain('invalidate:store:st1');
    // The same report again changes nothing.
    expect(await runWithContext(system, () => service.hideAsMissing('dill', until))).toBeNull();
    // A later report keeps it off until its own, later time; the shelf is the same, so no new drop.
    calls.length = 0;
    const later = new Date(until.getTime() + 2000);
    expect(await runWithContext(system, () => service.hideAsMissing('dill', later))).toEqual({
      storeId: 'st1',
      name: { ru: 'Укроп' },
      extended: true,
    });
    expect(calls).toEqual([]);

    // Not due yet; then due.
    expect(await runWithContext(system, () => service.restoreHidden('dill', new Date()))).toBe(
      false,
    );
    expect(
      await runWithContext(system, () =>
        service.restoreHidden('dill', new Date(Date.now() + 5000)),
      ),
    ).toBe(true);
  });

  it('the sweep puts back every good whose time is up, for the platform alone', async () => {
    const calls: string[] = [];
    const swept: Date[] = [];
    const service = new ProductsService({
      logger: silentLogger,
      events: {
        async publish() {
          calls.push('published');
        },
      } as never,
      stores: {} as never,
      cache: {
        async invalidateByTag(tag: string) {
          calls.push(`invalidate:${tag}`);
        },
      } as never,
      repository: {
        async restoreAllDue(now: Date) {
          swept.push(now);
          return { count: 3, storeIds: ['st1', 'st2'] };
        },
      } as never,
    });
    await expect(runWithContext(operator, () => service.restoreAllDue())).rejects.toThrow();
    expect(swept).toEqual([]);
    const now = new Date();
    expect(await runWithContext(system, () => service.restoreAllDue(now))).toBe(3);
    expect(swept).toEqual([now]);
    // Both stalls' cached shelves go; nobody is told «снова в наличии».
    expect(calls).toContain('invalidate:store:st1');
    expect(calls).toContain('invalidate:store:st2');
    expect(calls).not.toContain('published');
  });

  it('the restore job does nothing when it comes early', async () => {
    const restored: string[] = [];
    const job = restoreHiddenProductJob({
      logger: silentLogger,
      services: {
        products: {
          async restoreHidden(id: string) {
            restored.push(id);
            return true;
          },
        },
      },
    } as never);
    await job({
      tenantId: 't1',
      productId: 'dill',
      until: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(restored).toEqual([]);
    await job({ tenantId: 't1', productId: 'dill', until: new Date(Date.now() - 1).toISOString() });
    expect(restored).toEqual(['dill']);
  });
});
