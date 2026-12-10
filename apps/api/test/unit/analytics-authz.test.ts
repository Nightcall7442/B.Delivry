/**
 * The bazaar's numbers are the desk's: whoever may read every order (`order:read_any`) on top of
 * `analytics:read`. Vendors no longer run their stalls, so the vendor role reads nothing here —
 * not the dashboard, not a stall's takings, not even what was searched for inside their own stall.
 */
import { effectivePermissions } from '@bazar/auth';
import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { MemoryCache } from '../../src/infrastructure/redis/cache.js';
import { AnalyticsRepository } from '../../src/modules/analytics/repository/analytics.repository.js';
import { AnalyticsService } from '../../src/modules/analytics/service/analytics.service.js';
import type { AnalyticsQuery } from '../../src/modules/analytics/types/index.js';

const STALL_VENDOR = 'vendor-stall';

const as = (roles: string[], ids: Record<string, string> = {}) =>
  ({
    ...systemContext('t1', 'r1', 'ru'),
    system: undefined,
    user: {
      id: `user-${roles.join('-')}`,
      tenantId: 't1',
      roles,
      permissions: effectivePermissions(roles as never),
      ...ids,
    },
  }) as never;

const asAdmin = as(['ADMIN']);
const asOperator = as(['OPERATOR']);
/** A stall's vendor: the role carries no permissions now, the desk runs the stall. */
const asStallVendor = as(['VENDOR']);
/** A vendor who also shops at the bazaar. */
const asVendorShopper = as(['VENDOR', 'CUSTOMER'], { customerId: 'cust-2' });
const asCustomer = as(['CUSTOMER'], { customerId: 'cust-1' });
const asJob = systemContext('t1', 'job:reports', 'uz');

function service() {
  const seen = {
    totals: [] as AnalyticsQuery[],
    series: [] as AnalyticsQuery[],
    topStores: 0,
    couriers: 0,
    dashboard: 0,
    demand: [] as (string | undefined)[],
  };
  const stores: Record<string, { vendorId: string; tenantId: string }> = {
    'st-stall': { vendorId: STALL_VENDOR, tenantId: 't1' },
    'st-other': { vendorId: 'vendor-other', tenantId: 't1' },
  };
  const repository = {
    async salesTotals(query: AnalyticsQuery) {
      seen.totals.push(query);
      return { orders: 0, revenue: 0, subtotal: 0, deliveryFees: 0, discounts: 0, byStatus: {} };
    },
    async series(query: AnalyticsQuery) {
      seen.series.push(query);
      return [];
    },
    async topStores() {
      seen.topStores += 1;
      return [];
    },
    async courierPerformance() {
      seen.couriers += 1;
      return [];
    },
    async dashboard() {
      seen.dashboard += 1;
      return {
        ordersToday: 0,
        ordersActive: 0,
        revenueToday: 0,
        failedToday: 0,
        couriersOnline: 0,
        storesOpen: 0,
        medianDeliverySeconds: null,
      };
    },
    async demand(_tenantId: string, _since: Date, storeId: string | undefined) {
      seen.demand.push(storeId);
      return { top: [], unmet: [] };
    },
    async storeOwner(id: string) {
      return stores[id] ?? null;
    },
  };
  const svc = new AnalyticsService({
    repository,
    cache: new MemoryCache(),
    logger: { error() {}, warn() {}, info() {}, debug() {} },
    events: { async publish() {} },
  } as never);
  return { svc, seen };
}

