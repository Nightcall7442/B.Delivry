/**
 * Stalls are run by the desk: the card, the hours, the morning's arrivals, the report, opening and
 * closing a stall are the operators' and admins' (store:write and the desk marker together). What
 * decides whether a stall trades at all — approving it out of review, suspending it and lifting
 * that, removing it — and its chain are the admins' (vendor:write), its order minimums too
 * (pricing:write): the desk touches no settings or money rules. A vendor is who the stall pays out
 * to and works nothing in the system, so the VENDOR role is refused everywhere, whatever it asks
 * for. Who may do what follows the roles, through the real `can()`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConflictError, ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { StoresService, reportWindow } from '../../src/modules/stores/service/stores.service.js';
import { contextAs, silentLogger } from '../support/index.js';

const STALL_VENDOR = 'vendor-stall';

const asAdmin = contextAs(['ADMIN']);
const asOperator = contextAs(['OPERATOR']);
const asCustomer = contextAs(['CUSTOMER'], { customerId: 'cust-1' });
/** The stall's own vendor: the role grants nothing, and no vendor profile rides on the token. */
const asVendor = contextAs(['VENDOR']);

function service(status: string = 'ACTIVE', extra: Record<string, unknown> = {}) {
  const updates: Record<string, unknown>[] = [];
  const schedules: unknown[] = [];
  const removed: string[] = [];
  const created: Record<string, unknown>[] = [];
  const reads = { products: 0, orders: 0 };
  const orderQueries: Record<string, unknown>[] = [];
  const enqueued: unknown[] = [];
  const store = {
    id: 'st1',
    tenantId: 't1',
    vendorId: STALL_VENDOR,
    name: { ru: 'Лавка' },
    status,
    tags: [] as string[],
    chainSlug: null as string | null,
    minOrder: null as number | null,
    freeDeliveryThreshold: null as number | null,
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
      async updateWhileIn(_id: string, status: string, data: Record<string, unknown>) {
        // The stall as the write sees it: `movedTo` stands for a change made meanwhile.
        if ((extra['movedTo'] ?? store.status) !== status) return null;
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
      async vendorExists(vendorId: string) {
        return vendorId === STALL_VENDOR;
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
        async findMany(query: Record<string, unknown>) {
          reads.orders += 1;
          orderQueries.push(query);
          // `buyers` stands for the season's customers the announcement goes to.
          return (extra['buyers'] as unknown[] | undefined) ?? [];
        },
      },
    },
    queue: {
      async enqueue(...args: unknown[]) {
        enqueued.push(args);
      },
    },
    logger: silentLogger,
    events: { async publish() {} },
  } as never);
  return { svc, updates, schedules, removed, created, reads, enqueued, orderQueries };
}

