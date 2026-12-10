/**
 * Every minute, the autopilot's net under its own delayed jobs. A delayed job can be lost (Redis
 * restarted, a failed enqueue after the write) or run early (an inline queue in dev); without this
 * an order would wait past its deadline unseen, a good would stay off sale for good, and a courier
 * would wait on a question the clock never answered. Each part runs on its own: one failing does
 * not stop the others.
 */
import { ConflictError, InvalidStateTransitionError } from '../../common/errors/domain.errors.js';
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { Container } from '../../app/container.js';
import type { AutopilotSweepJob } from '../queues.js';
import { UNANSWERED_REASON } from './order-review-deadline.job.js';

export function autopilotSweepJob(container: Container) {
  return async (payload: AutopilotSweepJob): Promise<void> => {
    const { automation, orders, products, substitutions } = container.services;
    const { logger } = container;
    await runWithContext(
      systemContext(payload.tenantId, `autopilot-sweep:${Date.now()}`, 'uz'),
      async () => {
        const part = async (name: string, work: () => Promise<unknown>) => {
          try {
            await work();
          } catch (error) {
            logger.error({ err: error, part: name }, 'autopilot sweep part failed');
          }
        };

        await part('deadlines', async () => {
          for (const orderId of await automation.sweepDeadlines()) {
            try {
              await orders.cancelBySystem(orderId, UNANSWERED_REASON);
            } catch (error) {
              // The desk answered meanwhile: their call stands.
              if (error instanceof ConflictError || error instanceof InvalidStateTransitionError) {
                continue;
              }
              logger.error({ err: error, orderId }, 'overdue order not cancelled');
            }
          }
        });
        await part('substitutions', () => substitutions.settleAllOverdue());
        await part('hidden goods', async () => {
          const restored = await products.restoreAllDue();
          if (restored > 0) logger.info({ restored }, 'hidden goods back on sale');
        });
      },
    );
  };
}
