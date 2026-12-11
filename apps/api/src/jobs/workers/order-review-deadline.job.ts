/**
 * An order's time with the desk ran out. The autopilot looks again (it may have been answered in
 * the meantime) and either alerts the whole desk or, where the tenant prefers an honest no to a
 * long wait, cancels — the customer is told and any money held goes back.
 */
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { Container } from '../../app/container.js';
import type { OrderReviewDeadlineJob } from '../queues.js';

export function orderReviewDeadlineJob(container: Container) {
  return async (payload: OrderReviewDeadlineJob): Promise<void> => {
    await runWithContext(
      systemContext(payload.tenantId, `review-deadline:${payload.orderId}`, 'uz'),
      () => container.services.automation.onDeadline(payload.orderId),
    );
  };
}
