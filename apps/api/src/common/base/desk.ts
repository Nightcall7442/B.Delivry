/**
 * Who the desk is: the operators and admins who run the orders and the stalls.
 */
import type { AuthenticatedUser } from '@bazar/auth';
import { PERMISSION } from '@bazar/constants';
import type { RequestContext } from '../types/request-context.js';

/**
 * The desk is told apart by the one unscoped permission, `order:read_any`. Every other permission
 * is held by some customer or courier too, so none of them on its own says «staff».
 */
export const isDesk = (user: AuthenticatedUser): boolean =>
  user.permissions.includes(PERMISSION.ORDER_READ_ANY);

/** Jobs act as the platform; a person at the desk is `isDesk`; a token without a profile id is neither. */
export const isDeskContext = (context: RequestContext): boolean =>
  context.system === true || (context.user !== null && isDesk(context.user));
