/**
 * From the basket to the door, every way to pay, on a real database.
 *
 * The customer fills the server cart and checks out from it; the autopilot, switched to «Боевой»
 * by an admin, confirms the order with no one at the desk; the courier search finds the courier on
 * shift, who takes the trip, weighs at the counter, picks up and hands over. What the courier takes
 * at the door is what is still unpaid — `dueAtDoor` on the trip — and the money lands where the
 * method says:
 *
 * - BALANCE: the wallet is charged when the goods leave the stall; the courier takes nothing. A
 *   wallet that cannot cover the bill limit is refused at checkout.
 * - BALANCE run short by pickup: the charge fails, the customer is told, the courier takes cash.
 * - CARD: the courier's terminal takes the bill at the door; the courier owes the platform nothing.
 * - ONLINE: payable once the goods are picked up; Payme (played here through its Merchant API, the
 *   way checkout.paycom.uz calls us) performs the transaction and the courier takes nothing.
 * - CASH: the handover guards (no cancel once the courier is at the stall, no handover before the
 *   pickup or away from the door) and the desk's «Отметить доставленным», which books the cash on
 *   the courier as a handover of their own would.
 *
 * Every actor goes through @bazar/api-client, as the apps do; see ./harness.ts.
 */
import { randomInt } from 'node:crypto';
import {
  ERROR_CODE,
  ORDER_STATUS,
  type OverrunPercent,
  type PaymentMethod,
} from '@bazar/constants';
import type { DeliveryDto, OrderDto } from '@bazar/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  refusal,
  seedWorld,
  signIn,
  startApi,
  testDatabase,
  waitFor,
  type Api,
  type Client,
  type World,
} from './harness.js';

const db = testDatabase();

/** Payme's Merchant API signs in as `Paycom` with the cabinet's key. */
const PAYME_KEY = 'e2e-payme-key';

