/**
 * Two promises about who owes what, held at the order. A BALANCE order is charged when the goods
 * leave the stall: a wallet that cannot cover the bill limit then is refused at checkout, not
 * failed at pickup — and what other BALANCE orders still at their stalls are promised is not there
 * to spend twice. And an invoice is marked paid only while it is owed: not for an order called off,
 * nor a second time once paid (and partly or wholly returned since).
 *
 * Real OrdersService over fakes.
 */
import { effectivePermissions } from '@bazar/auth';
import { ERROR_CODE, PAYMENT_METHOD, ROLE } from '@bazar/constants';
import { money } from '@bazar/payments';
import { describe, expect, it } from 'vitest';
import { AppError, ConflictError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { OrdersService } from '../../src/modules/orders/service/orders.service.js';
import { silentLogger } from '../support/index.js';

/** Two sacks at 150 000 сум: no weighed goods, so the limit is the total. */
const TOTAL = 300_000_00;

const as = (roles: string[], extra: Record<string, unknown> = {}) =>
  ({
    ...systemContext('t1', 'r1', 'ru'),
    system: undefined,
    user: {
      id: `user-${roles[0]}`,
      tenantId: 't1',
      roles,
      permissions: effectivePermissions(roles as never),
      ...extra,
    },
  }) as never;

const asCustomer = as([ROLE.CUSTOMER], { customerId: 'cust-1' });
const asAdmin = as([ROLE.ADMIN]);

function service(opts: { wallet?: number; committed?: number; order?: Record<string, unknown> }) {
  const created: unknown[] = [];
  const svc = new OrdersService({
    prisma: {
      customer: {
        async findFirst() {
          return { blockedAt: null };
        },
        async findUnique() {
          return { plusUntil: null };
        },
      },
      async $transaction<T>(fn: (tx: unknown) => Promise<T>) {
        return fn({});
      },
    },
    repository: {
      async create(data: unknown) {
        created.push(data);
        return { id: 'o1', number: 'BZ-1', customerId: 'cust-1', storeId: 'st1' };
      },
      async balanceCommitted() {
        return opts.committed ?? 0;
      },
      async findById(id: string) {
        return {
          id,
          tenantId: 't1',
          customerId: 'cust-1',
          courierId: null,
          paymentMethod: PAYMENT_METHOD.INVOICE,
          status: 'DELIVERED',
          paymentStatus: 'PENDING',
          ...opts.order,
        };
      },
    },
    cart: {},
    catalog: {
      async getPurchasable() {
        return new Map([
          [
            'p1',
            {
              id: 'p1',
              slug: 'muka',
              name: { ru: 'Мука' },
              unit: 'PCS',
              price: 150_000_00,
              currency: 'UZS',
              stock: null,
              weightGrams: 25_000,
              priceTiers: [],
            },
          ],
        ]);
      },
    },
    haggle: {
      async agreedPrices() {
        return new Map();
      },
    },
    stores: {
      async getOpenStore() {
        return {
          id: 'st1',
          vendorId: 'v1',
          lat: 41.32,
          lng: 69.23,
          preparationMinutes: 15,
          minOrder: 0,
          freeDeliveryThreshold: null,
          currency: 'UZS',
          commissionPercent: null,
        };
      },
    },
    addresses: {
      async getFrozen() {
        return { cityId: 'c1', lat: 41.3, lng: 69.2, formatted: 'ул. Навои, 12' };
      },
    },
    pricing: {
      async quote(request: Record<string, unknown>) {
        const subtotal = request['subtotal'] as ReturnType<typeof money>;
        return {
          deliverable: true,
          reason: null,
          distanceMeters: 2_000,
          subtotal,
          deliveryFee: money(0, 'UZS'),
          courierFee: money(0, 'UZS'),
          serviceFee: money(0, 'UZS'),
          discount: money(0, 'UZS'),
          total: subtotal,
          commission: money(0, 'UZS'),
          commissionPercent: 0,
        };
      },
    },
    promotions: {},
    logger: silentLogger,
    events: { async publish() {} },
    decideOnPlacement: async () => false,
    walletBalanceOf: async () => opts.wallet ?? 0,
  } as never);
  return { svc, created };
}

const order = (svc: OrdersService, paymentMethod: string) =>
  runWithContext(asCustomer, () =>
    svc.create({
      storeId: 'st1',
      addressId: 'addr-1',
      paymentMethod,
      items: [{ productId: 'p1', quantity: 2 }],
    } as never),
  );

describe('paying from the balance at checkout', () => {
  it('is taken when the wallet covers the bill limit', async () => {
    const { svc, created } = service({ wallet: TOTAL });
    await order(svc, PAYMENT_METHOD.BALANCE);
    expect(created).toHaveLength(1);
  });

  it('is refused when it does not, and no order is made', async () => {
    const { svc, created } = service({ wallet: TOTAL - 1 });
    const refusal = await order(svc, PAYMENT_METHOD.BALANCE).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(AppError);
    expect(refusal).toMatchObject({ code: ERROR_CODE.INSUFFICIENT_BALANCE, httpStatus: 422 });
    expect(created).toEqual([]);
  });

  it('counts what other BALANCE orders still at their stalls are promised', async () => {
    const { svc, created } = service({ wallet: TOTAL * 2, committed: TOTAL + 1 });
    await expect(order(svc, PAYMENT_METHOD.BALANCE)).rejects.toMatchObject({
      code: ERROR_CODE.INSUFFICIENT_BALANCE,
    });
    expect(created).toEqual([]);
  });

  it('is not asked of any other way to pay', async () => {
    const { svc, created } = service({ wallet: 0 });
    await order(svc, PAYMENT_METHOD.CASH);
    await order(svc, PAYMENT_METHOD.ONLINE);
    expect(created).toHaveLength(2);
  });
});

describe('marking an invoice paid', () => {
  const mark = (svc: OrdersService) => runWithContext(asAdmin, () => svc.markInvoicePaid('o1'));

  it('is done while the invoice is owed', async () => {
    for (const paymentStatus of ['PENDING', 'FAILED', 'CANCELLED']) {
      const { svc } = service({ order: { paymentStatus } });
      await expect(mark(svc)).resolves.toMatchObject({ id: 'o1' });
    }
  });

  it.each(['CANCELLED', 'FAILED'])('is refused for an order that is %s', async (status) => {
    const { svc } = service({ order: { status } });
    await expect(mark(svc)).rejects.toBeInstanceOf(ConflictError);
  });

  it.each(['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'])(
    'is refused a second time, once it is %s',
    async (paymentStatus) => {
      const { svc } = service({ order: { paymentStatus } });
      await expect(mark(svc)).rejects.toBeInstanceOf(ConflictError);
    },
  );
});
