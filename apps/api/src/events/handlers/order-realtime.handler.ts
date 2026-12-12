/**
 * Order/Delivery events → websocket rooms.
 */
import {
  ORDER_STATUS,
  PAYMENT_STATUS,
  type PaymentStatus,
  type SubstitutionAnswer,
  type SubstitutionAnsweredBy,
} from '@bazar/constants';
import { WS_EVENT } from '@bazar/types';
import { askMsLeft, money } from '../../common/dto/index.js';
import type { RealtimePublisher } from '../../infrastructure/redis/realtime-events.js';
import { room } from '../../websocket/rooms.js';
import { DELIVERY_EVENT } from '../../modules/delivery/domain/delivery.events.js';
import { ORDER_EVENT } from '../../modules/orders/domain/order.events.js';
import { PAYMENT_EVENT } from '../../modules/payments/domain/payment.events.js';
import type { EventBus } from '../event-bus.js';

/**
 * Turns domain events into socket traffic. The customer app, the courier app
 * and the operator dashboard all watch the same order from different rooms,
 * so one status change fans out to three.
 */
export function registerOrderRealtimeHandlers(events: EventBus, realtime: RealtimePublisher): void {
  events.on(ORDER_EVENT.STATUS_CHANGED, async (event) => {
    const { orderId, number, from, to, customerId, cityId } = event.payload;
    const payload = {
      orderId,
      number,
      status: to,
      previousStatus: from,
      at: event.at.toISOString(),
    };

    await realtime.emitToRooms(
      [room.order(orderId), room.customer(customerId)],
      WS_EVENT.ORDER_STATUS_CHANGED,
      payload,
    );

    // Operators watch a city feed rather than individual orders.
    await realtime.emit(room.operator(cityId), WS_EVENT.OPERATOR_ORDER_UPSERT, {
      ...payload,
      cityId,
    });
  });

  events.on(ORDER_EVENT.REPRICED, async (event) => {
    const { orderId, customerId, previousTotal, total } = event.payload;
    await realtime.emitToRooms(
      [room.order(orderId), room.customer(customerId)],
      WS_EVENT.ORDER_REPRICED,
      { orderId, previousTotal, total },
    );
  });

  // Substitution questions: the customer's screen shows the question, the courier's shows the
  // answer. Both personal rooms too, in case either app never joined the order room. The courier
  // told is the one carrying the order now: the one who asked may have been taken off it since.
  const substitution = async (event: {
    payload: {
      orderId: string;
      customerId: string;
      courierId: string;
      /** An answer's: the order's courier now (null: nobody carries it). */
      currentCourierId?: string | null;
      askId: string;
      orderItemId: string;
      fallback: SubstitutionAnswer;
      dueAt: string;
      createdAt: string;
      answer?: SubstitutionAnswer;
      answeredBy?: SubstitutionAnsweredBy;
      answeredAt?: string;
    };
  }) => {
    const { orderId, customerId } = event.payload;
    const courierId =
      event.payload.currentCourierId === undefined
        ? event.payload.courierId
        : event.payload.currentCourierId;
    await realtime.emitToRooms(
      [
        room.order(orderId),
        room.customer(customerId),
        ...(courierId !== null ? [room.courier(courierId)] : []),
      ],
      WS_EVENT.ORDER_SUBSTITUTION,
      {
        orderId,
        id: event.payload.askId,
        orderItemId: event.payload.orderItemId,
        fallback: event.payload.fallback,
        answer: event.payload.answer ?? null,
        answeredBy: event.payload.answeredBy ?? null,
        answeredAt: event.payload.answeredAt ?? null,
        dueAt: event.payload.dueAt,
        msLeft: askMsLeft({ answer: event.payload.answer ?? null, dueAt: event.payload.dueAt }),
        createdAt: event.payload.createdAt,
      },
    );
  };
  events.on(ORDER_EVENT.SUBSTITUTION_ASKED, substitution);
  events.on(ORDER_EVENT.SUBSTITUTION_ANSWERED, substitution);

  // Chat: both ends of the thread, plus the courier's own room in case the
  // courier app never joined the order room.
  events.on(ORDER_EVENT.MESSAGE, async (event) => {
    const { orderId, customerId, courierId, message } = event.payload;
    await realtime.emitToRooms(
      [
        room.order(orderId),
        room.customer(customerId),
        ...(courierId !== null ? [room.courier(courierId)] : []),
      ],
      WS_EVENT.ORDER_MESSAGE,
      message,
    );
  });

  // A new order waits for the desk to confirm it with the stall: it lands on the board at once,
  // not at the next poll.
  events.on(ORDER_EVENT.CREATED, async (event) => {
    const { orderId, number, cityId } = event.payload;
    await realtime.emit(room.operator(cityId), WS_EVENT.OPERATOR_ORDER_UPSERT, {
      orderId,
      number,
      status: ORDER_STATUS.PENDING,
      previousStatus: null,
      at: event.at.toISOString(),
      cityId,
    });
  });

  events.on(DELIVERY_EVENT.COURIER_ASSIGNED, async (event) => {
    const { orderId, etaSeconds } = event.payload;
    await realtime.emit(room.order(orderId), WS_EVENT.ORDER_ETA_UPDATED, {
      orderId,
      etaSeconds,
      etaAt: etaSeconds === null ? null : new Date(Date.now() + etaSeconds * 1000).toISOString(),
    });
  });

  // Payment outcomes: the waiting screen flips "Не оплачен" → "Оплачено" without a reload.
  const paid =
    (paymentStatus: PaymentStatus) =>
    async (event: { payload: { orderId: string | null; customerId: string } }) => {
      // Plus months and tips have no order screen to flip; the customer room still hears it.
      const { orderId, customerId } = event.payload;
      await realtime.emitToRooms(
        orderId === null
          ? [room.customer(customerId)]
          : [room.order(orderId), room.customer(customerId)],
        WS_EVENT.ORDER_PAYMENT_UPDATED,
        { orderId, paymentStatus },
      );
    };
  events.on(PAYMENT_EVENT.CAPTURED, paid(PAYMENT_STATUS.CAPTURED));
  events.on(PAYMENT_EVENT.FAILED, paid(PAYMENT_STATUS.FAILED));
  events.on(PAYMENT_EVENT.CANCELLED, paid(PAYMENT_STATUS.CANCELLED));
  events.on(PAYMENT_EVENT.REFUNDED, paid(PAYMENT_STATUS.REFUNDED));

  // The offer card in the courier app. Whoever accepts first wins; the others
  // get the expiry so the card disappears instead of failing on tap. The time left goes with it:
  // the phone counts down from when it received the card, not by its own clock.
  events.on(DELIVERY_EVENT.OFFER_SENT, async (event) => {
    const { courierId, customerId: _customer, payout, currency, ...offer } = event.payload;
    await realtime.emit(room.courier(courierId), WS_EVENT.DELIVERY_OFFER, {
      ...offer,
      payout: money(payout, currency),
      msLeft: Math.max(0, Date.parse(offer.expiresAt) - Date.now()),
    });
  });

  // The automatic search ran its time and nobody took the order: the city's desk is told at once,
  // so a person assigns a courier instead of the customer waiting on a search that has stopped.
  events.on(DELIVERY_EVENT.SEARCH_EXHAUSTED, async (event) => {
    const { orderId, number, cityId } = event.payload;
    await realtime.emit(room.operator(cityId), WS_EVENT.OPERATOR_ATTENTION, {
      kind: 'courier.not_found',
      orderId,
      number,
      cityId,
    });
  });

  events.on(DELIVERY_EVENT.COURIER_ASSIGNED, async (event) => {
    const { deliveryId, orderId, courierId, offeredCourierIds } = event.payload;
    await Promise.all([
      // The winner may not have tapped anything (dispatcher assignment).
      realtime.emit(room.courier(courierId), WS_EVENT.DELIVERY_ASSIGNED, { deliveryId, orderId }),
      ...offeredCourierIds
        .filter((id) => id !== courierId)
        .map((id) =>
          realtime.emit(room.courier(id), WS_EVENT.DELIVERY_OFFER_EXPIRED, { deliveryId }),
        ),
    ]);
  });
}
