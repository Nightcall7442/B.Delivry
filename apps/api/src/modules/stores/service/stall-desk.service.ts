/**
 * What a customer asks of a stall — a lower price (haggle), a photo of the good (looks) — is
 * answered by the desk: the stall does not work in the system, and the desk runs every stall.
 */
import { PERMISSION } from '@bazar/constants';
import { WS_EVENT, type ServerEvents } from '@bazar/types';
import type { PrismaClient } from '@prisma/client';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import { isDesk } from '../../../common/base/desk.js';
import { NotFoundError } from '../../../common/errors/domain.errors.js';
import type { JobQueue } from '../../../infrastructure/redis/queue.js';
import type { RealtimePublisher } from '../../../infrastructure/redis/realtime-events.js';
import { room } from '../../../websocket/rooms.js';

export interface StallDeskServiceDeps extends ServiceDeps {
  prisma: PrismaClient;
  queue: JobQueue;
  realtime: RealtimePublisher;
}

type DeskRequest = ServerEvents[typeof WS_EVENT.OPERATOR_REQUEST];

export abstract class StallDeskService extends BaseService {
  protected readonly prisma: PrismaClient;
  protected readonly queue: JobQueue;
  protected readonly realtime: RealtimePublisher;

  constructor(deps: StallDeskServiceDeps) {
    super(deps);
    this.prisma = deps.prisma;
    this.queue = deps.queue;
    this.realtime = deps.realtime;
  }

  /** The request lands on the board of the stall's city at once: someone at the desk takes it. */
  protected async notifyDesk(request: DeskRequest): Promise<void> {
    await this.realtime.emit(room.operator(request.cityId), WS_EVENT.OPERATOR_REQUEST, request);
  }

  /** The desk answers for every stall: it holds store:write, and is whoever may read every order. */
  protected isStallDesk(): boolean {
    const user = this.currentUser();
    return user.permissions.includes(PERMISSION.STORE_WRITE) && isDesk(user);
  }

  protected assertStallDesk(): void {
    this.authorize(PERMISSION.STORE_WRITE);
    this.assertDesk('Requests to a stall are answered by the desk');
  }

  /** A stall of this tenant (else 404), and a caller who answers for it (else 403). */
  protected async assertStoreAccess(storeId: string): Promise<void> {
    const store = await this.prisma.store.findFirst({
      where: { id: storeId, tenantId: this.tenantId() },
      select: { tenantId: true },
    });
    if (store === null) throw new NotFoundError('Store', storeId);
    this.assertStallDesk();
  }
}
