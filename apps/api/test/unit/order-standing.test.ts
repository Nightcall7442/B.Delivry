/**
 * Orders are run by the desk: it confirms them, and declines one for a stall that cannot gather the
 * goods. The stall's vendor is not a party — they hold no order rights at all, of their own stall
 * or any other — and the customer may only cancel their own while the goods are still the stall's.
 */
import { ORDER_STATUS, type OrderStatus } from '@bazar/constants';
import { describe, expect, it } from 'vitest';
import {
  ConflictError,
  ForbiddenError,
  InvalidStateTransitionError,
} from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { OrdersService } from '../../src/modules/orders/service/orders.service.js';
import { contextAs, silentLogger } from '../support/index.js';

const asAdmin = contextAs(['ADMIN']);
const asOperator = contextAs(['OPERATOR']);
const asCustomer = contextAs(['CUSTOMER'], { customerId: 'cust-1' });
const asOtherCustomer = contextAs(['CUSTOMER'], { customerId: 'cust-2' });
/** The vendor the stall belongs to: an account with the VENDOR role and nothing to act through. */
const asStallVendor = contextAs(['VENDOR']);

function service(status: OrderStatus) {
  const moves: { from: OrderStatus; to: OrderStatus; actorId: string | null }[] = [];
  const published: string[] = [];
  let current = status;
  const order = () => ({
    id: 'o1',
    number: 'BZ-1',
    tenantId: 't1',
    customerId: 'cust-1',
    storeId: 'st1',
    addressCityId: 'city',
    paymentStatus: 'PENDING',
    scheduledFor: null,
    status: current,
  });
  const svc = new OrdersService({
    prisma: {
      customer: {
        async findUnique() {
          return { plusUntil: null };
        },
      },
    },
    repository: {
      async findById() {
        return order();
      },
      async applyStatus(_id: string, from: OrderStatus, to: OrderStatus, actorId: string | null) {
        moves.push({ from, to, actorId });
        current = to;
        return order();
      },
    },
    logger: silentLogger,
    events: {
      async publish(event: { name: string }) {
        published.push(event.name);
      },
    },
    decideOnPlacement: async () => false,
  } as never);
  return { svc, moves, published };
}

describe('confirming an order', () => {
  it('is the desk’s: an operator or an admin', async () => {
    for (const who of [asOperator, asAdmin]) {
      const { svc, moves } = service(ORDER_STATUS.PENDING);
      await runWithContext(who, () => svc.confirm('o1'));
      expect(moves).toEqual([
        expect.objectContaining({ from: ORDER_STATUS.PENDING, to: ORDER_STATUS.CONFIRMED }),
      ]);
    }
  });

  it('is refused to the stall’s own vendor, and to the customer', async () => {
    for (const who of [asStallVendor, asCustomer]) {
      const { svc, moves } = service(ORDER_STATUS.PENDING);
      await expect(runWithContext(who, () => svc.confirm('o1'))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(moves).toEqual([]);
    }
  });
});

describe('declining an order', () => {
  it('may be done by the desk for a stall that cannot gather the goods', async () => {
    for (const status of [
      ORDER_STATUS.PENDING,
      ORDER_STATUS.CONFIRMED,
      ORDER_STATUS.SEARCHING_COURIER,
      ORDER_STATUS.COURIER_ARRIVED_PICKUP,
    ]) {
      const { svc, moves, published } = service(status);
      await runWithContext(asOperator, () => svc.cancel('o1', 'Нет товара'));
      expect(moves[0]?.to).toBe(ORDER_STATUS.CANCELLED);
      expect(published).toContain('order.cancelled');
    }
  });

  it('is over once the courier has the goods', async () => {
    const { svc, moves } = service(ORDER_STATUS.PICKED_UP);
    await expect(
      runWithContext(asOperator, () => svc.cancel('o1', 'Передумали')),
    ).rejects.toBeInstanceOf(InvalidStateTransitionError);
    expect(moves).toEqual([]);
  });

  it('is refused to the stall’s own vendor and to a stranger', async () => {
    for (const who of [asStallVendor, asOtherCustomer]) {
      const { svc, moves } = service(ORDER_STATUS.PENDING);
      await expect(runWithContext(who, () => svc.cancel('o1', 'x'))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(moves).toEqual([]);
    }
  });

  it('still works for the customer of the order, and for the desk on anyone’s', async () => {
    for (const who of [asCustomer, asAdmin]) {
      const { svc, moves } = service(ORDER_STATUS.CONFIRMED);
      await runWithContext(who, () => svc.cancel('o1', 'Передумал'));
      expect(moves[0]?.to).toBe(ORDER_STATUS.CANCELLED);
    }
  });
});

describe('the status override', () => {
  it('is the desk’s alone: a vendor, even of that stall, cannot force a status', async () => {
    const { svc, moves } = service(ORDER_STATUS.CONFIRMED);
    await expect(
      runWithContext(asStallVendor, () =>
        svc.changeStatusAsStaff('o1', ORDER_STATUS.SEARCHING_COURIER),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(moves).toEqual([]);

    await runWithContext(asAdmin, () =>
      svc.changeStatusAsStaff('o1', ORDER_STATUS.SEARCHING_COURIER),
    );
    expect(moves).toHaveLength(1);
  });

  it('confirms as the desk’s button does, so the courier search starts', async () => {
    const { svc, moves, published } = service(ORDER_STATUS.PENDING);
    await runWithContext(asOperator, () => svc.changeStatusAsStaff('o1', ORDER_STATUS.CONFIRMED));
    expect(moves.map((move) => move.to)).toEqual([ORDER_STATUS.CONFIRMED]);
    expect(published).toEqual(['order.status_changed', 'order.confirmed']);
  });

  it('never marks an order delivered: the handover is the trip’s, where the money is booked', async () => {
    const { svc, moves, published } = service(ORDER_STATUS.COURIER_ARRIVED);
    await expect(
      runWithContext(asOperator, () => svc.changeStatusAsStaff('o1', ORDER_STATUS.DELIVERED)),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(moves).toEqual([]);
    expect(published).toEqual([]);
  });
});
