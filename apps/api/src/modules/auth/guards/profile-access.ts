/**
 * Which profiles a person may still act through.
 *
 * `User.status` is only half of an account: the customer and courier profiles carry their own flags
 * (blockedAt, suspended, not yet verified), and none of them stopped anyone while the profile id
 * simply rode on the token. A vendor profile never rides on it: stalls are run by the desk. Every token is built from these, and the services use the same predicates
 * so a decision takes hold at once instead of at the next login.
 */

/** A blocked customer cannot shop, apply as a neighbour courier or touch their profile. */
export const customerMayShop = (customer: { blockedAt: Date | null }): boolean =>
  customer.blockedAt === null;

/** A courier works only once the desk has verified them, and not while suspended. */
export const courierMayWork = (courier: { status: string; verifiedAt: Date | null }): boolean =>
  courier.status !== 'SUSPENDED' && courier.verifiedAt !== null;

export interface ProfileRows {
  customer: { id: string; blockedAt: Date | null } | null;
  courier: { id: string; status: string; verifiedAt: Date | null } | null;
}

export interface ProfileIds {
  customerId: string | null;
  courierId: string | null;
}

/** The profile ids a token may carry: a profile the desk has shut is left off, never "the desk". */
export function activeProfileIds(rows: ProfileRows): ProfileIds {
  return {
    customerId: rows.customer !== null && customerMayShop(rows.customer) ? rows.customer.id : null,
    courierId: rows.courier !== null && courierMayWork(rows.courier) ? rows.courier.id : null,
  };
}
