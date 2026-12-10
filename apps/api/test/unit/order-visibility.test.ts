/**
 * Who sees and hears an order. The stall's vendor is not a party to it any more: the desk runs the
 * orders, so a VENDOR account lists none, marks no invoice paid and hears no store room. Whoever may
 * read an order — its customer, its courier, the desk — reads it whole. An account that is a vendor
 * and also somebody's customer keeps its own purchases, nothing of the stall's.
 */
import { effectivePermissions } from '@bazar/auth';
import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../src/common/errors/index.js';
import { toOrderDto } from '../../src/common/dto/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { OrdersService } from '../../src/modules/orders/service/orders.service.js';
import { canJoinRoom } from '../../src/websocket/auth.js';

const as = (roles: string[], ids: Record<string, string> = {}) => {
  const user = {
    id: `user-${roles.join('-')}`,
    tenantId: 't1',
    roles,
    permissions: effectivePermissions(roles as never),
    ...ids,
  };
  return {
    user: user as never,
    context: { ...systemContext('t1', 'r1', 'ru'), system: undefined, user } as never,
  };
};
/** The vendor the stall belongs to: the VENDOR role grants nothing. */
const stall = as(['VENDOR']);
const desk = as(['ADMIN']);
const operator = as(['OPERATOR']);
const customer = as(['CUSTOMER'], { customerId: 'cust-1' });
const courier = as(['COURIER'], { courierId: 'courier-1' });
const ownerWhoAlsoOrders = as(['VENDOR', 'CUSTOMER'], { customerId: 'cust-9' });

const row = (over: Record<string, unknown> = {}) =>
  ({
    id: 'o1',
    tenantId: 't1',
    number: 'BZ-1',
    status: 'CONFIRMED',
    customerId: 'cust-1',
    storeId: 'st1',
    courierId: 'courier-1',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    subtotal: 30000,
    deliveryFee: 12107,
    serviceFee: 1000,
    discount: 0,
    total: 43107,
    currency: 'UZS',
    addressCityId: 'city',
    addressFormatted: 'Ургенч, ул. Аль-Хорезми, 12, кв. 5',
    addressStreet: 'ул. Аль-Хорезми',
    addressHouse: '12',
    addressApartment: '5',
    addressEntrance: '2',
    addressFloor: '3',
    addressLandmark: 'у аптеки',
    addressInstructions: 'код домофона 1234',
    addressLat: 41.55,
    addressLng: 60.63,
    paymentMethod: 'CASH',
    paymentStatus: 'PENDING',
    comment: 'позвоните у подъезда',
    vendorComment: 'побольше зелени',
    substitutionPolicy: 'CALL',
    recipientName: 'Мама',
    recipientPhone: '+998901112233',
    groupId: null,
    dueAt: null,
    scheduledFor: null,
    promisedAt: null,
    etaAt: null,
    placedAt: new Date(0),
    deliveredAt: null,
    cancelledAt: null,
    cancelReason: null,
    items: [],
    statusHistory: [{ status: 'CONFIRMED', at: new Date(0), actorId: 'staff-7', comment: null }],
    delivery: null,
    customer: { id: 'cust-1', userId: 'u-c', user: { firstName: 'Бобур', phone: '+998905551122' } },
    store: {
      id: 'st1',
      vendorId: 'vendor-stall',
      name: { ru: 'Тандыр-нон' },
      type: 'BAZAAR_STALL',
      status: 'ACTIVE',
      rating: 4.8,
      logoUrl: null,
      phone: null,
      standNumber: null,
      address: null,
      lat: 41.55,
      lng: 60.63,
    },
    ...over,
  }) as never;

const dtoFor = (who: { context: never }) => runWithContext(who.context, () => toOrderDto(row()));

describe('the order as each party sees it', () => {
  it('is whole for the customer, the desk and the order’s own courier', () => {
    for (const who of [customer, desk, operator, courier]) {
      const dto = dtoFor(who);
      expect(dto.customer?.phone).toBe('+998905551122');
      expect(dto.address.formatted).toContain('Аль-Хорезми');
      expect(dto.recipientPhone).toBe('+998901112233');
      expect(dto.comment).toBe('позвоните у подъезда');
      expect(dto.statusHistory[0]?.actorId).toBe('staff-7');
      expect(dto.vendorComment).toBe('побольше зелени');
    }
  });

  it('maps without a user (webhooks, jobs) as before', () => {
    expect(toOrderDto(row()).customer?.phone).toBe('+998905551122');
  });
});

function ordersService(rows: { filters: unknown[] }) {
  return new OrdersService({
    repository: {
      async list(filters: unknown) {
        rows.filters.push(filters);
        return { items: [], pagination: {} };
      },
      async findById() {
        return row({ paymentMethod: 'INVOICE' });
      },
    },
    logger: { error() {}, warn() {}, info() {}, debug() {} },
    events: { async publish() {} },
    autoConfirm: async () => false,
  } as never);
}

describe('the orders list', () => {
  it('is none of the stall’s vendor’s business', async () => {
    const seen = { filters: [] as unknown[] };
    await expect(
      runWithContext(stall.context, () => ordersService(seen).list({ storeId: 'st1' } as never)),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(seen.filters).toEqual([]);
  });

  it('keeps an owner who also orders to their own purchases, even with a storeId', async () => {
    const seen = { filters: [] as unknown[] };
    await runWithContext(ownerWhoAlsoOrders.context, () =>
      ordersService(seen).list({ storeId: 'st1' } as never),
    );
    expect(seen.filters[0]).toMatchObject({ customerId: 'cust-9', storeId: 'st1' });
    expect(seen.filters[0]).not.toHaveProperty('vendorId');
  });

  it('keeps an ordinary customer to their own, whatever they name', async () => {
    const seen = { filters: [] as unknown[] };
    await runWithContext(customer.context, () =>
      ordersService(seen).list({ storeId: 'st1', customerId: 'cust-2' } as never),
    );
    expect(seen.filters[0]).toMatchObject({ customerId: 'cust-1' });
  });

  it('gives the desk the board as asked', async () => {
    const seen = { filters: [] as unknown[] };
    await runWithContext(operator.context, () =>
      ordersService(seen).list({ storeId: 'st1' } as never),
    );
    expect(seen.filters[0]).toEqual({ storeId: 'st1' });
  });
});

describe('marking an invoice paid', () => {
  it('is the desk’s: the stall’s vendor is refused', async () => {
    const svc = ordersService({ filters: [] });
    await expect(
      runWithContext(stall.context, () => svc.markInvoicePaid('o1')),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      runWithContext(desk.context, () => svc.markInvoicePaid('o1')),
    ).resolves.toBeDefined();
  });
});

describe('the store room of the socket', () => {
  const join = (who: { user: never }, room: string) =>
    canJoinRoom(who.user, room, async () => false);

  it('is the desk’s alone: not the stall’s vendor, not a customer', async () => {
    expect(await join(desk, 'store:st1')).toBe(true);
    expect(await join(operator, 'store:st1')).toBe(true);
    expect(await join(stall, 'store:st1')).toBe(false);
    expect(await join(customer, 'store:st1')).toBe(false);
    expect(await join(courier, 'store:st1')).toBe(false);
  });
});
