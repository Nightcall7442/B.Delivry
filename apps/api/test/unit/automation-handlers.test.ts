/**
 * The autopilot's ears: held money for a waiting order lets it decide again and, if its rules pass,
 * confirm — losing the race to a person is fine; a person's confirm or the desk's cancel is set
 * beside the machine's verdict, a customer's own cancel and the machine's own confirm are not; and
 * the deadline job cancels only when the policy says so, quietly when someone answered meanwhile.
 */
import { describe, expect, it } from 'vitest';
import { ConflictError } from '../../src/common/errors/index.js';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerAutomationHandlers } from '../../src/events/handlers/automation.handler.js';
import { orderReviewDeadlineJob } from '../../src/jobs/workers/order-review-deadline.job.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';
import { PAYMENT_EVENT } from '../../src/modules/payments/domain/payment.events.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';

const logger = { error() {}, warn() {}, info() {}, debug() {} };
const ref = { orderId: 'o1', number: 'B-1', customerId: 'c1', storeId: 's1', cityId: 'x' };

function setup(decides: boolean, confirmFails = false) {
  const events = new InProcessEventBus(logger as never);
  const calls: unknown[][] = [];
  registerAutomationHandlers(events, {
    automation: {
      async decideOrder(...args: unknown[]) {
        calls.push(['decide', ...args]);
        return decides;
      },
      async recordMove(...args: unknown[]) {
        calls.push(['human', ...args]);
      },
    } as never,
    orders: {
      async confirm(...args: unknown[]) {
        calls.push(['confirm', ...args]);
        if (confirmFails) throw new ConflictError('moved');
      },
    } as never,
    logger: logger as never,
  });
  // Events are made inside the tenant's context, as the services make them.
  const publish = (make: () => unknown) =>
    runWithContext(systemContext('t1', 'r', 'ru'), () => events.publish(make() as never));
  return { calls, publish };
}

describe('automation handlers', () => {
  it('decides again on held money and confirms what passes', async () => {
    const { calls, publish } = setup(true);
    await publish(() => createEvent(PAYMENT_EVENT.AUTHORIZED, { orderId: 'o1' } as never));
    expect(calls).toEqual([
      ['decide', 'o1', 'AUTHORIZED'],
      ['confirm', 'o1', true],
    ]);
  });

  it('does not confirm what the rules leave to a person, nor money with no order', async () => {
    const { calls, publish } = setup(false);
    await publish(() => createEvent(PAYMENT_EVENT.CAPTURED, { orderId: 'o1' } as never));
    await publish(() => createEvent(PAYMENT_EVENT.CAPTURED, { orderId: null } as never));
    expect(calls).toEqual([['decide', 'o1', 'CAPTURED']]);
  });

  it('takes losing the race to a person calmly', async () => {
    const { calls, publish } = setup(true, true);
    await expect(
      publish(() => createEvent(PAYMENT_EVENT.AUTHORIZED, { orderId: 'o1' } as never)),
    ).resolves.toBeUndefined();
    expect(calls.at(-1)).toEqual(['confirm', 'o1', true]);
  });

  it('passes every move out of «waiting» on, with who made it, and nothing else', async () => {
    const { calls, publish } = setup(false);
    const moved = (from: string, to: string, actorId: string | null) =>
      createEvent(ORDER_EVENT.STATUS_CHANGED, {
        ...ref,
        from,
        to,
        actorId,
        comment: null,
      } as never);
    // Later moves answer a different question; a waiting order moving elsewhere is no verdict.
    await publish(() => moved('CONFIRMED', 'CANCELLED', 'desk-user'));
    await publish(() => moved('PENDING', 'SEARCHING_COURIER', 'desk-user'));
    expect(calls).toEqual([]);
    // Whoever moved it is the service's question (the platform and the customer are not verdicts).
    await publish(() => moved('PENDING', 'CONFIRMED', 'desk-user'));
    await publish(() => moved('PENDING', 'CANCELLED', null));
    expect(calls).toEqual([
      ['human', 'o1', 'confirm', 'desk-user'],
      ['human', 'o1', 'cancel', null],
    ]);
  });
});

describe('the deadline job', () => {
  const job = (outcome: string, cancel: () => Promise<void>) => {
    const cancelled: string[] = [];
    const handler = orderReviewDeadlineJob({
      logger,
      services: {
        automation: { onDeadline: async () => outcome },
        orders: {
          async cancelBySystem(orderId: string, reason: string) {
            cancelled.push(`${orderId}: ${reason}`);
            await cancel();
          },
        },
      },
    } as never);
    return {
      cancelled,
      run: () => handler({ tenantId: 't1', orderId: 'o1', dueAt: '2026-12-10T09:05:00Z' }),
    };
  };

  it('cancels only when the policy hands the order back', async () => {
    const escalated = job('escalated', async () => {});
    await escalated.run();
    expect(escalated.cancelled).toEqual([]);
    const cancel = job('cancel', async () => {});
    await cancel.run();
    expect(cancel.cancelled).toEqual(['o1: Не успели подтвердить заказ вовремя']);
  });

  it('lets a last-second answer from the desk stand', async () => {
    const raced = job('cancel', async () => {
      throw new ConflictError('moved');
    });
    await expect(raced.run()).resolves.toBeUndefined();
  });
});