describe('the numbers of the whole bazaar', () => {
  it('are the desk’s: the dashboard, the top stores and the couriers', async () => {
    for (const who of [asAdmin, asOperator]) {
      const { svc, seen } = service();
      await runWithContext(who, () => svc.dashboard());
      await runWithContext(who, () => svc.topStores({}));
      await runWithContext(who, () => svc.courierPerformance({}));
      expect(seen).toMatchObject({ dashboard: 1, topStores: 1, couriers: 1 });
    }
  });

  it('are refused to a vendor, a vendor who also shops, and a customer', async () => {
    for (const who of [asStallVendor, asVendorShopper, asCustomer]) {
      const { svc, seen } = service();
      await expect(runWithContext(who, () => svc.dashboard())).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(runWithContext(who, () => svc.topStores({}))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(runWithContext(who, () => svc.courierPerformance({}))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(seen).toMatchObject({ dashboard: 0, topStores: 0, couriers: 0 });
    }
  });

  it('are still computed for the nightly job, which acts as the platform', async () => {
    const { svc, seen } = service();
    await runWithContext(asJob, () => svc.courierPerformance({}));
    expect(seen.couriers).toBe(1);
  });
});

describe('a sales report', () => {
  it('is refused to a vendor, a vendor who also shops, and a customer', async () => {
    for (const who of [asStallVendor, asVendorShopper, asCustomer]) {
      const { svc, seen } = service();
      await expect(
        runWithContext(who, () => svc.sales({ storeId: 'st-stall' })),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(seen.totals).toEqual([]);
      expect(seen.series).toEqual([]);
    }
  });

  it('covers the whole bazaar, or the stall or vendor it is asked for, for the desk', async () => {
    for (const who of [asAdmin, asOperator]) {
      const { svc, seen } = service();
      await runWithContext(who, () => svc.sales({}));
      await runWithContext(who, () => svc.sales({ storeId: 'st-other' }));
      await runWithContext(who, () => svc.sales({ vendorId: STALL_VENDOR }));
      expect(seen.totals.map((query) => query.vendorId)).toEqual([
        undefined,
        undefined,
        STALL_VENDOR,
      ]);
      expect(seen.totals[1]?.storeId).toBe('st-other');
    }
  });

  it('is still generated for the nightly job, unscoped', async () => {
    const { svc, seen } = service();
    await runWithContext(asJob, () => svc.sales({}));
    expect(seen.totals).toHaveLength(1);
    expect(seen.totals[0]?.vendorId).toBeUndefined();
  });
});

describe('what people searched for', () => {
  it('across the bazaar and inside one stall is the desk’s', async () => {
    for (const who of [asAdmin, asOperator]) {
      const { svc, seen } = service();
      await runWithContext(who, () => svc.demand({ days: 30 }));
      await runWithContext(who, () => svc.demand({ days: 30, storeId: 'st-stall' }));
      expect(seen.demand).toEqual([undefined, 'st-stall']);
    }
  });

  it('is refused to a vendor, even for their own stall, and to a customer', async () => {
    for (const who of [asStallVendor, asVendorShopper, asCustomer]) {
      const { svc, seen } = service();
      await expect(runWithContext(who, () => svc.demand({ days: 30 }))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(
        runWithContext(who, () => svc.demand({ days: 30, storeId: 'st-stall' })),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(seen.demand).toEqual([]);
    }
  });
});

describe('the sales chart', () => {
  /** A Prisma stand-in that keeps the raw query: tagged template (old) or Prisma.sql (new). */
  function raw() {
    const captured: { text: string; values: unknown[] }[] = [];
    const prisma = {
      async $queryRaw(
        first: TemplateStringsArray | { sql: string; values: unknown[] },
        ...rest: unknown[]
      ) {
        captured.push(
          Array.isArray(first)
            ? { text: (first as TemplateStringsArray).join('?'), values: rest }
            : {
                text: (first as { sql: string }).sql,
                values: (first as { values: unknown[] }).values,
              },
        );
        return [];
      },
    };
    return { repository: new AnalyticsRepository(prisma as never), captured };
  }
  const from = new Date('2026-09-01T00:00:00Z');
  const to = new Date('2026-09-30T00:00:00Z');

  it('is narrowed to one vendor’s stalls like the totals are, when the desk asks', async () => {
    const { repository, captured } = raw();
    await runWithContext(asAdmin, () =>
      repository.series({ from, to, vendorId: STALL_VENDOR }, 'day'),
    );
    expect(captured[0]?.values).toContain(STALL_VENDOR);
    expect(captured[0]?.text).toContain('"vendorId"');
  });

  it('honours the store and city filters too', async () => {
    const { repository, captured } = raw();
    await runWithContext(asAdmin, () =>
      repository.series({ from, to, storeId: 'st-stall', cityId: 'city-1' }, 'week'),
    );
    expect(captured[0]?.values).toEqual(['week', 't1', from, to, 'city-1', 'st-stall']);
  });

  it('is the tenant’s whole bazaar when nothing narrows it', async () => {
    const { repository, captured } = raw();
    await runWithContext(asAdmin, () => repository.series({ from, to }, 'day'));
    expect(captured[0]?.values).toEqual(['day', 't1', from, to]);
  });
});
