/**
 * Payment events → the order's paymentStatus; delivered orders with money still due → a captured
 * cash or terminal payment. The order row is what every screen reads, so it has to follow the
 * money without anyone polling the payments table.
 */
import {
  PAYMENT_METHOD,
  PAYMENT_PURPOSE,
  PAYMENT_STATUS,
  type PaymentStatus,
} from '@bazar/constants';
import { systemContext } from '../../common/types/request-context.js';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import { DELIVERY_EVENT } from '../../modules/delivery/domain/delivery.events.js';
import type { OrdersService } from '../../modules/orders/service/orders.service.js';
import { PAYMENT_EVENT } from '../../modules/payments/domain/payment.events.js';
import type { PaymentsService } from '../../modules/payments/service/payments.service.js';
import type { EventBus } from '../event-bus.js';

export interface PaymentSyncDeps {
  orders: OrdersService;
  payments: PaymentsService;
}

/**
 * The order whose own money this is. A tip names its order too (it thanks for that delivery), but
 * its payment is not the order's: it must never mark the order paid, failed or refunded.
 */
const orderOf = (payload: { orderId: string | null; purpose: string }): string | null =>
  payload.purpose === PAYMENT_PURPOSE.ORDER ? payload.orderId : null;

export function registerOrderPaymentHandlers(events: EventBus, deps: PaymentSyncDeps): void {
  const sync =
    (status: PaymentStatus) =>
    async (event: {
      tenantId: string;
      id: string;
      payload: { orderId: string | null; purpose: string };
    }) => {
      // A Plus month or a tip has no order of its own to mark.
      const orderId = orderOf(event.payload);
      if (orderId === null) return;
      await runWithContext(systemContext(event.tenantId, `payment-sync:${event.id}`, 'uz'), () =>
        deps.orders.setPaymentStatus(orderId, status),
      );
    };

  events.on(PAYMENT_EVENT.AUTHORIZED, sync(PAYMENT_STATUS.AUTHORIZED));
  events.on(PAYMENT_EVENT.CAPTURED, sync(PAYMENT_STATUS.CAPTURED));
  events.on(PAYMENT_EVENT.FAILED, sync(PAYMENT_STATUS.FAILED));
  events.on(PAYMENT_EVENT.CANCELLED, sync(PAYMENT_STATUS.CANCELLED));
  events.on(PAYMENT_EVENT.REFUNDED, async (event) => {
    const orderId = orderOf(event.payload);
    if (orderId === null) return;
    await runWithContext(systemContext(event.tenantId, `payment-sync:${event.id}`, 'uz'), () =>
      deps.orders.setPaymentStatus(
        orderId,
        event.payload.full ? PAYMENT_STATUS.REFUNDED : PAYMENT_STATUS.PARTIALLY_REFUNDED,
      ),
    );
  });

  // Money changes hands at the door — cash, or the courier's terminal: that is the moment the
  // payment exists. An online charge the customer never finished is closed first, so the order is
  // paid once, by what was actually handed over (and `create` does not hand back that open row).
  events.on(DELIVERY_EVENT.DELIVERED, async (event) => {
    const { collected, orderId, courierUserId } = event.payload;
    if (collected === null || collected.amount <= 0) return;
    await runWithContext(systemContext(event.tenantId, `door:${event.id}`, 'uz'), async () => {
      await deps.payments.cancelOpenCharges(orderId, collected.method, 'Paid at the door');
      const payment = await deps.payments.create({ orderId, method: collected.method });
      // Only cash stays with the courier as a debt to the platform; the terminal pays it directly.
      const holder = collected.method === PAYMENT_METHOD.CASH ? courierUserId : undefined;
      await deps.payments.capture(payment.id, holder);
    });
  });
}
