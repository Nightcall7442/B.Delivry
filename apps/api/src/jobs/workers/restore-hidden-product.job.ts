/**
 * The hours a courier's «нет у продавца» took a good off sale are up: back on sale, unless the desk
 * set it by hand meanwhile. A run that comes early (an inline queue in dev) does nothing.
 */
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { Container } from '../../app/container.js';
import type { RestoreHiddenProductJob } from '../queues.js';

export function restoreHiddenProductJob(container: Container) {
  return async (payload: RestoreHiddenProductJob): Promise<void> => {
    if (Date.now() < new Date(payload.until).getTime()) return;
    const restored = await runWithContext(
      systemContext(payload.tenantId, `restore-hidden:${payload.productId}`, 'uz'),
      () => container.services.products.restoreHidden(payload.productId),
    );
    if (restored)
      container.logger.info({ productId: payload.productId }, 'hidden good back on sale');
  };
}
