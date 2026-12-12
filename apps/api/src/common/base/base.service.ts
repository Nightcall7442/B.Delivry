/**
 * Abstract service base (logger, event publisher).
 */
import type { Permission } from '@bazar/constants';
import { can, type ResourceRef } from '@bazar/auth';
import type { EventBus, DomainEvent } from '../../events/event-bus.js';
import type { Logger } from '../../infrastructure/logger/index.js';
import { ForbiddenError, UnauthorizedError } from '../errors/index.js';
import { requireContext } from '../tenant/tenant-context.js';
import type { RequestContext } from '../types/request-context.js';
import { isDesk } from './desk.js';

export interface ServiceDeps {
  logger: Logger;
  events: EventBus;
}

/**
 * Services hold the business rules. They read the caller from the ambient
 * request context, authorize with the same `can()` the admin UI uses, and
 * publish domain events instead of calling other modules directly.
 */
export abstract class BaseService {
  protected readonly logger: Logger;
  protected readonly events: EventBus;

  constructor(deps: ServiceDeps) {
    this.logger = deps.logger;
    this.events = deps.events;
  }

  protected context(): RequestContext {
    return requireContext();
  }

  protected tenantId(): string {
    return this.context().tenantId;
  }

  /** Throws 401 on anonymous callers, so services never see a null user. */
  protected currentUser() {
    const user = this.context().user;
    if (user === null) throw new UnauthorizedError();
    return user;
  }

  /**
   * The caller's own customer profile. A token without one (the desk, a courier) has no basket,
   * address book or haggle of its own: 403, not an empty answer.
   */
  protected callerCustomerId(): string {
    const customerId = this.currentUser().customerId;
    if (customerId === undefined) throw new ForbiddenError('Customer profile required');
    return customerId;
  }

  /**
   * The caller is the desk (operators, admins). A job is not: it is the platform, which the
   * call sites that let it through say so on their own.
   */
  protected isDesk(): boolean {
    const user = this.context().user;
    return user !== null && isDesk(user);
  }

  /** Throws 401 on anonymous callers and 403, with `message`, on anyone but the desk. */
  protected assertDesk(message: string): void {
    if (!isDesk(this.currentUser())) throw new ForbiddenError(message);
  }

  /**
   * For what only the platform does on its own (the clock, a courier's report acted on): no
   * person may ask for it over HTTP, whatever their permissions.
   */
  protected assertSystem(message: string): void {
    if (this.context().system !== true) throw new ForbiddenError(message);
  }

  /**
   * The one authorization call. `resource` carries the owner ids of the record
   * being touched; omit it only for genuinely unscoped actions.
   */
  protected authorize(permission: Permission, resource?: ResourceRef): void {
    // Jobs run as the platform itself: no user, every permission.
    if (this.context().system === true) return;
    const user = this.currentUser();
    if (!can(user, permission, resource)) {
      throw new ForbiddenError(`Missing permission: ${permission}`, {
        meta: { permission, userId: user.id },
      });
    }
  }

  /**
   * Publish after the write has committed. Handlers send notifications and
   * enqueue jobs, and there is no undoing an SMS if the transaction rolls back.
   */
  protected async publish(event: DomainEvent): Promise<void> {
    await this.events.publish(event);
  }
}
