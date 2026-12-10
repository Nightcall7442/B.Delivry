/**
 * Stalls are run by the desk: the card, the hours, the morning's arrivals, the report, opening and
 * closing a stall are the operators' and admins' (store:write and the desk marker together). A
 * vendor is who the stall pays out to and works nothing in the system, so the VENDOR role is refused
 * everywhere, whatever it asks for. Who may do what follows the roles, through the real `can()`.
 */
import { effectivePermissions } from '@bazar/auth';
import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { StoresService } from '../../src/modules/stores/service/stores.service.js';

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
const asCustomer = as(['CUSTOMER'], { customerId: 'cust-1' });
/** The stall's own vendor: the role grants nothing, and no vendor profile rides on the token. */
const asVendor = as(['VENDOR']);

function service(status: string = 'ACTIVE', extra: Record<string, unknown> = {}) {
  const updates: Record<string, unknown>[] = [];
  const schedules: unknown[] = [];
  const removed: string[] = [];
  const created: Record<string, unknown>[] = [];
  const reads = { products: 0, orders: 0 };
  const enqueued: unknown[] = [];
  const store = {
    id: 'st1',
    tenantId: 't1',
    vendorId: STALL_VENDOR,
    name: { ru: 'Лавка' },
    status,
    tags: [] as string[],
    chainSlug: null as string | null,
    promotedUntil: null,
    schedule: [],
    ...extra,
  };
  const svc = new StoresService({
    repository: {
      async findById() {
        return store;
      },
      async update(_id: string, data: Record<string, unknown>) {
        updates.push(data);
        return { ...store, ...data };
      },
      async replaceSchedule(_id: string, entries: unknown) {
        schedules.push(entries);
      },
      async softDelete(id: string) {
        removed.push(id);
      },
      async create(data: Record<string, unknown>) {
        created.push(data);
        return { ...store, ...data };
      },
    },
    prisma: {
      product: {
        async findMany() {
          reads.products += 1;
          return [{ id: 'p1', name: { ru: 'Яблоки' } }];
        },
        async updateMany() {
          return { count: 1 };
        },
      },
      order: {
        async findMany() {
          reads.orders += 1;
          return [];
        },
      },
    },
    queue: {
      async enqueue(...args: unknown[]) {
        enqueued.push(args);
      },
    },
    logger: { error() {}, warn() {}, info() {}, debug() {} },
    events: { async publish() {} },
  } as never);
  return { svc, updates, schedules, removed, created, reads, enqueued };
}

describe('editing a stall', () => {
  it('lets the desk change what the card holds, hours included', async () => {
    for (const who of [asOperator, asAdmin]) {
      const { svc, updates, schedules } = service();
      await runWithContext(who, () =>
        svc.update('st1', {
          name: { ru: 'Новая лавка' },
          description: { ru: 'Свежее каждый день' },
          minOrder: 50_000,
          freeDeliveryThreshold: 300_000,
          preparationMinutes: 20,
          logoUrl: 'https://cdn.example/logo.png',
          counterPhotoUrl: 'https://cdn.example/counter.jpg',
          ownerName: 'Акмал',
          ownerSince: 2004,
          tags: ['halal'],
          schedule: [{ weekday: 1, opensAt: 360, closesAt: 1080, closed: false }],
        }),
      );
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({
        minOrder: 50_000,
        freeDeliveryThreshold: 300_000,
        tags: ['halal'],
      });
      expect(schedules).toHaveLength(1);
    }
  });

  it('lets the desk moderate any stall: approve, suspend, close, reopen, join a chain', async () => {
    const approval = service('PENDING_REVIEW');
    await runWithContext(asAdmin, () =>
      approval.svc.update('st1', { status: 'ACTIVE', tags: ['halal'], chainSlug: 'korzinka' }),
    );
    expect(approval.updates[0]).toMatchObject({
      status: 'ACTIVE',
      tags: ['halal'],
      chainSlug: 'korzinka',
    });

    const suspension = service('ACTIVE');
    await runWithContext(asAdmin, () => suspension.svc.update('st1', { status: 'SUSPENDED' }));
    expect(suspension.updates[0]).toMatchObject({ status: 'SUSPENDED' });

    const closing = service('ACTIVE');
    await runWithContext(asOperator, () => closing.svc.update('st1', { status: 'CLOSED' }));
    expect(closing.updates[0]).toMatchObject({ status: 'CLOSED' });

    const reopening = service('CLOSED');
    await runWithContext(asOperator, () => reopening.svc.update('st1', { status: 'ACTIVE' }));
    expect(reopening.updates[0]).toMatchObject({ status: 'ACTIVE' });
  });

  it('is refused to the stall’s own vendor and to a customer, whatever they send', async () => {
    for (const who of [asVendor, asCustomer]) {
      for (const input of [
        { name: { ru: 'Чужая' } },
        { status: 'CLOSED' },
        { status: 'ACTIVE' },
        { tags: ['halal'] },
        { chainSlug: 'korzinka' },
      ]) {
        const { svc, updates } = service();
        await expect(runWithContext(who, () => svc.update('st1', input))).rejects.toBeInstanceOf(
          ForbiddenError,
        );
        expect(updates).toEqual([]);
      }
    }
  });
});