describe.skipIf('skip' in db)(
  `from the basket to the door, every way to pay${'skip' in db ? ` (skipped: ${db.skip})` : ''}`,
  () => {
    let api: Api;
    let world: World;
    let customer: Client;
    let desk: Client;
    let courier: Client;
    let addressId: string;
    let customerUserId: string;

    beforeAll(async () => {
      if ('skip' in db) return;
      api = await startApi(db.url, {
        PAYME_MERCHANT_ID: 'e2e-merchant',
        PAYME_SECRET_KEY: PAYME_KEY,
      });
      world = await seedWorld(api.prisma);

      // The admin who switches the autopilot on: operators run orders, admins set the rules.
      const adminPhone = `+99891${String(randomInt(10_000_000)).padStart(7, '0')}`;
      await api.prisma.user.create({
        data: {
          tenantId: world.tenantId,
          phone: adminPhone,
          firstName: 'Азиз',
          locale: 'ru',
          status: 'ACTIVE',
          phoneVerifiedAt: new Date(),
          roles: { create: { role: 'ADMIN' } },
        },
      });

      let admin: Client;
      [customer, desk, courier, admin] = await Promise.all([
        signIn(api, world.slug, world.customerPhone),
        signIn(api, world.slug, world.operatorPhone),
        signIn(api, world.slug, world.courierPhone),
        signIn(api, world.slug, adminPhone),
      ]);

      // «Боевой»: an order that passes every rule is confirmed by itself. A first order counts too,
      // so the new customer of this run is trusted from the start.
      await admin.automation.updatePolicy({
        orderConfirm: {
          mode: 'live',
          maxTotal: null,
          maxItems: null,
          minDeliveredOrders: 0,
          maxRecentProblems: 5,
          methods: ['CASH', 'CARD', 'ONLINE', 'BALANCE'],
          reviewMinutes: 10,
          fallback: 'escalate',
        },
      });

      // On shift at the bazaar: the app sends the position as soon as the shift starts.
      await courier.couriers.setStatus('ONLINE');
      await courier.http.request('POST', '/tracking/location', { body: world.place.stall });
      const address = await customer.addresses.create({
        cityId: world.cityId,
        street: 'ул. Навои',
        house: '12',
        point: world.place.home,
      });
      addressId = address.id;
      const user = await api.prisma.user.findFirstOrThrow({
        where: { tenantId: world.tenantId, phone: world.customerPhone },
        select: { id: true },
      });
      customerUserId = user.id;
    }, 60_000);

    afterAll(async () => {
      await api?.close();
    });

    // ------------------------------------------------------------------ the customer's side

    /** Puts goods in the server cart, one tap per line, as the apps do. */
    async function basket(lines: { productId: string; quantity: number }[]): Promise<void> {
      for (const line of lines) {
        await customer.cart.addItem({ storeId: world.storeId, ...line });
      }
    }

    /** Checks the cart out: no items in the request, the order is what the cart holds. */
    async function checkout(
      paymentMethod: PaymentMethod,
      overrunPercent: OverrunPercent = 10,
    ): Promise<OrderDto> {
      const placed = await customer.orders.create({
        storeId: world.storeId,
        addressId,
        paymentMethod,
        overrunPercent,
      });
      expect(placed.paymentMethod).toBe(paymentMethod);
      // The cart has become the order.
      expect((await customer.cart.get(world.storeId)).items).toHaveLength(0);
      return placed;
    }

    /** Money put on the customer's balance, as a top-up does. */
    async function setBalance(amount: number, type: 'TOPUP' | 'ADJUSTMENT'): Promise<void> {
      const last = await api.prisma.walletTransaction.findFirst({
        where: { userId: customerUserId },
        orderBy: { createdAt: 'desc' },
        select: { balanceAfter: true },
      });
      const now = last?.balanceAfter ?? 0;
      await api.prisma.walletTransaction.create({
        data: {
          tenantId: world.tenantId,
          userId: customerUserId,
          type,
          amount: amount - now,
          balanceAfter: amount,
          currency: 'UZS',
          comment: 'e2e',
        },
      });
    }

    // ------------------------------------------------------------------ the desk's side

    /**
     * Nobody at the desk touches it: the autopilot decides while the order is placed, so the
     * checkout already answers with a confirmed order, and the confirmation is the platform's
     * (no person on the status row).
     */
    async function autopilotConfirms(placed: OrderDto): Promise<void> {
      expect(placed.status).not.toBe(ORDER_STATUS.PENDING);
      const [decision] = await desk.automation.decisions({ orderId: placed.id });
      expect(decision).toMatchObject({ mode: 'live', verdict: 'confirm', reasons: [] });
      const confirmed = await api.prisma.orderStatusHistory.findFirst({
        where: { orderId: placed.id, status: ORDER_STATUS.CONFIRMED },
        select: { actorId: true },
      });
      expect(confirmed).toEqual({ actorId: null });
    }

    // ------------------------------------------------------------------ the courier's side

    /** At the bazaar: gets the offer, takes it, walks up to the counter. */
    async function toTheCounter(placed: OrderDto): Promise<DeliveryDto> {
      await courier.http.request('POST', '/tracking/location', { body: world.place.stall });
      const offer = await waitFor('an offer to the courier', async () =>
        (await courier.delivery.offers()).find((row) => row.orderId === placed.id),
      );
      const taken = await courier.delivery.accept(offer.deliveryId);
      return courier.delivery.arrivedPickup(taken.id);
    }

    /** The meat on the scale: a little under the 1,5 kg ordered, so the bill goes down. */
    async function weigh(placed: OrderDto): Promise<void> {
      const meat = placed.items.find((item) => item.productId === world.meat.id);
      if (meat === undefined) return;
      await courier.orders.actualQuantities(placed.id, [
        { orderItemId: meat.id, actualQuantity: 1.4 },
      ]);
    }

    /** What the courier takes at the door: this sum, cash or on the terminal. */
    const take = (amount: number, method: 'CASH' | 'CARD'): DeliveryDto['dueAtDoor'] => ({
      amount: { amount, currency: 'UZS' },
      method,
    });

    /** What the courier's app tells them to take at the door, once the money behind has settled. */
    async function expectAtDoor(trip: DeliveryDto, due: DeliveryDto['dueAtDoor']): Promise<void> {
      const reads = async () => (await courier.delivery.get(trip.id)).dueAtDoor;
      await waitFor(
        'the door payment to settle',
        async () => JSON.stringify(await reads()) === JSON.stringify(due),
      ).catch(() => undefined);
      expect(await reads()).toEqual(due);
    }

    async function handOver(trip: DeliveryDto): Promise<DeliveryDto> {
      await courier.delivery.arrivedDropoff(trip.id);
      return courier.delivery.complete(trip.id, world.place.home);
    }

    const courierLedger = async () =>
      (await courier.http.request<{ amount: number }>('GET', '/couriers/me/balance')).amount;

    /** The order is closed, and paid once: by `method`, for what it came to after the scale. */
    async function paidOnceBy(orderId: string, method: PaymentMethod) {
      const delivered = await customer.orders.get(orderId);
      expect(delivered.status).toBe(ORDER_STATUS.DELIVERED);
      await waitFor('the order to read paid', async () => {
        const row = await customer.orders.get(orderId);
        return row.paymentStatus === 'CAPTURED';
      });
      const captured = (await customer.payments.forOrder(orderId)).filter(
        (payment) => payment.status === 'CAPTURED',
      );
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        method,
        amount: { amount: delivered.totals.total.amount },
      });
      return captured[0]!;
    }

    /** The courier's ledger moved by `delta`: their fee, less any cash they now hold. */
    async function ledgerMoves(before: number, delta: number): Promise<void> {
      await waitFor('the courier ledger', async () => (await courierLedger()) === before + delta);
    }

    // ------------------------------------------------------------------ Payme

    let rpcId = 0;
    /** One JSON-RPC call to our Merchant API, signed as Payme signs it. */
    async function payme(
      method: string,
      params: Record<string, unknown>,
    ): Promise<{ result?: Record<string, unknown>; error?: { code: number } }> {
      const res = await api.app.inject({
        method: 'POST',
        url: '/webhooks/payments/payme',
        headers: {
          'content-type': 'application/json',
          authorization: `Basic ${Buffer.from(`Paycom:${PAYME_KEY}`).toString('base64')}`,
          // A live install serves one bazaar, the tenant a callback lands in by default; this run's
          // bazaar is a tenant of its own, named here as its own domain would name it.
          'x-tenant': world.slug,
        },
        payload: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      });
      return res.json();
    }

    // ================================================================== the journeys

    it('BALANCE: the autopilot confirms, the wallet pays at pickup, the courier takes nothing', async () => {
      await setBalance(100_000_00, 'TOPUP');
      await basket([
        { productId: world.meat.id, quantity: 1.5 },
        { productId: world.bread.id, quantity: 2 },
      ]);
      const placed = await checkout('BALANCE');
      // The wallet must cover the most the bill may come to: the order plus 10 % on the meat.
      expect(placed.billLimit?.amount).toBeGreaterThan(placed.totals.total.amount);

      // A second basket the rest of the wallet cannot cover is refused at checkout, not failed at
      // the stall: the first order's limit is already promised. The basket stays for another way.
      await basket([
        { productId: world.meat.id, quantity: 1.5 },
        { productId: world.bread.id, quantity: 2 },
      ]);
      expect(
        await refusal(
          customer.orders.create({ storeId: world.storeId, addressId, paymentMethod: 'BALANCE' }),
        ),
      ).toEqual({ status: 422, code: ERROR_CODE.INSUFFICIENT_BALANCE });
      expect((await customer.cart.get(world.storeId)).items).toHaveLength(2);
      await customer.cart.clear(world.storeId);

      await autopilotConfirms(placed);
      const ledger = await courierLedger();
      const trip = await toTheCounter(placed);
      await weigh(placed);
      // Nothing is charged while the goods are still at the stall.
      expect(await customer.payments.forOrder(placed.id)).toEqual([]);

      await courier.delivery.pickedUp(trip.id);
      // Charged from the wallet for what the scale said; the door has nothing left to collect.
      await expectAtDoor(trip, null);
      const charge = await api.prisma.walletTransaction.findFirst({
        where: { userId: customerUserId, orderId: placed.id, type: 'PAYMENT' },
      });
      const weighed = await customer.orders.get(placed.id);
      expect(charge?.amount).toBe(-weighed.totals.total.amount);

      const handed = await handOver(trip);
      expect(handed.status).toBe('DELIVERED');
      await paidOnceBy(placed.id, 'BALANCE');
      // The courier earned the trip and holds no money of the customer's.
      await ledgerMoves(ledger, handed.payout.amount);
    }, 60_000);

    it('BALANCE run short by pickup: the charge fails, the customer is told, the courier takes cash', async () => {
      await setBalance(100_000_00, 'TOPUP');
      await basket([{ productId: world.meat.id, quantity: 1.5 }]);
      const placed = await checkout('BALANCE', 0);
      await autopilotConfirms(placed);

      // Between checkout and pickup the money went elsewhere.
      await setBalance(0, 'ADJUSTMENT');

      const ledger = await courierLedger();
      const trip = await toTheCounter(placed);
      await weigh(placed);
      await courier.delivery.pickedUp(trip.id);

      await waitFor('the balance charge to fail', async () =>
        (await customer.payments.forOrder(placed.id)).find((row) => row.status === 'FAILED'),
      );
      await waitFor('the customer to be told', async () =>
        api.prisma.notification.findFirst({
          where: { idempotencyKey: `notify:balance-short:${placed.id}:in-app` },
        }),
      );
      const total = (await customer.orders.get(placed.id)).totals.total.amount;
      await expectAtDoor(trip, take(total, 'CASH'));

      const handed = await handOver(trip);
      await paidOnceBy(placed.id, 'CASH');
      // The cash is the platform's until the courier settles up.
      await ledgerMoves(ledger, handed.payout.amount - total);
    }, 60_000);

    it('CARD: the courier’s terminal takes the bill, the courier owes nothing', async () => {
      await basket([
        { productId: world.meat.id, quantity: 1.5 },
        { productId: world.bread.id, quantity: 4 },
      ]);
      const placed = await checkout('CARD');
      await autopilotConfirms(placed);

      const ledger = await courierLedger();
      const trip = await toTheCounter(placed);
      await weigh(placed);
      await courier.delivery.pickedUp(trip.id);
      const total = (await customer.orders.get(placed.id)).totals.total.amount;
      await expectAtDoor(trip, take(total, 'CARD'));

      const handed = await handOver(trip);
      await paidOnceBy(placed.id, 'CARD');
      await ledgerMoves(ledger, handed.payout.amount);
    }, 60_000);

    it('ONLINE: paid through Payme once the goods are picked up, the courier takes nothing', async () => {
      await basket([
        { productId: world.meat.id, quantity: 1.5 },
        { productId: world.bread.id, quantity: 2 },
      ]);
      const placed = await checkout('ONLINE');
      await autopilotConfirms(placed);

      const ledger = await courierLedger();
      const trip = await toTheCounter(placed);
      await weigh(placed);
      await courier.delivery.pickedUp(trip.id);
      const total = (await customer.orders.get(placed.id)).totals.total.amount;
      // Unpaid so far: if the customer never pays, the courier takes cash at the door.
      await expectAtDoor(trip, take(total, 'CASH'));

      // The customer opens the payment from the order screen and goes to Payme's checkout.
      const link = await customer.payments.create({
        orderId: placed.id,
        method: 'ONLINE',
        provider: 'payme',
      });
      expect(link).toMatchObject({ status: 'PENDING', amount: { amount: total } });
      expect(link.confirmationUrl).toMatch(/^https:\/\//);

      // Payme checks the order, refusing a sum the bill does not say…
      const account = { order_id: placed.id };
      expect(
        (await payme('CheckPerformTransaction', { amount: total + 100, account })).error?.code,
      ).toBe(-31001);
      expect(
        (await payme('CheckPerformTransaction', { amount: total, account })).result,
      ).toMatchObject({ allow: true });
      // …creates its transaction against it and performs it.
      const transaction = `e2e-${placed.id}`;
      expect(
        (
          await payme('CreateTransaction', {
            id: transaction,
            time: Date.now(),
            amount: total,
            account,
          })
        ).result,
      ).toMatchObject({ state: 1 });
      expect((await payme('PerformTransaction', { id: transaction })).result).toMatchObject({
        state: 2,
      });
      // Paid: nothing is left for the door, and a second Payme transaction is refused.
      await expectAtDoor(trip, null);
      expect((await payme('CheckPerformTransaction', { amount: total, account })).error?.code).toBe(
        -31051,
      );

      const handed = await handOver(trip);
      const payment = await paidOnceBy(placed.id, 'ONLINE');
      expect(payment).toMatchObject({ provider: 'payme', externalId: transaction });
      await ledgerMoves(ledger, handed.payout.amount);
    }, 60_000);

    it('CASH: no cancel at the stall, no handover before the pickup or away from the door, and the desk can close the trip', async () => {
      await basket([
        { productId: world.meat.id, quantity: 1.5 },
        { productId: world.bread.id, quantity: 2 },
      ]);
      const placed = await checkout('CASH');
      await autopilotConfirms(placed);

      const ledger = await courierLedger();
      const trip = await toTheCounter(placed);
      // The courier is buying the goods: the customer can no longer call it off from the app.
      expect((await refusal(customer.orders.cancel(placed.id, { reason: 'Передумал' }))).code).toBe(
        ERROR_CODE.INVALID_STATE_TRANSITION,
      );
      // The bag has not left the stall: no trip to the door, no handover.
      expect(await refusal(courier.delivery.arrivedDropoff(trip.id))).toEqual({
        status: 409,
        code: ERROR_CODE.NOT_PICKED_UP,
      });
      expect(await refusal(courier.delivery.complete(trip.id, world.place.home))).toEqual({
        status: 409,
        code: ERROR_CODE.NOT_PICKED_UP,
      });

      await weigh(placed);
      await courier.delivery.pickedUp(trip.id);
      await courier.delivery.arrivedDropoff(trip.id);
      const total = (await customer.orders.get(placed.id)).totals.total.amount;
      await expectAtDoor(trip, take(total, 'CASH'));
      // Reported from back at the bazaar, some 1,6 km from the door: refused.
      expect(await refusal(courier.delivery.complete(trip.id, world.place.stall))).toEqual({
        status: 422,
        code: ERROR_CODE.TOO_FAR_FROM_DROPOFF,
      });

      // The courier's phone cannot finish it (say the GPS is off by a street): the desk can. Only
      // the desk: neither the customer nor the courier may use its button.
      expect((await refusal(customer.delivery.completeByDesk(trip.id))).status).toBe(403);
      expect((await refusal(courier.delivery.completeByDesk(trip.id))).status).toBe(403);
      const closed = await desk.delivery.completeByDesk(trip.id);
      expect(closed.status).toBe('DELIVERED');

      // Everything a handover of the courier's own does: the cash taken, booked on the courier.
      await paidOnceBy(placed.id, 'CASH');
      await ledgerMoves(ledger, closed.payout.amount - total);
      await waitFor('the courier to be free again', async () => {
        const me = await courier.couriers.me();
        return me.activeOrderCount === 0;
      });
    }, 60_000);
  },
);
