/**
 * Aggregate analytics snapshots.
 */
import type { Container } from '../../app/container.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import { systemContext } from '../../common/types/request-context.js';
import type { AnalyticsSnapshotJob } from '../queues.js';
import { reportDay } from '../report-day.js';

/**
 * Runs after midnight local time and drops the cached dashboards, so the first
 * operator in the morning sees yesterday closed out rather than a stale
 * five-minute-old report. The day it closes is worked out when it runs, as the
 * daily reports' is (`reportDay`).
 */
export function analyticsSnapshotJob(container: Container) {
  return async (payload: AnalyticsSnapshotJob): Promise<void> => {
    const { day } = reportDay(payload.date);
    const context = systemContext(payload.tenantId, `job:analytics:${day}`, 'uz');

    await runWithContext(context, async () => {
      await container.services.analytics.invalidate();
      container.logger.info({ date: day }, 'analytics caches refreshed');
    });
  };
}
