/**
 * A substitution question's time is up: the desk's fallback stands, unless the customer or the desk
 * answered meanwhile. A run that comes early (an inline queue in dev) does nothing; the minute sweep
 * comes back for it.
 */
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import type { Container } from '../../app/container.js';
import type { SettleSubstitutionJob } from '../queues.js';

export function settleSubstitutionJob(container: Container) {
  return async (payload: SettleSubstitutionJob): Promise<void> => {
    if (Date.now() < new Date(payload.dueAt).getTime()) return;
    await runWithContext(
      systemContext(payload.tenantId, `substitution:${payload.askId}`, 'uz'),
      () => container.services.substitutions.settleDue(payload.askId),
    );
  };
}
