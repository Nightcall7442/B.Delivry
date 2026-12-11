/**
 * The autopilot's ears:
 *   the money for a waiting order arrived → decide it again (it may confirm itself now)
 *   the desk confirmed or declined a waiting order → set its call beside the machine's
 *   an order the autopilot confirmed itself was delivered, or cancelled by the desk → how it was
 * The first look, at placement, happens inside order creation, so the customer's own response
 * already carries a confirmed order.
 */
import { HUMAN_VERDICT, ORDER_STATUS, PAYMENT_STATUS, type PaymentStatus } from '@bazar/constants';
import { isLostRace } from '../../common/errors/index.js';
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { Logger } from '../../infrastructure/logger/index.js';
import type { AutomationService } from '../../modules/automation/index.js';
import { ORDER_EVENT } from '../../modules/orders/domain/order.events.js';
import type { OrdersService } from '../../modules/orders/service/orders.service.js';
import { PAYMENT_EVENT } from '../../modules/payments/domain/payment.events.js';
import type { EventBus } from '../event-bus.js';

export interface AutomationHandlerDeps {
  automation: AutomationService;
  orders: OrdersService;
  logger: Logger;
}

export function registerAutomationHandlers(events: EventBus, deps: AutomationHandlerDeps): void {
  const onPaid =
    (status: PaymentStatus) =>
    async (event: { tenantId: string; id: string; payload: { orderId: string | null } }) => {
      const { orderId } = event.payload;
      if (orderId === null) return;
      await runWithContext(
        systemContext(event.tenantId, `autopilot:${event.id}`, 'uz'),
        async () => {
          if (!(await deps.automation.decideOrder(orderId, status))) return;
          try {
            await deps.orders.confirm(orderId, true);
          } catch (error) {
            // A person (or a second payment event) got there first: the order moved on, which is
            // what the autopilot wanted anyway.
            if (isLostRace(error)) {
              deps.logger.info({ orderId }, 'autopilot confirm lost the race; order already moved');
              return;
            }
            throw error;
          }
        },
      );
    };
  events.on(PAYMENT_EVENT.AUTHORIZED, onPaid(PAYMENT_STATUS.AUTHORIZED));
  events.on(PAYMENT_EVENT.CAPTURED, onPaid(PAYMENT_STATUS.CAPTURED));

  // A waiting order confirmed or cancelled: the desk's call is set beside the machine's, from any
  // path that moved it (buttons, the status override). Later, an order the autopilot confirmed
  // itself is judged by how it ended: delivered, or cancelled by the desk.
  events.on(ORDER_EVENT.STATUS_CHANGED, async (event) => {
    const { orderId, from, to, actorId } = event.payload;
    const waiting = from === ORDER_STATUS.PENDING;
    const verdict =
      to === ORDER_STATUS.CANCELLED
        ? HUMAN_VERDICT.CANCEL
        : to === (waiting ? ORDER_STATUS.CONFIRMED : ORDER_STATUS.DELIVERED)
          ? HUMAN_VERDICT.CONFIRM
          : null;
    if (verdict === null) return;
    await runWithContext(systemContext(event.tenantId, `human:${event.id}`, 'uz'), () =>
      waiting
        ? deps.automation.recordMove(orderId, verdict, actorId)
        : deps.automation.recordOutcome(orderId, verdict, actorId),
    );
  });
}
