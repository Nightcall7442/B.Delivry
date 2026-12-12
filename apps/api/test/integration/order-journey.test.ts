/**
 * The whole order, on a real database.
 *
 * A customer signs up by signing in with the code the SMS carried, saves an address, checks the
 * price and orders from a stall for cash, with a wish on one line. The desk sees it on its board and
 * confirms it for the stall (the stall's own vendor cannot: they do not work in the system).
 * The courier search finds the courier on shift, who takes the trip, weighs the meat at the counter
 * (a little under what was ordered, so the bill goes down), carries it and hands it over. Then the
 * money is where it should be: the cash payment captured, the cashback on the customer's balance,
 * the courier's fee earned and the cash they hold owed, the stall's payout on hold for the
 * complaint window and free once it has passed.
 *
 * Then the roads off that path: the customer changes their mind, the desk declines an order the
 * stall cannot gather, a line is not at the stall, the goods are gone altogether, a basket below the minimum,
 * a stranger asking for someone else's order, a bill that would grow past what the customer agreed to,
 * and a missing line the customer settles from their phone.
 *
 * Every actor goes through @bazar/api-client, as the apps do; see ./harness.ts.
 */
import { ApiError } from '@bazar/api-client';
import { CASHBACK, ORDER_STATUS } from '@bazar/constants';
import type { CreateOrderDto, DeliveryDto, OrderDto } from '@bazar/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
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

/** The error the API answered with: its HTTP status and code. */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error('the API accepted what it should have refused');
}

