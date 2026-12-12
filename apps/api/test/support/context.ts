/**
 * Who is calling, for unit tests: a signed-in caller, nobody, or the platform itself.
 */
import { effectivePermissions, type AuthenticatedUser } from '@bazar/auth';
import type { Role } from '@bazar/constants';
import { systemContext, type RequestContext } from '../../src/common/types/request-context.js';

/** The tenant every unit test lives in unless it is testing tenancy itself. */
export const TENANT = 't1';

/**
 * Ids a caller carries besides its roles: `customerId`, `courierId`. Older fixtures still set a
 * `vendorId` the API no longer reads; it rides along so those tests keep proving it is ignored.
 */
export type CallerIds = Record<string, string>;

export interface ContextOptions {
  tenantId?: string;
  /** Defaults to one derived from the roles, so two callers with the same roles are one person. */
  userId?: string;
}

const request = (tenantId: string, user: AuthenticatedUser | null): RequestContext => ({
  requestId: 'r1',
  tenantId,
  locale: 'ru',
  user,
  ip: null,
  userAgent: null,
  startedAt: new Date(),
});

/**
 * A signed-in caller holding exactly the permissions its roles grant — the same
 * `effectivePermissions` the login path uses, so a test cannot hand out more than a token would.
 */
export function contextAs(
  roles: readonly string[],
  ids: CallerIds = {},
  { tenantId = TENANT, userId }: ContextOptions = {},
): RequestContext {
  const user = {
    id: userId ?? `user-${roles.join('-')}`,
    tenantId,
    roles: [...roles],
    permissions: effectivePermissions(roles as Role[]),
    ...ids,
  };
  // No session or locale: nothing under test reads them, and leaving them out keeps it that way.
  return request(tenantId, user as AuthenticatedUser);
}

/** Nobody signed in: a public endpoint's caller. */
export const anonymousIn = (tenantId: string = TENANT): RequestContext => request(tenantId, null);

/** The platform itself — a job, the clock — acting in the test tenant; no permission check applies. */
export const platform = (tenantId: string = TENANT): RequestContext =>
  systemContext(tenantId, 'r1', 'ru');
