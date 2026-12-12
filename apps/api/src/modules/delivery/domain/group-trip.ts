/**
 * Cross-bazaar trips: one courier for several stalls of one bazaar. The group's first order leads;
 * the others follow its courier. Who still rides along, and who goes alone, in one place for the
 * confirm handler, the start-up recovery and the trip's pay.
 */
import { ORDER_STATUS, type OrderStatus } from '@bazar/constants';

/**
 * A leader a follower can still join: not closed, and its courier (if it has one yet) has not left
 * its stall — once the bag is on the way to the door, a stall added to the trip would be a second
 * trip back to the bazaar, unpaid.
 */
const JOINABLE_LEADER: readonly OrderStatus[] = [
  ORDER_STATUS.PENDING,
  ORDER_STATUS.CONFIRMED,
  ORDER_STATUS.SEARCHING_COURIER,
  ORDER_STATUS.COURIER_ASSIGNED,
  ORDER_STATUS.COURIER_ARRIVED_PICKUP,
  ORDER_STATUS.PICKING_UP,
];

export const canJoinLeader = (status: OrderStatus): boolean => JOINABLE_LEADER.includes(status);

/**
 * The order this one rides along with: the group's leader, while it can still be joined. Null for an
 * order outside a group, for the leader itself, and for a follower whose leader was cancelled,
 * failed or already left its stall — that follower is a trip of its own.
 */
export function leaderToJoin<T extends { id: string; status: OrderStatus }>(
  orderId: string,
  group: readonly T[],
): T | null {
  const [leader] = group;
  if (leader === undefined || leader.id === orderId || !canJoinLeader(leader.status)) return null;
  return leader;
}
