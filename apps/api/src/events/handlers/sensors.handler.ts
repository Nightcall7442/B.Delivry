/**
 * The courier as the desk's eyes at the bazaar. Their weighing report (order.repriced) says two
 * things nobody had to type in:
 *   the stall ran out of something (a line not bought, or filled with a replacement) → it comes off
 *     sale for a few hours, so the next customers are not sold it; the desk sees it at once and may
 *     put it back by hand;
 *   a good was photographed on the scale → every «Покажите товар» waiting for it is answered.
 * What each does, and whether at all, is the tenant's automation policy.
 */
import { WS_EVENT } from '@bazar/types';
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { Logger } from '../../infrastructure/logger/index.js';
import type { JobQueue } from '../../infrastructure/redis/queue.js';
import type { RealtimePublisher } from '../../infrastructure/redis/realtime-events.js';
import { automationSensors } from '../../infrastructure/telemetry/metrics.js';
import { JOB, JOB_QUEUE, type RestoreHiddenProductJob } from '../../jobs/queues.js';
import type { AutomationService } from '../../modules/automation/index.js';
import type { LooksService } from '../../modules/looks/index.js';
import { ORDER_EVENT } from '../../modules/orders/domain/order.events.js';
import type { ProductsService } from '../../modules/products/service/products.service.js';
import { room } from '../../websocket/rooms.js';
import type { EventBus } from '../event-bus.js';

export interface SensorHandlerDeps {
  automation: AutomationService;
  products: ProductsService;
  looks: LooksService;
  queue: JobQueue;
  realtime: RealtimePublisher;
  logger: Logger;
}

export function registerSensorHandlers(events: EventBus, deps: SensorHandlerDeps): void {
  events.on(ORDER_EVENT.REPRICED, async (event) => {
    const { missing, replaced, photos, cityId, orderId } = event.payload;
    if (missing.length === 0 && replaced.length === 0 && photos.length === 0) return;
    await runWithContext(systemContext(event.tenantId, `sensors:${event.id}`, 'uz'), async () => {
      const sensors = await deps.automation.sensors();

      /**
       * Off sale, its restore queued, the city's desk told. A good already off on an earlier report
       * stays off for longer: it gets a restore for the new time, but the desk already heard of it.
       */
      const hideMissing = async (productId: string, until: Date): Promise<void> => {
        const hidden = await deps.products.hideAsMissing(productId, until);
        if (hidden === null) return;
        automationSensors.labels(hidden.extended ? 'hidden_longer' : 'hidden').inc();
        const payload: RestoreHiddenProductJob = {
          tenantId: event.tenantId,
          productId,
          until: until.toISOString(),
        };
        await deps.queue.enqueue(
          JOB_QUEUE[JOB.RESTORE_HIDDEN_PRODUCT],
          JOB.RESTORE_HIDDEN_PRODUCT,
          payload,
          {
            // One restore per time: a later report moves the time on and queues its own, and the
            // earlier one finds the good not due yet and leaves it. A job lost here is the minute
            // sweep's (`restoreAllDue`) to make up for.
            jobId: `restore-hidden:${productId}:${until.getTime()}`,
            delayMs: until.getTime() - Date.now(),
          },
        );
        if (hidden.extended) return;
        await deps.realtime.emit(room.operator(cityId), WS_EVENT.OPERATOR_ATTENTION, {
          kind: 'product.hidden',
          productId,
          storeId: hidden.storeId,
          cityId,
          name: hidden.name['ru'] ?? Object.values(hidden.name)[0] ?? '',
          until: until.toISOString(),
        });
        deps.logger.info({ productId, orderId, until }, 'good off sale on a courier report');
      };

      // Each good and each photo on its own: one that fails (a lost row, a queue or socket hiccup)
      // is logged and skipped, and the rest of the report still counts.
      if (sensors.hideMissingHours !== null) {
        const until = new Date(Date.now() + sensors.hideMissingHours * 3_600_000);
        // A line filled with a replacement is a good the stall did not have, as much as a line not
        // bought at all.
        const out = [...missing.flatMap((line) => line.productId ?? []), ...replaced];
        for (const productId of new Set(out)) {
          try {
            await hideMissing(productId, until);
          } catch (error) {
            deps.logger.error(
              { err: error, productId, orderId },
              'good not taken off sale on a courier report',
            );
          }
        }
      }

      for (const photo of photos) {
        try {
          const answered = await deps.looks.answerFromScale(photo.productId, photo.url);
          if (answered > 0) automationSensors.labels('scale_answer').inc(answered);
        } catch (error) {
          deps.logger.error(
            { err: error, productId: photo.productId, orderId },
            '«Покажите товар» not answered from a scale photo',
          );
        }
      }
    });
  });
}
