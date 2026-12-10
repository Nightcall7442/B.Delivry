/**
 * Which side of an order the caller is on.
 */
import type { AuthenticatedUser } from '@bazar/auth';
import { PERMISSION } from '@bazar/constants';

/**
 * What a caller is to one order: its customer, or the desk. The stall the order was placed with is
 * not a party: the desk confirms, declines and follows every order, and the courier gathers the
 * goods at the counter.
 */
export interface OrderStanding {
  /** Staff see and move every order of the tenant (operators, admins). */
  staff: boolean;
  customer: boolean;
}

/**
 * The permission checks say what a role may do; this says to which orders. A route that only asks
 * for `order:update` must still find the caller to be the desk before anything moves.
 */
export function standingOn(user: AuthenticatedUser, order: { customerId: string }): OrderStanding {
  return {
    staff: user.permissions.includes(PERMISSION.ORDER_READ_ANY),
    customer: user.customerId !== undefined && user.customerId === order.customerId,
  };
}
