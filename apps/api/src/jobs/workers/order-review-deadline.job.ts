/**
 * An order's time with the desk ran out. The autopilot looks again (it may have been answered in
 * the meantime) and either alerts the whole desk or, where the tenant prefers an honest no to a
 * long wait, cancels — the customer is told and any money held goes back.
 */
import { ConflictError, InvalidStateTransitionError } from '../../common/errors/domain.errors.js';
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { Container } from '../../app/container.js';
import type { OrderReviewDeadlineJob } from '../queues.js';

/** Stored on the order and shown to the customer beside the cancellation. */
export const UNANSWERED_REASON = 'Не успели подтвердить заказ вовремя';

export function orderReviewDeadlineJob(container: Container) {
  return async (payload: OrderReviewDeadlineJob): Promise<void> => {
    await runWithContext(
      systemContext(payload.tenantId, `review-deadline:${payload.orderId}`, 'uz'),
      async () => {
        const { automation, orders } = container.services;
        const outcome = await automation.onDeadline(payload.orderId, new Date(payload.dueAt));
        if (outcome !== 'cancel') return;
        try {
          await orders.cancelBySystem(payload.orderId, UNANSWERED_REASON);
          container.logger.warn({ orderId: payload.orderId }, 'unanswered order cancelled');
        } catch (error) {
          // Someone on the desk answered in the last second: their call stands, nothing to retry.
          if (error instanceof ConflictError || error instanceof InvalidStateTransitionError)
            return;
          throw error;
        }
      },
    );
  };
}