describe.skipIf('skip' in db)(
  `an order from the stall to the door${'skip' in db ? ` (skipped: ${db.skip})` : ''}`,
  () => {
    let api: Api;
    let world: World;
    let customer: Client;
    let desk: Client;
    let vendor: Client;
    let courier: Client;
    let addressId: string;

    beforeAll(async () => {
      if ('skip' in db) return;
      api = await startApi(db.url);
      world = await seedWorld(api.prisma);
      [customer, desk, vendor, courier] = await Promise.all([
        signIn(api, world.slug, world.customerPhone),
        signIn(api, world.slug, world.operatorPhone),
        signIn(api, world.slug, world.vendorPhone),
        signIn(api, world.slug, world.courierPhone),
      ]);
      // On shift: what the courier app does when the shift starts.
      await courier.couriers.setStatus('ONLINE');
      const address = await customer.addresses.create({
        cityId: world.cityId,
        street: 'ул. Навои',
        house: '12',
        point: world.place.home,
      });
      addressId = address.id;
    }, 60_000);

    afterAll(async () => {
      await api?.close();
    });

    /** The customer orders these goods for cash, to their saved address. */
    const order = (items: CreateOrderDto['items']) =>
      customer.orders.create({
        storeId: world.storeId,
        addressId,
        paymentMethod: 'CASH',
        ...(items === undefined ? {} : { items }),
      });

    /**
     * The desk confirms for the stall; the courier, standing at the bazaar (the app sends the position as the
     * shift goes on), gets the offer, takes it and walks up to the counter.
     */
    async function atTheCounter(placed: OrderDto): Promise<DeliveryDto> {
      await desk.orders.confirm(placed.id);
      await courier.http.request('POST', '/tracking/location', { body: world.place.stall });
      const offer = await waitFor('an offer to the courier', async () =>
        (await courier.delivery.offers()).find((row) => row.orderId === placed.id),
      );
      const taken = await courier.delivery.accept(offer.deliveryId);
      return courier.delivery.arrivedPickup(taken.id);
    }

    /** From the counter to the customer's hands. */
    async function handOver(trip: DeliveryDto): Promise<DeliveryDto> {
      await courier.delivery.pickedUp(trip.id);
      await courier.delivery.arrivedDropoff(trip.id);
      return courier.delivery.complete(trip.id, world.place.home);
    }

    const lineOf = (placed: OrderDto, productId: string) => {
      const line = placed.items.find((item) => item.productId === productId);
      if (line === undefined) throw new Error(`no line for ${productId}`);
      return line;
    };

    it('goes from the basket to the door, and the money lands where it should', async () => {
      // ------------------------------------------------------------------ the customer orders
      const me = await customer.customers.me();
      expect(me.phone).toBe(world.customerPhone);

      const items = [
        { productId: world.meat.id, quantity: 1.5, comment: 'без кости' },
        { productId: world.bread.id, quantity: 2 },
      ];
      const quote = await customer.orders.quote({ storeId: world.storeId, addressId, items });
      expect(quote.deliverable).toBe(true);
      // 1,5 kg × 30 000 + 2 × 5 000.
      expect(quote.totals.subtotal.amount).toBe(55_000_00);

      const placed = await order(items);
      expect(placed.status).toBe(ORDER_STATUS.PENDING);
      // The checkout showed a price; the order charges that price.
      expect(placed.totals.total.amount).toBe(quote.totals.total.amount);
      expect(lineOf(placed, world.meat.id).comment).toBe('без кости');

      // ------------------------------------------------------------------ the desk sees it
      const board = await desk.orders.list({ activeOnly: true });
      expect(board.items.map((row) => row.id)).toContain(placed.id);
      // The stall's vendor does not run it: no order of theirs to see, none to confirm.
      expect((await refusal(vendor.orders.list({ activeOnly: true }))).status).toBe(403);
      expect((await refusal(vendor.orders.confirm(placed.id))).status).toBe(403);

      // ------------------------------------------------------------------ a courier takes it
      const trip = await atTheCounter(placed);
      expect(trip.status).toBe('AT_PICKUP');
      expect((await customer.orders.get(placed.id)).status).toBe(
        ORDER_STATUS.COURIER_ARRIVED_PICKUP,
      );

      // ------------------------------------------------------------------ «Покажите товар»
      // A customer wants to see the meat; the courier buying at that counter sees the ask too.
      const ask = await customer.looks.ask(world.meat.id);
      expect(ask.status).toBe('WAITING');
      expect((await courier.looks.atStall()).map((row) => row.id)).toContain(ask.id);

      // At the counter: the meat weighs 1,4 kg, not 1,5 — the bill follows the scale, and the
      // scale photo is the answer to the ask: no operator had to chase the stall for it.
      // A file the upload route wrote: a link from anywhere else is refused (see the bill test).
      const scalePhoto = new URL(
        '/storage/weighing/meat-scale.jpg',
        api.container.config.app.baseUrl,
      ).toString();
      await courier.orders.actualQuantities(placed.id, [
        {
          orderItemId: lineOf(placed, world.meat.id).id,
          actualQuantity: 1.4,
          photoUrl: scalePhoto,
        },
      ]);
      await waitFor('the scale photo to answer the ask', async () => {
        const mine = await customer.looks.mine(world.meat.id);
        return mine.find((row) => row.id === ask.id && row.status === 'ANSWERED');
      }).then((answered) =>
        expect(answered).toMatchObject({ photoUrl: scalePhoto, source: 'scale' }),
      );
      // Asking again minutes later is answered on the spot from the same scale.
      expect(await customer.looks.ask(world.meat.id)).toMatchObject({
        status: 'ANSWERED',
        source: 'scale',
        photoUrl: scalePhoto,
      });
      const weighed = await customer.orders.get(placed.id);
      expect(weighed.totals.subtotal.amount).toBe(52_000_00);
      expect(weighed.totals.total.amount).toBeLessThan(placed.totals.total.amount);

      // ------------------------------------------------------------------ to the door
      const handed = await handOver(trip);
      expect(handed.status).toBe('DELIVERED');

      const delivered = await customer.orders.get(placed.id);
      expect(delivered.status).toBe(ORDER_STATUS.DELIVERED);
      const total = delivered.totals.total.amount;

      // ------------------------------------------------------------------ the money
      // Cash changed hands at the door: that is the payment.
      await waitFor('the cash payment to be captured', async () => {
        const row = await customer.orders.get(placed.id);
        return row.paymentStatus === 'CAPTURED';
      });
      const payments = await customer.payments.forOrder(placed.id);
      expect(payments.find((payment) => payment.status === 'CAPTURED')?.amount.amount).toBe(total);

      // The customer's cashback, on what the goods came to after the scale.
      const cashback = Math.floor((52_000_00 * CASHBACK.PERCENT) / 100);
      await waitFor('the cashback on the customer balance', async () => {
        const balance = await customer.payments.balance();
        return balance.amount === cashback;
      });

      // The courier: one more trip done; the fee is theirs, the customer's cash is the platform's
      // until they settle up.
      await waitFor('the courier stats', async () => {
        const row = await courier.couriers.me();
        return row.completedOrders === 1;
      });
      await waitFor('the courier ledger', async () => {
        const balance = await courier.http.request<{ amount: number }>(
          'GET',
          '/couriers/me/balance',
        );
        return balance.amount === handed.payout.amount - total;
      });

      // The stall: everything it is owed is on hold while the customer may still complain. The desk
      // reads it and pays it out.
      const commission = Math.round((52_000_00 * world.tariff.commissionPercent) / 100);
      const held = await desk.vendors.payout(world.vendorId);
      expect(held.pending).toBe(52_000_00 - commission);
      expect(held.onHold).toBe(held.pending);
      expect(held.available).toBe(0);
      expect(held.releasesAt).not.toBeNull();

      // Three days later (the clock moved on the row: nobody waits three days in a test), the
      // complaint window has closed and the money is the stall's to take.
      await api.prisma.order.update({
        where: { id: placed.id },
        data: { deliveredAt: new Date(Date.now() - 3 * 24 * 3_600_000) },
      });
      const free = await desk.vendors.payout(world.vendorId);
      expect(free.available).toBe(held.pending);
      expect(free.onHold).toBe(0);

      // The record of the trip: the statuses the order passed through, in that order.
      const history = await api.prisma.orderStatusHistory.findMany({
        where: { orderId: placed.id },
        orderBy: { at: 'asc' },
        select: { status: true },
      });
      const steps = [
        ORDER_STATUS.PENDING,
        ORDER_STATUS.CONFIRMED,
        ORDER_STATUS.SEARCHING_COURIER,
        ORDER_STATUS.COURIER_ASSIGNED,
        ORDER_STATUS.COURIER_ARRIVED_PICKUP,
        ORDER_STATUS.PICKED_UP,
        ORDER_STATUS.DELIVERED,
      ];
      const passed: string[] = history.map((row) => row.status);
      expect(passed.filter((status) => (steps as string[]).includes(status))).toEqual(steps);
    }, 60_000);

    it('lets the customer change their mind before the stall confirms', async () => {
      const placed = await order([{ productId: world.meat.id, quantity: 1 }]);
      const cancelled = await customer.orders.cancel(placed.id, { reason: 'Передумал' });
      expect(cancelled.status).toBe(ORDER_STATUS.CANCELLED);
      expect(cancelled.cancelReason).toBe('Передумал');

      // Off the desk's board, nothing to confirm, and no courier is looked for.
      const board = await desk.orders.list({ activeOnly: true });
      expect(board.items.map((row) => row.id)).not.toContain(placed.id);
      expect((await refusal(desk.orders.confirm(placed.id))).status).toBe(409);
      expect(await api.prisma.delivery.count({ where: { orderId: placed.id } })).toBe(0);
    });

    it('tells the customer when the desk declines for a stall that cannot gather the order', async () => {
      const placed = await order([{ productId: world.meat.id, quantity: 2 }]);
      // The vendor cannot decline it themselves: the desk calls the stall and declines for it.
      expect(
        (await refusal(vendor.orders.cancel(placed.id, { reason: 'Говядина закончилась' }))).status,
      ).toBe(403);
      const declined = await desk.orders.cancel(placed.id, { reason: 'Говядина закончилась' });
      expect(declined.status).toBe(ORDER_STATUS.CANCELLED);

      const seen = await customer.orders.get(placed.id);
      expect(seen.status).toBe(ORDER_STATUS.CANCELLED);
      expect(seen.cancelReason).toBe('Говядина закончилась');
      // Cash was never taken, so there is nothing to give back.
      expect(await customer.payments.forOrder(placed.id)).toEqual([]);
    });

    it('takes what the stall did not have off the bill', async () => {
      const placed = await order([
        { productId: world.meat.id, quantity: 1 },
        { productId: world.bread.id, quantity: 2 },
      ]);
      const trip = await atTheCounter(placed);
      // No bread today: the courier marks the line «нет у продавца».
      await courier.orders.actualQuantities(placed.id, [
        { orderItemId: lineOf(placed, world.bread.id).id, actualQuantity: 0 },
      ]);
      const repriced = await customer.orders.get(placed.id);
      expect(repriced.totals.subtotal.amount).toBe(30_000_00);
      expect(lineOf(repriced, world.bread.id).actualQuantity).toBe(0);
      // The courier's word is enough: the stall ran out, so the next customer is not sold bread.
      // It comes back by itself in a few hours; the desk, having called the stall, puts it back now.
      await waitFor('the bread to come off sale', async () => {
        const bread = await desk.catalog.product(world.bread.id);
        return bread.available ? undefined : bread;
      }).then((bread) => expect(bread.hiddenUntil).not.toBeNull());
      await desk.catalog.setAvailability(world.bread.id, true);
      const back = await desk.catalog.product(world.bread.id);
      expect(back).toMatchObject({ available: true, hiddenUntil: null });

      await handOver(trip);
      const delivered = await customer.orders.get(placed.id);
      expect(delivered.status).toBe(ORDER_STATUS.DELIVERED);
      // The customer paid for the meat and the delivery, not for bread that never came.
      await waitFor('the cash payment to be captured', async () => {
        const payments = await customer.payments.forOrder(placed.id);
        return payments.find((payment) => payment.status === 'CAPTURED');
      }).then((payment) => expect(payment.amount.amount).toBe(delivered.totals.total.amount));
    });

    it('ends the order, and charges nobody, when the goods are gone altogether', async () => {
      const before = await desk.vendors.payout(world.vendorId);
      const placed = await order([{ productId: world.meat.id, quantity: 1 }]);
      const trip = await atTheCounter(placed);

      const failed = await courier.delivery.fail(trip.id, { reason: 'Прилавок пуст' });
      expect(failed.status).toBe('FAILED');
      const seen = await customer.orders.get(placed.id);
      expect(seen.status).toBe(ORDER_STATUS.FAILED);

      // Nothing was handed over, so nothing was paid and the stall is owed nothing more.
      expect(await customer.payments.forOrder(placed.id)).toEqual([]);
      expect((await desk.vendors.payout(world.vendorId)).pending).toBe(before.pending);
      // And the courier is free for the next trip.
      expect((await courier.couriers.me()).activeOrderCount).toBe(0);
    });

    it('refuses a basket below the minimum, and says why', async () => {
      // One flatbread: 5 000 against a 20 000 minimum.
      const items = [{ productId: world.bread.id, quantity: 1 }];
      const quote = await customer.orders.quote({ storeId: world.storeId, addressId, items });
      expect(quote.deliverable).toBe(false);
      expect(quote.reason).toMatch(/minimum/i);
      expect(quote.minOrder.amount).toBe(world.tariff.minOrder);

      const refused = await refusal(order(items));
      expect(refused.status).toBe(422);
    });

    it('keeps the bill within what the customer agreed to, and asks them about what is missing', async () => {
      // «Не дороже» on the weighed meat, and «позвоните мне» if something is not there.
      const placed = await customer.orders.create({
        storeId: world.storeId,
        addressId,
        paymentMethod: 'CASH',
        substitutionPolicy: 'CALL',
        overrunPercent: 0,
        items: [
          { productId: world.meat.id, quantity: 1 },
          { productId: world.bread.id, quantity: 2 },
        ],
      });
      expect(placed.billLimit?.amount).toBe(placed.totals.total.amount);
      const trip = await atTheCounter(placed);
      const meat = lineOf(placed, world.meat.id).id;
      const bread = lineOf(placed, world.bread.id).id;

      // The piece on the scale is heavier: the courier may not put it on the bill.
      expect(
        await refusal(
          courier.orders.actualQuantities(placed.id, [{ orderItemId: meat, actualQuantity: 1.2 }]),
        ),
      ).toEqual({ status: 409, code: 'BILL_LIMIT' });
      // A photo from someone else's server is not shown to the customer.
      expect(
        (
          await refusal(
            courier.orders.actualQuantities(placed.id, [
              {
                orderItemId: meat,
                actualQuantity: 1,
                photoUrl: 'https://cdn.example.test/weighing/meat.jpg',
              },
            ]),
          )
        ).status,
      ).toBe(409);
      await courier.orders.actualQuantities(placed.id, [
        { orderItemId: meat, actualQuantity: 0.95 },
      ]);

      // No bread: the courier asks in the app instead of anybody phoning.
      expect((await refusal(customer.orders.askSubstitution(placed.id, bread))).status).toBe(403);
      const ask = await courier.orders.askSubstitution(placed.id, bread);
      expect(ask).toMatchObject({ orderItemId: bread, answer: null, fallback: 'REMOVE' });
      // Asking twice is the same question.
      expect((await courier.orders.askSubstitution(placed.id, bread)).id).toBe(ask.id);
      expect((await customer.orders.get(placed.id)).substitutionAsks).toHaveLength(1);

      const answered = await customer.orders.answerSubstitution(placed.id, ask.id, 'REMOVE');
      expect(answered).toMatchObject({ answer: 'REMOVE', answeredBy: 'customer' });
      // The desk cannot overrule the customer; the same answer again is no news.
      expect(
        (await refusal(desk.orders.answerSubstitution(placed.id, ask.id, 'REPLACE'))).status,
      ).toBe(409);
      await customer.orders.answerSubstitution(placed.id, ask.id, 'REMOVE');

      // «Убрать» binds the courier: the line goes, it cannot come back as a lookalike.
      expect(
        (
          await refusal(
            courier.orders.actualQuantities(placed.id, [{ orderItemId: bread, actualQuantity: 2 }]),
          )
        ).status,
      ).toBe(409);
      await courier.orders.actualQuantities(placed.id, [{ orderItemId: bread, actualQuantity: 0 }]);
      const weighed = await customer.orders.get(placed.id);
      expect(weighed.totals.subtotal.amount).toBe(28_500_00);

      await handOver(trip);
      expect((await customer.orders.get(placed.id)).status).toBe(ORDER_STATUS.DELIVERED);
      // The bread came off sale by the courier's word; the next test buys it again.
      await waitFor('the bread to come off sale', async () => {
        const row = await desk.catalog.product(world.bread.id);
        return row.available ? undefined : row;
      });
      await desk.catalog.setAvailability(world.bread.id, true);
    }, 60_000);

    it('shows an order to no one but its parties', async () => {
      const placed = await order([{ productId: world.meat.id, quantity: 1 }]);
      const stranger = await signIn(api, world.slug, world.strangerPhone);

      // Another customer of the same bazaar may neither read it, nor cancel it, nor confirm it.
      expect((await refusal(stranger.orders.get(placed.id))).status).toBe(403);
      expect((await refusal(stranger.orders.cancel(placed.id, { reason: 'чужой' }))).status).toBe(
        403,
      );
      expect((await refusal(stranger.orders.confirm(placed.id))).status).toBe(403);
      // The customer cannot confirm their own order for the stall, either: that is the desk's.
      expect((await refusal(customer.orders.confirm(placed.id))).status).toBe(403);

      await customer.orders.cancel(placed.id, { reason: 'Проверка доступа' });
    });
  },
);
