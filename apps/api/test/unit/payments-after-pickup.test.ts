/**
 * Money is taken once the goods have left the stall, and given back the way it can really go.
 * A BALANCE order was never charged: its only charge went through the customer's-own-wallet check,
 * which a job (no owner) always fails, and the error was swallowed. A checkout link kept the amount
 * and the gateway it was opened with, so a reprice or another way to pay was answered with the old
 * link. Payme performed a transaction for an order called off since it was created. A desk refund
 * of a Payme or Click payment asked an adapter that moves no money and recorded it as refunded; and
 * Payme's own cancel of a performed transaction was paid out to the balance on top of the card.
 *
 * Real PaymentsService and PaymeMerchantApi; the database, the providers and the order are fakes.
 */
import { effectivePermissions, type AuthenticatedUser } from '@bazar/auth';
import { PAYMENT_METHOD, ROLE, type Role } from '@bazar/constants';
import { money } from '@bazar/payments';
import { describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext, type RequestContext } from '../../src/common/types/request-context.js';
import {
  PAYME_ERROR,
  PaymeMerchantApi,
} from '../../src/modules/payments/service/payme-merchant.js';
import { PaymentsService } from '../../src/modules/payments/service/payments.service.js';
import { silentLogger } from '../support/index.js';

const TENANT = 't1';
const TOTAL = 5_000_000;
const { ONLINE, BALANCE, CASH } = PAYMENT_METHOD;

const ctx = (user: AuthenticatedUser | null): RequestContext => ({
  requestId: 'r1',
  tenantId: TENANT,
  locale: 'ru',
  user,
  ip: null,
  userAgent: null,
  startedAt: new Date(),
});

const as = (name: string, roles: Role[], ids: { customerId?: string } = {}) =>
  ctx({
    id: `user-${name}`,
    tenantId: TENANT,
    roles,
    permissions: effectivePermissions(roles),
    sessionId: 's1',
    locale: 'ru',
    ...ids,
  });

const asCustomer = as('cust-1', [ROLE.CUSTOMER], { customerId: 'cust-1' });
const asAdmin = as('admin', [ROLE.ADMIN]);
const asOperator = as('operator', [ROLE.OPERATOR]);
const asPlatform = systemContext(TENANT, 'job', 'ru');