describe('editing a stall', () => {
  it('lets the desk change what the card holds, hours included', async () => {
    for (const who of [asOperator, asAdmin]) {
      const { svc, updates, schedules } = service('ACTIVE', {
        chainSlug: 'korzinka',
        minOrder: 50_000,
        freeDeliveryThreshold: 300_000,
      });
      await runWithContext(who, () =>
        svc.update('st1', {
          name: { ru: 'Новая лавка' },
          description: { ru: 'Свежее каждый день' },
          // The cabinet's form posts these back as they are: no change, nothing to refuse.
          chainSlug: 'korzinka',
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

  it('leaves a stall’s standing, chain and money rules to the admins', async () => {
    for (const [status, input] of [
      ['PENDING_REVIEW', { status: 'ACTIVE' }],
      ['DRAFT', { status: 'PENDING_REVIEW' }],
      ['ACTIVE', { status: 'SUSPENDED' }],
      ['CLOSED', { status: 'SUSPENDED' }],
      ['SUSPENDED', { status: 'ACTIVE' }],
      ['SUSPENDED', { status: 'CLOSED' }],
      ['ACTIVE', { chainSlug: 'korzinka' }],
      ['ACTIVE', { minOrder: 50_000 }],
      ['ACTIVE', { freeDeliveryThreshold: 300_000 }],
      ['ACTIVE', { name: { ru: 'Лавка' }, minOrder: 1 }],
    ] as const) {
      const { svc, updates } = service(status);
      await expect(
        runWithContext(asOperator, () => svc.update('st1', { ...input })),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(updates).toEqual([]);

      const admin = service(status);
      await runWithContext(asAdmin, () => admin.svc.update('st1', { ...input }));
      expect(admin.updates).toHaveLength(1);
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

  it('does not let the desk’s reopening lift a suspension made meanwhile', async () => {
    const raced = service('CLOSED', { movedTo: 'SUSPENDED' });
    await expect(
      runWithContext(asOperator, () => raced.svc.update('st1', { status: 'ACTIVE' })),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(raced.updates).toEqual([]);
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

  it('are the desk’s; removing a stall is the admins’', async () => {
    const hours = service();
    await runWithContext(asOperator, () => hours.svc.setSchedule('st1', week as never));
    expect(hours.schedules).toHaveLength(1);

    const kept = service();
    await expect(runWithContext(asOperator, () => kept.svc.remove('st1'))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(kept.removed).toEqual([]);

    const gone = service();
    await runWithContext(asAdmin, () => gone.svc.remove('st1'));
    expect(gone.removed).toEqual(['st1']);
  });

  it('a new stall is opened for a vendor of this tenant, and starts in review', async () => {
    const input = { name: { ru: 'Лавка' }, type: 'BAZAAR_STALL', cityId: 'c1' };
    const opened = service();
    await runWithContext(asOperator, () =>
      opened.svc.create({ ...input, vendorId: STALL_VENDOR } as never),
    );
    expect(opened.created).toEqual([
      expect.objectContaining({ vendorId: STALL_VENDOR, status: 'PENDING_REVIEW' }),
    ]);

    // Another tenant's vendor, or one that never was: nothing is created.
    const stray = service();
    await expect(
      runWithContext(asOperator, () =>
        stray.svc.create({ ...input, vendorId: 'vendor-elsewhere' } as never),
      ),
    ).rejects.toThrow(/No such vendor/);
    expect(stray.created).toEqual([]);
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

describe('announcing the morning’s arrivals', () => {
  afterEach(() => vi.useRealTimers());

  it('says it once per Tashkent day, not per UTC day', async () => {
    // 01:00 on the 12th in Tashkent is still the 11th in UTC.
    vi.useFakeTimers({ now: new Date('2026-12-11T20:00:00Z'), toFake: ['Date'] });
    const { svc, enqueued } = service('ACTIVE', { buyers: [{ customerId: 'cust-1' }] });
    await runWithContext(asOperator, () =>
      svc.markArrivals('st1', { productIds: ['p1'], announce: true }),
    );
    const [, , payload, options] = enqueued[0] as [
      string,
      string,
      Record<string, unknown>,
      unknown,
    ];
    expect(payload['idempotencyKey']).toBe('arrivals:st1:2026-12-12:cust-1');
    expect(options).toEqual({ jobId: 'arrivals:st1:2026-12-12:cust-1' });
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

describe('the report’s window', () => {
  it('is Tashkent’s days, not the server’s clock or UTC', () => {
    // 2026-12-01 00:30 in Tashkent is still November in UTC.
    const now = new Date('2026-11-30T19:30:00Z');
    expect(reportWindow(undefined, undefined, now)).toEqual({
      start: new Date('2026-11-30T19:00:00Z'),
      end: now,
    });
    // Whole local days, both ends: the 31st's evening is in, the 1st's morning is not.
    expect(reportWindow('2026-12-01', '2026-12-31', now)).toEqual({
      start: new Date('2026-11-30T19:00:00Z'),
      end: new Date('2026-12-31T19:00:00Z'),
    });
  });

  it('is what the orders are read in, the end not included', async () => {
    const { svc, orderQueries } = service();
    await runWithContext(asOperator, () => svc.report('st1', '2026-12-01', '2026-12-31'));
    expect(orderQueries[0]).toMatchObject({
      where: {
        deliveredAt: {
          gte: new Date('2026-11-30T19:00:00Z'),
          lt: new Date('2026-12-31T19:00:00Z'),
        },
      },
    });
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