describe('the hours, opening and removing a stall', () => {
  const week = [{ weekday: 1, opensAt: 360, closesAt: 1080, closed: false }];

  it('are the desk’s', async () => {
    const hours = service();
    await runWithContext(asOperator, () => hours.svc.setSchedule('st1', week as never));
    expect(hours.schedules).toHaveLength(1);

    const gone = service();
    await runWithContext(asAdmin, () => gone.svc.remove('st1'));
    expect(gone.removed).toEqual(['st1']);
  });

  it('are refused to the vendor and to a customer', async () => {
    for (const who of [asVendor, asCustomer]) {
      const { svc, schedules, removed, created } = service();
      await expect(
        runWithContext(who, () => svc.setSchedule('st1', week as never)),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(runWithContext(who, () => svc.remove('st1'))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(
        runWithContext(who, () =>
          svc.create({
            vendorId: STALL_VENDOR,
            name: { ru: 'Своя лавка' },
            type: 'BAZAAR_STALL',
            cityId: 'c1',
          } as never),
        ),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(schedules).toEqual([]);
      expect(removed).toEqual([]);
      expect(created).toEqual([]);
    }
  });
});

describe('ticking off the morning’s arrivals', () => {
  const arrivals = { productIds: ['p1'], announce: false };

  it('is the desk’s', async () => {
    for (const who of [asOperator, asAdmin]) {
      const { svc, reads } = service();
      await runWithContext(who, () => svc.markArrivals('st1', arrivals));
      expect(reads.products).toBe(1);
    }
  });

  it('is refused to the stall’s vendor and to a customer', async () => {
    for (const who of [asVendor, asCustomer]) {
      const { svc, reads, enqueued } = service();
      await expect(
        runWithContext(who, () => svc.markArrivals('st1', { ...arrivals, announce: true })),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(reads.products).toBe(0);
      expect(enqueued).toEqual([]);
    }
  });
});

describe('the stall’s report', () => {
  it('is the desk’s', async () => {
    for (const who of [asOperator, asAdmin]) {
      const { svc, reads } = service();
      await runWithContext(who, () => svc.report('st1'));
      expect(reads.orders).toBe(1);
    }
  });

  it('is refused to the stall’s vendor and to a customer', async () => {
    for (const who of [asVendor, asCustomer]) {
      const { svc, reads } = service();
      await expect(runWithContext(who, () => svc.report('st1'))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(reads.orders).toBe(0);
    }
  });
});

describe('a stall of another tenant', () => {
  it('is refused to the desk too, should a lookup ever hand one back', async () => {
    const week = [{ weekday: 1, opensAt: 360, closesAt: 1080, closed: false }];
    for (const who of [asOperator, asAdmin]) {
      const { svc, updates, schedules, removed, reads } = service('ACTIVE', { tenantId: 't2' });
      const attempts: (() => Promise<unknown>)[] = [
        () => svc.update('st1', { name: { ru: 'Чужая' } }),
        () => svc.setSchedule('st1', week as never),
        () => svc.remove('st1'),
        () => svc.markArrivals('st1', { productIds: ['p1'], announce: false }),
        () => svc.report('st1'),
      ];
      for (const attempt of attempts) {
        await expect(runWithContext(who, attempt)).rejects.toBeInstanceOf(ForbiddenError);
      }
      expect({ updates, schedules, removed, reads }).toEqual({
        updates: [],
        schedules: [],
        removed: [],
        reads: { products: 0, orders: 0 },
      });
    }
  });
});
