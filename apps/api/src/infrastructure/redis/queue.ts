/**
 * Queue abstraction (enqueue, schedule, retry). Backing: BullMQ — see jobs/.
 */
import { isDeepStrictEqual } from 'node:util';
import { Queue, type Job, type JobsOptions } from 'bullmq';
import type { RedisConfig } from '../../config/index.js';
import type { Logger } from '../logger/index.js';
import type { RedisClient } from './redis.client.js';

export interface EnqueueOptions {
  /** Same id twice = one job. The guard against double courier searches. */
  jobId?: string;
  delayMs?: number;
  attempts?: number;
  priority?: number;
}

export interface JobQueue {
  enqueue<T>(queue: string, name: string, payload: T, options?: EnqueueOptions): Promise<void>;
  /** Repeatable job, cron in the Asia/Tashkent zone. */
  schedule<T>(queue: string, name: string, payload: T, cron: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * BullMQ refuses a custom job id with a colon (it is Redis' key separator), and every id here is
 * written as `name:orderId:...`. A refused id means the job is never queued — in production a
 * confirmed order never got its courier search.
 */
export const bullJobId = (id: string): string => id.replaceAll(':', '-');

const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  // Exponential backoff: a provider that is down stays down for a minute, and
  // hammering it makes it worse.
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 3600, count: 1000 },
  // Failures are kept long enough to be looked at on the next working day.
  removeOnFail: { age: 7 * 24 * 3600 },
};

export class BullQueue implements JobQueue {
  private readonly queues = new Map<string, Queue>();

  constructor(
    private readonly connection: RedisClient,
    private readonly config: RedisConfig,
    private readonly logger: Logger,
  ) {}

  private queue(name: string): Queue {
    const existing = this.queues.get(name);
    if (existing !== undefined) return existing;
    const queue = new Queue(name, {
      connection: this.connection,
      prefix: `${this.config.keyPrefix}bull`,
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
    this.queues.set(name, queue);
    return queue;
  }

  async enqueue<T>(
    queueName: string,
    name: string,
    payload: T,
    options: EnqueueOptions = {},
  ): Promise<void> {
    await this.queue(queueName).add(name, payload, {
      ...(options.jobId !== undefined ? { jobId: bullJobId(options.jobId) } : {}),
      ...(options.delayMs !== undefined ? { delay: options.delayMs } : {}),
      ...(options.attempts !== undefined ? { attempts: options.attempts } : {}),
      ...(options.priority !== undefined ? { priority: options.priority } : {}),
    });
    this.logger.debug({ queue: queueName, name, jobId: options.jobId }, 'job enqueued');
  }

  async schedule<T>(queueName: string, name: string, payload: T, cron: string): Promise<void> {
    const queue = this.queue(queueName);
    const next = await queue.add(name, payload, {
      repeat: { pattern: cron, tz: 'Asia/Tashkent' },
      // Repeatable jobs are re-registered on every boot; a stable id keeps
      // restarts from stacking up duplicate schedules. BullMQ keys a schedule by this id, its
      // name, cron and zone — not its payload, so a new payload is the same schedule. Production
      // already holds the schedules under this id: changing it would leave the old ones running
      // beside the new.
      jobId: bullJobId(`repeat:${name}`),
    });
    await this.refreshPayload(queue, next, payload);
  }

  /**
   * Re-adding a schedule leaves its queued next run as it was first written, and every later run
   * is copied from the one before: a payload changed in a deploy (the nightly reports' frozen date,
   * taken out) would never reach a run. The queued run takes this boot's payload instead.
   */
  private async refreshPayload<T>(queue: Queue, next: Job | undefined, payload: T): Promise<void> {
    if (next?.id === undefined) return;
    // Boot registers every schedule: a payload that could not be refreshed keeps the old one for a
    // night, which is no reason for the server not to start.
    try {
      const queued = await queue.getJob(next.id);
      if (queued === undefined || isDeepStrictEqual(queued.data, payload)) return;
      await queued.updateData(payload);
      this.logger.info({ queue: queue.name, name: next.name }, 'schedule payload replaced');
    } catch (error) {
      this.logger.warn({ err: error, queue: queue.name, name: next.name }, 'schedule payload kept');
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
    this.queues.clear();
  }
}
