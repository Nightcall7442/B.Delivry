/**
 * Queue names & job payload types (typed).
 */
import type { NotificationChannel } from '@bazar/constants';
import type { TemplateKey } from '@bazar/notifications';

/** Separate queues so a flood of location pings cannot starve payments. */
export const QUEUE = {
  DELIVERY: 'delivery',
  NOTIFICATIONS: 'notifications',
  PAYMENTS: 'payments',
  TRACKING: 'tracking',
  MAINTENANCE: 'maintenance',
  ANALYTICS: 'analytics',
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

export const JOB = {
  FIND_COURIER: 'find-courier',
  UPDATE_ETA: 'update-eta',
  SEND_NOTIFICATION: 'send-notification',
  PROCESS_PAYMENT: 'process-payment',
  PERSIST_LOCATIONS: 'persist-locations',
  CLEANUP: 'cleanup',
  ANALYTICS_SNAPSHOT: 'analytics-snapshot',
  DAILY_REPORTS: 'daily-reports',
  RUN_SUBSCRIPTIONS: 'run-subscriptions',
  EXPIRE_CASHBACK: 'expire-cashback',
  END_STALE_SALES: 'end-stale-sales',
  ORDER_REVIEW_DEADLINE: 'order-review-deadline',
  RESTORE_HIDDEN_PRODUCT: 'restore-hidden-product',
  SETTLE_SUBSTITUTION: 'settle-substitution',
  AUTOPILOT_SWEEP: 'autopilot-sweep',
} as const;

export type JobName = (typeof JOB)[keyof typeof JOB];

/** Every payload carries its tenant: a worker has no request to read it from. */
interface TenantJob {
  tenantId: string;
}

export interface FindCourierJob extends TenantJob {
  orderId: string;
  /** Widens on each attempt until COURIER_MAX_METERS. */
  radiusMeters: number;
  attempt: number;
  /**
   * When this run's first round went out (epoch ms): the search goes on until
   * COURIER_SEARCH_TTL_SECONDS after it. Absent on a run's first job, which sets it.
   */
  startedAt?: number;
  /**
   * Names one search run. The retry ids carry it, because BullMQ keeps finished jobs and drops an
   * add whose id it still holds: two runs for one order would otherwise share `…-2`, `…-3`, and the
   * second run's retries would vanish after its first round.
   */
  run?: string;
}

export type RunSubscriptionsJob = TenantJob;
export type ExpireCashbackJob = TenantJob;
export type EndStaleSalesJob = TenantJob;

/** An order's time with the desk ran out: escalate, or cancel, as the tenant's policy says. */
export interface OrderReviewDeadlineJob extends TenantJob {
  orderId: string;
}

/** A good taken off sale on a courier's report goes back on sale at `until`. */
export interface RestoreHiddenProductJob extends TenantJob {
  productId: string;
  until: string;
}

/** A substitution question's time is up: the desk's fallback stands, unless it was answered. */
export interface SettleSubstitutionJob extends TenantJob {
  askId: string;
  dueAt: string;
}

/**
 * Every minute: whatever a lost or early delayed job left undone — overdue review deadlines,
 * overdue substitution questions, hidden goods whose time is up.
 */
export type AutopilotSweepJob = TenantJob;

export interface UpdateEtaJob extends TenantJob {
  orderId: string;
}

export interface SendNotificationJob extends TenantJob {
  userId: string;
  template: TemplateKey;
  params: Record<string, string | number>;
  channel?: NotificationChannel;
  orderId?: string;
  deepLink?: string;
  imageUrl?: string;
  idempotencyKey?: string;
}

export interface ProcessPaymentJob extends TenantJob {
  paymentId: string;
  action: 'capture' | 'verify' | 'refund';
  amount?: number;
  reason?: string;
}

export interface PersistLocationsJob extends TenantJob {
  courierId: string;
  points: {
    lat: number;
    lng: number;
    heading?: number;
    speedKmh?: number;
    accuracyMeters?: number;
    recordedAt: string;
    orderId?: string;
  }[];
}

export interface CleanupJob {
  /** Which sweep to run; they share a queue but not a schedule. */
  target: 'carts' | 'otps' | 'sessions' | 'locations';
}

/**
 * The nightly jobs name no day on the schedule: the run works out the Tashkent day that just ended
 * (`jobs/report-day.ts`). A run by hand may name one, «2026-12-11».
 */
export interface AnalyticsSnapshotJob extends TenantJob {
  date?: string;
}

export interface DailyReportsJob extends TenantJob {
  date?: string;
}

/** Maps a job name to its payload, so enqueue sites cannot send the wrong shape. */
export interface JobPayloads {
  'find-courier': FindCourierJob;
  'update-eta': UpdateEtaJob;
  'send-notification': SendNotificationJob;
  'process-payment': ProcessPaymentJob;
  'persist-locations': PersistLocationsJob;
  cleanup: CleanupJob;
  'analytics-snapshot': AnalyticsSnapshotJob;
  'daily-reports': DailyReportsJob;
  'run-subscriptions': RunSubscriptionsJob;
  'expire-cashback': ExpireCashbackJob;
  'end-stale-sales': EndStaleSalesJob;
  'order-review-deadline': OrderReviewDeadlineJob;
  'restore-hidden-product': RestoreHiddenProductJob;
  'settle-substitution': SettleSubstitutionJob;
  'autopilot-sweep': AutopilotSweepJob;
}

/** Which queue each job runs on. */
export const JOB_QUEUE: Record<JobName, QueueName> = {
  'find-courier': QUEUE.DELIVERY,
  'update-eta': QUEUE.DELIVERY,
  'send-notification': QUEUE.NOTIFICATIONS,
  'process-payment': QUEUE.PAYMENTS,
  'persist-locations': QUEUE.TRACKING,
  cleanup: QUEUE.MAINTENANCE,
  'analytics-snapshot': QUEUE.ANALYTICS,
  'daily-reports': QUEUE.ANALYTICS,
  'run-subscriptions': QUEUE.MAINTENANCE,
  'expire-cashback': QUEUE.MAINTENANCE,
  'end-stale-sales': QUEUE.MAINTENANCE,
  // Order flow, like the courier search: not behind the nightly sweeps on the maintenance queue.
  'order-review-deadline': QUEUE.DELIVERY,
  'restore-hidden-product': QUEUE.MAINTENANCE,
  // A courier is waiting at the counter: order flow, not maintenance.
  'settle-substitution': QUEUE.DELIVERY,
  'autopilot-sweep': QUEUE.DELIVERY,
};
