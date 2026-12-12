/**
 * An order that never reached the door gives its coupon back. Redeeming takes a use the moment the
 * order is placed; without this a cancelled or failed order burnt the customer's code (and the
 * campaign's limit) for goods nobody bought.
 */
import { ORDER_STATUS } from '@bazar/constants';
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import { ORDER_EVENT } from '../../modules/orders/domain/order.events.js';
import type { PromotionsService } from '../../modules/promotions/service/promotions.service.js';
import type { EventBus } from '../event-bus.js';

export interface CouponReleaseDeps {
  promotions: Pick<PromotionsService, 'release'>;
}

export function registerCouponReleaseHandlers(events: EventBus, deps: CouponReleaseDeps): void {
  // The status change, not `order.cancelled`: a failed trip publishes no event of its own. Both are
  // final, so the coupon cannot be needed again; a repeated event finds nothing left to release.
  events.on(ORDER_EVENT.STATUS_CHANGED, async (event) => {
    const { to, orderId } = event.payload;
    if (to !== ORDER_STATUS.CANCELLED && to !== ORDER_STATUS.FAILED) return;
    await runWithContext(systemContext(event.tenantId, `coupon:${event.id}`, 'uz'), () =>
      deps.promotions.release(orderId),
    );
  });
}
