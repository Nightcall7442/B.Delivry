/**
 * Generate scheduled reports (daily vendor/courier statements).
 */
import type { Container } from '../../app/container.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import { systemContext } from '../../common/types/request-context.js';
import type { DailyReportsJob } from '../queues.js';
import { reportDay } from '../report-day.js';

/**
 * Daily statements: what each vendor is owed and what each courier earned, over one whole Tashkent
 * day — the one that just ended, unless a run by hand names another (`reportDay`). Computed rather
 * than stored, so a statement always reflects the current state of the orders it covers.
 */
export function dailyReportsJob(container: Container) {
  return async (payload: DailyReportsJob): Promise<void> => {
    const { day, from, to } = reportDay(payload.date);
    const context = systemContext(payload.tenantId, `job:reports:${day}`, 'uz');

    await runWithContext(context, async () => {
      const sales = await container.services.analytics.sales({ from, to });
      const couriers = await container.services.analytics.courierPerformance({ from, to });

      container.logger.info(
        {
          date: day,
          orders: sales.orders,
          revenue: sales.revenue,
          couriers: couriers.length,
        },
        'daily report generated',
      );
    });
  };
}