type Row = {
  id: string;
  tenantId: string;
  orderId: string | null;
  purpose: string;
  subject: string;
  customerId: string;
  method: string;
  provider: string;
  status: string;
  amount: number;
  refundedAmount: number;
  currency: string;
  externalId: string | null;
  confirmationUrl: string | null;
  paidAt: Date | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function world(opts: { paymentMethod?: string; status?: string; wallet?: number } = {}) {
  const order = {
    id: 'o1',
    number: 'BZ-1',
    tenantId: TENANT,
    customerId: 'cust-1',
    courierId: 'courier-1',
    store: { vendorId: 'vendor-1' },
    status: opts.status ?? 'PICKED_UP',
    paymentStatus: 'PENDING',
    paymentMethod: opts.paymentMethod ?? ONLINE,
    currency: 'UZS',
    total: TOTAL,
  };

  const payments: Row[] = [];
  const ledger: { userId: string; type: string; amount: number }[] = [];
  if (opts.wallet !== undefined)
    ledger.push({ userId: 'user-cust-1', type: 'TOPUP', amount: opts.wallet });
  const published: string[] = [];
  const transactions: {
    paymentId: string;
    type: string;
    raw: unknown;
    idempotencyKey: string;
    externalId?: string | null;
  }[] = [];
  /** What each gateway was asked to do. */
  const gateway: string[] = [];
  let seq = 0;

  const balanceOf = (userId: string) =>
    ledger.filter((entry) => entry.userId === userId).reduce((sum, entry) => sum + entry.amount, 0);
  /** Everything that moved in a wallet, top-ups aside. */
  const moves = () => ledger.filter((entry) => entry.type !== 'TOPUP');

  const row = (over: Partial<Row> = {}): Row => {
    const made = {
      id: `pay-${++seq}`,
      tenantId: TENANT,
      orderId: 'o1',
      purpose: 'ORDER',
      subject: 'o1',
      customerId: 'cust-1',
      method: ONLINE,
      provider: 'payme',
      status: 'PENDING',
      amount: TOTAL,
      refundedAmount: 0,
      currency: 'UZS',
      externalId: null,
      confirmationUrl: null,
      paidAt: null,
      failureReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    } as Row;
    payments.push(made);
    return made;
  };

  // Serializable: two that touch the same rows end up as if one ran after the other.
  let chain: Promise<unknown> = Promise.resolve();
  const prisma = {
    async $transaction<T>(fn: (tx: unknown) => Promise<T>) {
      const run = chain.then(() => fn({}));
      chain = run.catch(() => undefined);
      return run;
    },
  };

  const repository = {
    async create(data: Record<string, unknown>) {
      return row(data as Partial<Row>);
    },
    async findById(id: string) {
      return payments.find((p) => p.id === id) ?? null;
    },
    async findByExternalId(externalId: string, provider?: string) {
      return (
        payments.find(
          (p) => p.externalId === externalId && (provider === undefined || p.provider === provider),
        ) ?? null
      );
    },
    async findBySubject(subject: string) {
      return payments.filter((p) => p.subject === subject);
    },
    async updateStatus(id: string, status: string, extra: Record<string, unknown> = {}) {
      const target = payments.find((p) => p.id === id)!;
      Object.assign(target, extra, { status, updatedAt: new Date() });
      return target;
    },
    async recordTransaction(data: {
      paymentId: string;
      type: string;
      raw?: unknown;
      idempotencyKey: string;
      externalId?: string | null;
    }) {
      if (transactions.some((t) => t.idempotencyKey === data.idempotencyKey)) return false;
      transactions.push({ ...data, raw: data.raw ?? null });
      return true;
    },
    async transactionsOf(paymentId: string) {
      return transactions.filter((t) => t.paymentId === paymentId);
    },
    async customerUserId(customerId: string) {
      return customerId === 'cust-1' ? 'user-cust-1' : null;
    },
    async walletBalance(userId: string) {
      return balanceOf(userId);
    },
    async appendWalletEntry(entry: { userId: string; type: string; amount: { amount: number } }) {
      ledger.push({ userId: entry.userId, type: entry.type, amount: entry.amount.amount });
      return {};
    },
    async cancelIfOpen(id: string, reason: string) {
      const open = payments.find((p) => p.id === id);
      if (open?.status !== 'PENDING' && open?.status !== 'AUTHORIZED') return null;
      return Object.assign(open, { status: 'CANCELLED', failureReason: reason });
    },
    // The real ones are single compare-and-set statements; these hold the same conditions.
    async cancelUnusedLink(id: string, reason: string) {
      const target = payments.find((p) => p.id === id)!;
      if (target.status !== 'PENDING' || target.externalId !== null) return false;
      Object.assign(target, { status: 'CANCELLED', failureReason: reason });
      return true;
    },
    async reserveRefund(id: string, amount: number, total: number) {
      const target = payments.find((p) => p.id === id)!;
      if (!['CAPTURED', 'PARTIALLY_REFUNDED'].includes(target.status)) return false;
      if (target.refundedAmount > total - amount) return false;
      target.refundedAmount += amount;
      return true;
    },
    async claimRefundFrom(id: string, seen: number, amount: number) {
      const target = payments.find((p) => p.id === id)!;
      if (!['CAPTURED', 'PARTIALLY_REFUNDED'].includes(target.status)) return false;
      if (target.refundedAmount !== seen) return false;
      target.refundedAmount += amount;
      return true;
    },
    async releaseRefund(id: string, amount: number) {
      payments.find((p) => p.id === id)!.refundedAmount -= amount;
    },
  };

  const orders = {
    async get() {
      return order;
    },
    totalsOf: () => ({ total: money(order.total, 'UZS') }),
    async setPaymentStatus(_id: string, status: string) {
      order.paymentStatus = status;
    },
  };

  /** A checkout link: nothing at the provider until the customer opens it; its amount baked in. */
  const provider = (id: string) => ({
    id,
    async createPayment(request: { amount: { amount: number } }) {
      gateway.push(`link:${id}:${request.amount.amount}`);
      return {
        status: 'PENDING',
        externalId: null,
        confirmationUrl: `https://${id}.test/pay?amount=${request.amount.amount}`,
        raw: {},
      };
    },
    async capture(externalId: string) {
      gateway.push(`capture:${id}:${externalId}`);
      return { status: 'CAPTURED', externalId, raw: {} };
    },
    async refund(externalId: string, amount: { amount: number; currency: string }) {
      gateway.push(`refund:${id}:${externalId}`);
      return { status: 'REFUNDED', externalId, refundedAmount: amount };
    },
  });

  const svc = new PaymentsService({
    logger: silentLogger,
    events: {
      async publish(event: { name: string }) {
        published.push(event.name);
      },
    },
    prisma,
    repository,
    orders,
    providers: new Map([
      ['payme', provider('payme')],
      ['click', provider('click')],
      ['acquirer', provider('acquirer')],
    ]),
    defaultProvider: 'payme',
  } as never);

  const payme = new PaymeMerchantApi({
    repository: repository as never,
    payments: svc,
    logger: silentLogger as never,
  });
  const rpc = (method: string, params: Record<string, unknown>) =>
    runWithContext(asPlatform, () => payme.handle({ id: 1, method, params })) as Promise<{
      result?: Record<string, unknown>;
      error?: { code: number };
    }>;

  return {
    svc,
    order,
    payments,
    ledger,
    published,
    transactions,
    gateway,
    row,
    rpc,
    repository,
    balanceOf,
    moves,
  };
}

type World = ReturnType<typeof world>;

const statusOf = (w: World, id: string) => w.payments.find((p) => p.id === id)?.status;
const platform = <T>(fn: () => Promise<T>) => runWithContext(asPlatform, fn);

// ---------------------------------------------------------------- a BALANCE order at pickup

describe('a BALANCE order, once the goods have left the stall', () => {
  it('debits the wallet once when it is charged twice at the same moment', async () => {
    const w = world({ paymentMethod: BALANCE, wallet: TOTAL * 3 });
    const charge = () => platform(() => w.svc.chargeOrderFromWallet('o1'));
    const [first, second] = await Promise.all([charge(), charge()]);
    expect(w.payments).toHaveLength(2);
    expect(second?.id).toBe(first?.id);
    expect(w.payments.map((p) => p.status)).toEqual(['CAPTURED', 'CANCELLED']);
    expect(w.moves()).toHaveLength(1);
    expect(w.published.filter((name) => name === 'payment.captured')).toHaveLength(1);
  });

  it('is charged by the platform to its own customer’s wallet, at the order’s total now', async () => {
    const w = world({ paymentMethod: BALANCE, wallet: TOTAL * 2 });
    // Weighed lighter than the estimate: the bill is what the scale said.
    w.order.total = TOTAL - 300_000;

    const payment = await platform(() => w.svc.chargeOrderFromWallet('o1'));

    expect(payment).toMatchObject({ method: BALANCE, status: 'CAPTURED', amount: TOTAL - 300_000 });
    expect(w.moves()).toEqual([
      { userId: 'user-cust-1', type: 'PAYMENT', amount: -(TOTAL - 300_000) },
    ]);
    expect(w.published).toEqual(['payment.created', 'payment.captured']);
  });

  it('comes back FAILED, not as an error, when the wallet is short, and nothing is taken', async () => {
    const w = world({ paymentMethod: BALANCE, wallet: TOTAL - 1 });

    const payment = await platform(() => w.svc.chargeOrderFromWallet('o1'));

    expect(payment).toMatchObject({ status: 'FAILED', failureReason: 'Insufficient balance' });
    expect(w.moves()).toEqual([]);
    expect(w.balanceOf('user-cust-1')).toBe(TOTAL - 1);
    expect(w.published).toEqual(['payment.created', 'payment.failed']);
  });

  it('is charged once: a replayed pickup finds the order paid', async () => {
    const w = world({ paymentMethod: BALANCE, wallet: TOTAL * 2 });
    const first = await platform(() => w.svc.chargeOrderFromWallet('o1'));
    expect(first?.status).toBe('CAPTURED');
    expect(await platform(() => w.svc.chargeOrderFromWallet('o1'))).toBeNull();
    expect(w.moves()).toHaveLength(1);
  });

  it('is not charged once the order is called off', async () => {
    const w = world({ paymentMethod: BALANCE, status: 'CANCELLED', wallet: TOTAL * 2 });
    expect(await platform(() => w.svc.chargeOrderFromWallet('o1'))).toBeNull();
    expect(w.payments).toEqual([]);
    expect(w.moves()).toEqual([]);
  });

  it('is the platform’s alone to charge: not the customer’s, not the desk’s', async () => {
    for (const who of [asCustomer, asAdmin, asOperator]) {
      const w = world({ paymentMethod: BALANCE, wallet: TOTAL * 2 });
      await expect(
        runWithContext(who, () => w.svc.chargeOrderFromWallet('o1')),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(w.payments).toEqual([]);
      expect(w.moves()).toEqual([]);
    }
  });

  it('only charges an order the customer chose to pay from the balance', async () => {
    const w = world({ paymentMethod: CASH, wallet: TOTAL * 2 });
    await expect(platform(() => w.svc.chargeOrderFromWallet('o1'))).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(w.moves()).toEqual([]);
  });

  it('can still be paid online after the wallet came up short', async () => {
    const w = world({ paymentMethod: BALANCE, wallet: 1_000 });
    await platform(() => w.svc.chargeOrderFromWallet('o1'));

    const online = await runWithContext(asCustomer, () =>
      w.svc.create({ orderId: 'o1', method: ONLINE, provider: 'click' }),
    );

    expect(online).toMatchObject({ provider: 'click', status: 'PENDING', amount: TOTAL });
    expect(w.gateway).toEqual([`link:click:${TOTAL}`]);
  });
});

// ---------------------------------------------------------------- checkout links

describe('a checkout link nobody has opened yet', () => {
  const pay = (w: World, provider: string) =>
    runWithContext(asCustomer, () => w.svc.create({ orderId: 'o1', method: ONLINE, provider }));

  it('is replaced when the bill changed: the new link asks for the new amount', async () => {
    const w = world();
    const old = await pay(w, 'payme');
    w.order.total = TOTAL - 400_000;

    const fresh = await pay(w, 'payme');

    expect(fresh.id).not.toBe(old.id);
    expect(fresh).toMatchObject({
      amount: TOTAL - 400_000,
      confirmationUrl: `https://payme.test/pay?amount=${TOTAL - 400_000}`,
    });
    expect(statusOf(w, old.id)).toBe('CANCELLED');
    expect(w.gateway).toEqual([`link:payme:${TOTAL}`, `link:payme:${TOTAL - 400_000}`]);
  });

  it('is replaced when another gateway is asked for', async () => {
    const w = world();
    const payme = await pay(w, 'payme');
    const click = await pay(w, 'click');

    expect(click).toMatchObject({
      provider: 'click',
      confirmationUrl: expect.stringContaining('click'),
    });
    expect(statusOf(w, payme.id)).toBe('CANCELLED');
  });

  it('is given back as it is when nothing changed: no second link', async () => {
    const w = world();
    const first = await pay(w, 'payme');
    const again = await pay(w, 'payme');
    expect(again.id).toBe(first.id);
    expect(w.gateway).toHaveLength(1);
  });

  it('is never touched once a gateway holds a transaction for it', async () => {
    const w = world();
    const held = w.row({ status: 'AUTHORIZED', externalId: 'payme-tx-1' });
    w.order.total = TOTAL - 400_000;

    const answer = await pay(w, 'click');

    expect(answer.id).toBe(held.id);
    expect(statusOf(w, held.id)).toBe('AUTHORIZED');
    expect(w.gateway).toEqual([]);
  });

  it('stays the gateway’s when the gateway takes it up at the same moment', async () => {
    const w = world();
    const link = await pay(w, 'payme');
    w.order.total = TOTAL - 400_000;
    // Payme's CreateTransaction lands between the read and the cancel.
    const cancel = w.repository.cancelUnusedLink;
    w.repository.cancelUnusedLink = async (id, reason) => {
      Object.assign(
        w.payments.find((p) => p.id === id)!,
        {
          status: 'AUTHORIZED',
          externalId: 'payme-tx-1',
        },
      );
      return cancel(id, reason);
    };

    const answer = await pay(w, 'payme');

    expect(answer.id).toBe(link.id);
    expect(statusOf(w, link.id)).toBe('AUTHORIZED');
    expect(w.payments).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- desk refunds

describe('a desk refund of a Payme or Click payment', () => {
  const refund = (w: World, id: string, amount?: number) =>
    runWithContext(asAdmin, () =>
      w.svc.refund(id, {
        reason: 'customer asked',
        ...(amount !== undefined ? { amount: money(amount, 'UZS') } : {}),
      }),
    );

  it.each(['payme', 'click'])(
    'goes to the balance (%s reverses only from its cabinet), and the row says so',
    async (provider) => {
      const w = world();
      const paid = w.row({ provider, status: 'CAPTURED', externalId: `${provider}-tx-1` });

      const refunded = await refund(w, paid.id);

      expect(refunded.status).toBe('REFUNDED');
      expect(w.moves()).toEqual([{ userId: 'user-cust-1', type: 'REFUND', amount: TOTAL }]);
      expect(w.gateway).toEqual([]);
      expect(w.transactions).toEqual([
        expect.objectContaining({
          paymentId: paid.id,
          type: 'REFUND',
          externalId: null,
          raw: { to: 'balance' },
        }),
      ]);
      expect(w.published).toEqual(['payment.refunded']);
    },
  );

  it('in part leaves the rest refundable, and never more than was paid', async () => {
    const w = world();
    const paid = w.row({ provider: 'click', status: 'CAPTURED', externalId: 'click-tx-1' });

    await refund(w, paid.id, 2_000_000);
    expect(statusOf(w, paid.id)).toBe('PARTIALLY_REFUNDED');
    await expect(refund(w, paid.id, TOTAL)).rejects.toBeInstanceOf(ConflictError);
    expect(w.moves().map((entry) => entry.amount)).toEqual([2_000_000]);
  });

  it('of a gateway that does send money back still goes through that gateway', async () => {
    const w = world();
    const paid = w.row({ provider: 'acquirer', status: 'CAPTURED', externalId: 'acquirer-tx-1' });
    await refund(w, paid.id);
    expect(w.gateway).toEqual(['refund:acquirer:acquirer-tx-1']);
    expect(w.moves()).toEqual([]);
  });
});

// ---------------------------------------------------------------- Payme

describe('Payme', () => {
  const ACCOUNT = { order_id: 'o1' };
  const create = (w: World, id = 'tx-1', amount = TOTAL) =>
    w.rpc('CreateTransaction', { id, time: Date.now(), amount, account: ACCOUNT });

  it('takes an order over from a Click attempt nobody completed, not from one under way', async () => {
    const w = world();
    const click = w.row({ provider: 'click', status: 'AUTHORIZED', externalId: '555' });
    expect((await create(w)).error?.code).toBe(-31099);

    click.updatedAt = new Date(Date.now() - 16 * 60 * 1000);
    expect((await create(w)).result).toMatchObject({ state: 1 });
    expect(click.status).toBe('CANCELLED');
  });

  it('marks the order paid even when the event that says so is lost', async () => {
    const w = world();
    await create(w);
    await w.rpc('PerformTransaction', { id: 'tx-1' });
    // Nothing listens to events here: the status can only have come with the capture itself.
    expect(w.order.paymentStatus).toBe('CAPTURED');
  });

  it('performs a transaction for an order that is still as it was', async () => {
    const w = world();
    await create(w);
    const performed = await w.rpc('PerformTransaction', { id: 'tx-1' });
    expect(performed.result).toMatchObject({ state: 2 });
    expect(w.published).toContain('payment.captured');
  });

  it.each([
    ['called off', (w: World) => void (w.order.status = 'CANCELLED')],
    ['paid another way', (w: World) => void (w.order.paymentStatus = 'CAPTURED')],
    ['repriced', (w: World) => void (w.order.total = TOTAL - 400_000)],
  ])('does not perform, and cancels, a transaction whose order was %s since', async (_, change) => {
    const w = world();
    await create(w);
    change(w);

    const performed = await w.rpc('PerformTransaction', { id: 'tx-1' });

    expect(performed.error?.code).toBe(PAYME_ERROR.CANNOT_PERFORM);
    expect(w.payments[0]?.status).toBe('CANCELLED');
    expect(w.published).not.toContain('payment.captured');
    expect(w.gateway).toEqual([]);
    const checked = await w.rpc('CheckTransaction', { id: 'tx-1' });
    expect(checked.result).toMatchObject({ state: -1, reason: 3 });
  });

  it('cancelling a performed transaction records Payme’s reversal: nothing goes to the balance', async () => {
    const w = world();
    await create(w);
    await w.rpc('PerformTransaction', { id: 'tx-1' });

    const cancelled = await w.rpc('CancelTransaction', { id: 'tx-1', reason: 5 });

    expect(cancelled.result).toMatchObject({ state: -2 });
    expect(w.payments[0]).toMatchObject({ status: 'REFUNDED', refundedAmount: TOTAL });
    expect(w.moves()).toEqual([]);
    // Only the perform's capture: Payme is not asked back for what it is already returning.
    expect(w.gateway).toEqual(['capture:payme:tx-1']);
    expect(w.published).toContain('payment.refunded');
    const checked = await w.rpc('CheckTransaction', { id: 'tx-1' });
    expect(checked.result).toMatchObject({ state: -2, reason: 5 });
    // Asked again, the same answer, and still nothing on the balance.
    expect((await w.rpc('CancelTransaction', { id: 'tx-1', reason: 5 })).result).toMatchObject({
      state: -2,
    });
    expect(w.moves()).toEqual([]);
  });

  it('is refused the cancel once part of the payment went back to the balance', async () => {
    const w = world();
    await create(w);
    await w.rpc('PerformTransaction', { id: 'tx-1' });
    // A line the stall did not have: part of it back to the balance.
    await platform(async () => {
      w.order.total = TOTAL - 1_000_000;
      await w.svc.refundOverpayment('o1');
    });
    expect(w.moves()).toEqual([{ userId: 'user-cust-1', type: 'REFUND', amount: 1_000_000 }]);

    const cancelled = await w.rpc('CancelTransaction', { id: 'tx-1', reason: 5 });

    expect(cancelled.error?.code).toBe(PAYME_ERROR.CANNOT_CANCEL);
    expect(w.payments[0]).toMatchObject({
      status: 'PARTIALLY_REFUNDED',
      refundedAmount: 1_000_000,
    });
    expect(w.moves()).toHaveLength(1);
  });

  it('still reads a transaction the desk refunded to the balance as performed', async () => {
    const w = world();
    await create(w);
    await w.rpc('PerformTransaction', { id: 'tx-1' });
    await runWithContext(asAdmin, () =>
      w.svc.refund(w.payments[0]!.id, { reason: 'customer asked' }),
    );

    const checked = await w.rpc('CheckTransaction', { id: 'tx-1' });

    // The card was never refunded: on Payme's side the money is still taken.
    expect(checked.result).toMatchObject({ state: 2, reason: null });
    expect((await w.rpc('CancelTransaction', { id: 'tx-1', reason: 5 })).error?.code).toBe(
      PAYME_ERROR.CANNOT_CANCEL,
    );
  });
});
