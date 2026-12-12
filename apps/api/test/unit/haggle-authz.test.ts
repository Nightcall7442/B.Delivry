/**
 * Reading the asks on a stall and answering them is the desk's (`order:read_any` plus
 * `store:write`): the desk runs every stall. A vendor — of this stall or another — and a customer
 * are refused, and nothing reaches the customer on a refusal. The desk's queue (`open`) lists
 * the asks still waiting across the tenant's stalls.
 */
import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { HaggleService } from '../../src/modules/haggle/service/haggle.service.js';
import { contextAs, silentLogger } from '../support/index.js';

const asAdmin = contextAs(['ADMIN']);
const asOperator = contextAs(['OPERATOR']);
const asCustomer = contextAs(['CUSTOMER'], { customerId: 'cust-1' });
/** The vendor the stall pays out to: holds the role, runs nothing. */
const asVendor = contextAs(['VENDOR']);

function service() {
  const answered: { id: string; status: string }[] = [];
  const told: unknown[] = [];
  const listed: unknown[] = [];
  const stores: Record<string, { tenantId: string }> = {
    'st-stall': { tenantId: 't1' },
    'st-other': { tenantId: 't1' },
  };
  const ask = (storeId: string) => ({
    id: `ask-on-${storeId}`,
    tenantId: 't1',
    customerId: 'cust-1',
    storeId,
    productId: 'prod-1',
    askedPrice: 8_000,
    offeredPrice: null,
    status: 'PENDING',
    message: null,
    reply: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    product: { name: { ru: 'Яблоки' }, price: 10_000, currency: 'UZS', storeId },
  });
  // The asks as stored: what `answer` reads, and what its conditional write changes.
  const rows = new Map<string, ReturnType<typeof ask>>();
  const stored = (id: string) => {
    if (!rows.has(id)) rows.set(id, ask(id.replace('ask-on-', '')));
    return rows.get(id)!;
  };
  const svc = new HaggleService({
    prisma: {
      store: {
        async findFirst({ where }: { where: { id: string } }) {
          return stores[where.id] ?? null;
        },
      },
      discountRequest: {
        async findFirst({ where }: { where: { id: string } }) {
          return stored(where.id);
        },
        async findFirstOrThrow({ where }: { where: { id: string } }) {
          return stored(where.id);
        },
        async findMany({ where }: { where: { storeId?: string } }) {
          listed.push(where.storeId ?? where);
          return [ask(where.storeId ?? 'st-stall')];
        },
        async updateMany({
          where,
          data,
        }: {
          where: { id: string; tenantId: string; status: string; expiresAt: { gt: Date } };
          data: { status: string };
        }) {
          const row = stored(where.id);
          if (
            row.tenantId !== where.tenantId ||
            row.status !== where.status ||
            row.expiresAt <= where.expiresAt.gt
          ) {
            return { count: 0 };
          }
          answered.push({ id: where.id, status: data.status });
          Object.assign(row, data);
          return { count: 1 };
        },
      },
    },
    queue: {
      async enqueue(...args: unknown[]) {
        told.push(args);
      },
    },
    realtime: {
      async emit(...args: unknown[]) {
        told.push(args);
      },
    },
    logger: silentLogger,
    events: { async publish() {} },
  } as never);
  return { svc, answered, told, listed, rows, stored };
}

describe('the asks on a stall', () => {
  it('are read by the desk', async () => {
    for (const who of [asOperator, asAdmin]) {
      const { svc, listed } = service();
      await runWithContext(who, () => svc.forStore('st-stall'));
      expect(listed).toEqual(['st-stall']);
    }
  });

  it('are kept from the stall’s vendor and from a customer', async () => {
    for (const who of [asVendor, asCustomer]) {
      const { svc, listed } = service();
      await expect(runWithContext(who, () => svc.forStore('st-stall'))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(listed).toEqual([]);
    }
  });
});

describe('the desk’s queue of asks', () => {
  it('lists the asks still waiting across the tenant’s stalls, oldest first', async () => {
    const { svc, listed } = service();
    await runWithContext(asOperator, () => svc.open());
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ tenantId: 't1', status: 'PENDING' });
  });

  it('is refused to a vendor and to a customer', async () => {
    for (const who of [asVendor, asCustomer]) {
      const { svc, listed } = service();
      await expect(runWithContext(who, () => svc.open())).rejects.toBeInstanceOf(ForbiddenError);
      expect(listed).toEqual([]);
    }
  });
});

describe('answering an ask', () => {
  it('is the desk’s, for any stall of the tenant', async () => {
    for (const who of [asOperator, asAdmin]) {
      for (const id of ['ask-on-st-stall', 'ask-on-st-other']) {
        const { svc, answered, told } = service();
        await runWithContext(who, () => svc.answer(id, { accept: true, price: 9_000 }));
        expect(answered).toEqual([{ id, status: 'ACCEPTED' }]);
        expect(told.length).toBeGreaterThan(0);
      }
    }
  });

  it('is refused to the stall’s vendor and to the customer who asked, and nothing is sent', async () => {
    for (const who of [asVendor, asCustomer]) {
      const { svc, answered, told } = service();
      await expect(
        runWithContext(who, () => svc.answer('ask-on-st-stall', { accept: false })),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(answered).toEqual([]);
      expect(told).toEqual([]);
    }
  });

  it('is written once: a second operator on the same ask gets a 409, and nothing more is sent', async () => {
    const { svc, answered, told } = service();
    await runWithContext(asOperator, () => svc.answer('ask-on-st-stall', { accept: false }));
    const sent = told.length;
    await expect(
      runWithContext(asAdmin, () => svc.answer('ask-on-st-stall', { accept: true })),
    ).rejects.toThrow(/Already answered/);
    expect(answered).toEqual([{ id: 'ask-on-st-stall', status: 'DECLINED' }]);
    expect(told).toHaveLength(sent);
  });

  it('two answers at once: the write decides, not the read before it', async () => {
    const { svc, answered } = service();
    const results = await Promise.allSettled([
      runWithContext(asOperator, () => svc.answer('ask-on-st-stall', { accept: true })),
      runWithContext(asAdmin, () => svc.answer('ask-on-st-stall', { accept: false })),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(answered).toHaveLength(1);
  });

  it('holds a counter to the same floor as the ask, and sends nothing on a refusal', async () => {
    const { svc, answered, told } = service();
    // Half of the 10 000 list price is the floor: 4 999 is a mistyped price, not a discount.
    await expect(
      runWithContext(asOperator, () =>
        svc.answer('ask-on-st-stall', { accept: true, price: 4_999 }),
      ),
    ).rejects.toThrow(/too deep a cut/);
    expect(answered).toEqual([]);
    expect(told).toEqual([]);
    await runWithContext(asOperator, () =>
      svc.answer('ask-on-st-stall', { accept: true, price: 5_000 }),
    );
    expect(answered).toEqual([{ id: 'ask-on-st-stall', status: 'ACCEPTED' }]);
  });

  it('is refused once the ask has run out, and the customer is not told', async () => {
    const { svc, answered, told, stored } = service();
    stored('ask-on-st-stall').expiresAt = new Date(Date.now() - 1000);
    await expect(
      runWithContext(asOperator, () => svc.answer('ask-on-st-stall', { accept: true })),
    ).rejects.toThrow(/expired/);
    expect(answered).toEqual([]);
    expect(told).toEqual([]);
  });
});
