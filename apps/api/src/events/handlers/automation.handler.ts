/**
 * The autopilot's ears:
 *   the desk confirmed or declined a waiting order → set its call beside the machine's
 *   an order the autopilot confirmed itself was delivered, or cancelled by the desk, or failed →
 *   how it was
 * The only look, at placement, happens inside order creation, so the customer's own response
 * already carries a confirmed order. Money never brings a second look: every method is collected
 * after the order is confirmed.
 */
import { HUMAN_VERDICT, ORDER_STATUS, type HumanVerdict, type OrderStatus } from '@bazar/constants';
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { AutomationService } from '../../modules/automation/index.js';
import { ORDER_EVENT } from '../../modules/orders/domain/order.events.js';
import type { EventBus } from '../event-bus.js';

export interface AutomationHandlerDeps {
  automation: AutomationService;
}

/**
 * What a status change says about the machine's verdict. Out of «waiting»: the person's call —
 * confirmed, or declined. Later: how a confirmed order ended — delivered is a right confirm; a
 * cancel or a failure (the goods were not there, nobody took it at the door) is a false one,
 * whoever it was that ended it, except the customer changing their mind (the service checks who).
 */
export function verdictOf(from: OrderStatus, to: OrderStatus): HumanVerdict | null {
  if (from === ORDER_STATUS.PENDING) {
    if (to === ORDER_STATUS.CONFIRMED) return HUMAN_VERDICT.CONFIRM;
    return to === ORDER_STATUS.CANCELLED ? HUMAN_VERDICT.CANCEL : null;
  }
  if (to === ORDER_STATUS.DELIVERED) return HUMAN_VERDICT.CONFIRM;
  return to === ORDER_STATUS.CANCELLED || to === ORDER_STATUS.FAILED ? HUMAN_VERDICT.CANCEL : null;
}

export function registerAutomationHandlers(events: EventBus, deps: AutomationHandlerDeps): void {
  // A waiting order confirmed or cancelled: the desk's call is set beside the machine's, from any
  // path that moved it (buttons, the status override). Later, an order the autopilot confirmed
  // itself is judged by how it ended.
  events.on(ORDER_EVENT.STATUS_CHANGED, async (event) => {
    const { orderId, from, to, actorId } = event.payload;
    const verdict = verdictOf(from, to);
    if (verdict === null) return;
    await runWithContext(systemContext(event.tenantId, `human:${event.id}`, 'uz'), () =>
      from === ORDER_STATUS.PENDING
        ? deps.automation.recordMove(orderId, verdict, actorId)
        : deps.automation.recordOutcome(orderId, verdict, actorId),
    );
  });
}
