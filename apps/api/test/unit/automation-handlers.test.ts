/**
 * The autopilot's ears: a person's confirm or the desk's cancel is set beside the machine's
 * verdict (who moved it is the service's question); how an order the machine confirmed ended —
 * delivered, cancelled or failed — is passed on too; money arriving is no second look; and the
 * deadline job hands the order to the autopilot.
 */
import { describe, expect, it } from 'vitest';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerAutomationHandlers } from '../../src/events/handlers/automation.handler.js';
import { orderReviewDeadlineJob } from '../../src/jobs/workers/order-review-deadline.job.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';
import { PAYMENT_EVENT } from '../../src/modules/payments/domain/payment.events.js';
import { getContext, runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { silentLogger } from '../support/index.js';

const ref = { orderId: 'o1', number: 'B-1', customerId: 'c1', storeId: 's1', cityId: 'x' };

function setup() {
  const events = new InProcessEventBus(silentLogger);
  const calls: unknown[][] = [];
  registerAutomationHandlers(events, {
    automation: {
      async decideOrder(...args: unknown[]) {
        calls.push(['decide', ...args]);
        return true;
      },
      async recordMove(...args: unknown[]) {
        calls.push(['human', ...args]);
      },
      async recordOutcome(...args: unknown[]) {
        calls.push(['outcome', ...args]);
      },
    } as never,
  });
  // Events are made inside the tenant's context, as the services make them.
  const publish = (make: () => unknown) =>
    runWithContext(systemContext('t1', 'r', 'ru'), () => events.publish(make() as never));
  return { calls, publish };
}

describe('automation handlers', () => {
  it('takes no second look when money arrives: the order was decided when placed', async () => {
    const { calls, publish } = setup();
    await publish(() => createEvent(PAYMENT_EVENT.AUTHORIZED, { orderId: 'o1' } as never));
    await publish(() => createEvent(PAYMENT_EVENT.CAPTURED, { orderId: 'o1' } as never));
    expect(calls).toEqual([]);
  });

  it('passes moves out of «waiting» on, and how a confirmed order ended', async () => {
    const { calls, publish } = setup();
    const moved = (from: string, to: string, actorId: string | null) =>
      createEvent(ORDER_EVENT.STATUS_CHANGED, {
        ...ref,
        from,
        to,
        actorId,
        comment: null,
      } as never);
    // A waiting order moving elsewhere is no verdict, nor is an order on its way.
    await publish(() => moved('PENDING', 'SEARCHING_COURIER', 'desk-user'));
    await publish(() => moved('CONFIRMED', 'SEARCHING_COURIER', null));
    expect(calls).toEqual([]);
    // Whoever moved it is the service's question (the platform and the customer are not verdicts).
    await publish(() => moved('PENDING', 'CONFIRMED', 'desk-user'));
    await publish(() => moved('PENDING', 'CANCELLED', null));
    // Later: an order cancelled after confirming, or delivered — whether the machine confirmed it
    // is the service's question.
    await publish(() => moved('COURIER_ASSIGNED', 'CANCELLED', 'desk-user'));
    await publish(() => moved('DELIVERING', 'DELIVERED', 'courier-user'));
    // A failed trip ends the order as badly as a desk cancel.
    await publish(() => moved('PICKING_UP', 'FAILED', 'courier-user'));
    expect(calls).toEqual([
      ['human', 'o1', 'confirm', 'desk-user'],
      ['human', 'o1', 'cancel', null],
      ['outcome', 'o1', 'cancel', 'desk-user'],
      ['outcome', 'o1', 'confirm', 'courier-user'],
      ['outcome', 'o1', 'cancel', 'courier-user'],
    ]);
  });
});

describe('the deadline job', () => {
  it('hands the order to the autopilot, in the platform’s name', async () => {
    const seen: unknown[] = [];
    const handler = orderReviewDeadlineJob({
      logger: silentLogger,
      services: {
        automation: {
          async onDeadline(orderId: string) {
            seen.push(orderId, getContext()?.system);
            return 'cancelled';
          },
        },
      },
    } as never);
    await handler({ tenantId: 't1', orderId: 'o1' });
    expect(seen).toEqual(['o1', true]);
  });
});
