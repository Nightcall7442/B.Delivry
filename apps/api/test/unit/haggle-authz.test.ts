/**
 * Reading the asks on a stall and answering them is the desk's (`order:read_any` plus
 * `store:write`): the desk runs every stall. A vendor — of this stall or another — and a customer
 * are refused, and nothing reaches the customer on a refusal. The desk's queue (`open`) lists
 * the asks still waiting across the tenant's stalls.
 */
import { effectivePermissions } from '@bazar/auth';
import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { HaggleService } from '../../src/modules/haggle/service/haggle.service.js';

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
/** The vendor the stall pays out to: holds the role, runs nothing. */
const asVendor = as(['VENDOR']);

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
  const svc = new HaggleService({
    prisma: {
      store: {
        async findFirst({ where }: { where: { id: string } }) {
          return stores[where.id] ?? null;
        },
      },
      discountRequest: {
        async findFirst({ where }: { where: { id: string } }) {
          return ask(where.id.replace('ask-on-', ''));
        },
        async findMany({ where }: { where: { storeId?: string } }) {
          listed.push(where.storeId ?? where);
          return [ask(where.storeId ?? 'st-stall')];
        },
        async update({ where, data }: { where: { id: string }; data: { status: string } }) {
          answered.push({ id: where.id, status: data.status });
          return { ...ask(where.id.replace('ask-on-', '')), ...data };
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
    logger: { error() {}, warn() {}, info() {}, debug() {} },
    events: { async publish() {} },
  } as never);
  return { svc, answered, told, listed };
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
});
