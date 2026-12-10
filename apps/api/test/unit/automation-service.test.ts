/**
 * The autopilot around the rules: off keeps the old cash switch and writes nothing; shadow writes
 * every decision but never acts; live confirms what its rules pass. An order left to a person gets
 * one clock, started once; when it runs out the policy's fallback runs — and a run that comes early,
 * or finds the order already answered, does nothing. A person's call is set beside the machine's.
 */
import { effectivePermissions } from '@bazar/auth';
import type { OrderConfirmPolicy } from '@bazar/types';
import { describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { MemoryCache } from '../../src/infrastructure/redis/cache.js';
import { AutomationService } from '../../src/modules/automation/index.js';
import type { OrderSnapshot } from '../../src/modules/automation/repository/automation.repository.js';

const NOW = new Date(Date.UTC(2026, 11, 10, 9, 0));
const system = systemContext('t1', 'r1', 'ru');
const as = (roles: string[]) =>
  ({
    ...system,
    system: undefined,
    user: {
      id: `user-${roles.join('-')}`,
      tenantId: 't1',
      roles,
      permissions: effectivePermissions(roles as never),
    },
  }) as never;

interface World {
  policy?: Partial<OrderConfirmPolicy>;
  sensors?: Record<string, unknown>;
  substitutions?: Record<string, unknown>;
  /** The stored row's version; a save over another version loses. */
  version?: number;
  order?: Partial<OrderSnapshot>;
  delivered?: number;
  legacy?: boolean;
}

function setup(world: World = {}) {
  const order: OrderSnapshot = {
    id: 'o1',
    number: 'B-1',
    status: 'PENDING',
    customerId: 'c1',
    cityId: 'tashkent',
    total: 20_000_000,
    paymentMethod: 'CASH',
    paymentStatus: 'PENDING',
    itemCount: 3,
    placedAt: new Date(NOW.getTime() - 7 * 60_000),
    groupId: null,
    ...world.order,
  };
  const decisions = new Map<string, Record<string, unknown>>();
  const enqueued: { name: string; payload: unknown; options: unknown }[] = [];
  const emitted: { room: string; event: string; data: unknown }[] = [];
  const saved: unknown[] = [];

  const repository = {
    async policy() {
      return world.policy === undefined
        ? null
        : {
            orderConfirm: world.policy,
            sensors: world.sensors ?? {},
            substitutions: world.substitutions ?? {},
            version: world.version ?? 3,
            updatedAt: NOW,
          };
    },
    async savePolicy(
      policy: {
        orderConfirm: OrderConfirmPolicy;
        sensors: Record<string, unknown>;
        substitutions: Record<string, unknown>;
      },
      _userId: string | null,
      expectedVersion: number | null,
    ) {
      const current = world.policy === undefined ? null : (world.version ?? 3);
      if (current !== expectedVersion) return false;
      saved.push(policy);
      world.policy = policy.orderConfirm;
      world.sensors = policy.sensors;
      world.substitutions = policy.substitutions;
      world.version = (current ?? 0) + 1;
      return true;
    },
    async isCustomerOf(_orderId: string, userId: string) {
      return userId === 'customer-user';
    },
    async overdueDecisions(now: Date) {
      return [...decisions.entries()]
        .filter(
          ([, row]) =>
            row['dueAt'] instanceof Date &&
            (row['dueAt'] as Date) <= now &&
            row['escalatedAt'] === undefined &&
            row['humanVerdict'] === undefined,
        )
        .map(([subjectId, row]) => ({ subjectId, dueAt: row['dueAt'] as Date }));
    },
    async order() {
      return order;
    },
    async customerRecord() {
      return { delivered: world.delivered ?? 5, problems: 0 };
    },
    async upsertDecision(input: { subjectId: string }) {
      decisions.set(input.subjectId, { ...decisions.get(input.subjectId), ...input });
    },
    async markReady(subjectId: string, readyAt: Date, dueAt: Date | null) {
      const row = decisions.get(subjectId);
      if (row !== undefined && row['readyAt'] === undefined) Object.assign(row, { readyAt, dueAt });
    },
    async markEscalated(subjectId: string, at: Date) {
      const row = decisions.get(subjectId);
      if (row !== undefined && row['escalatedAt'] === undefined) row['escalatedAt'] = at;
    },
    async recordHuman(subjectId: string, verdict: string, at: Date) {
      const row = decisions.get(subjectId);
      if (row === undefined || row['humanVerdict'] !== undefined) return false;
      Object.assign(row, { humanVerdict: verdict, humanAt: at });
      return true;
    },
  };

  const service = new AutomationService({
    logger: { error() {}, warn() {}, info() {}, debug() {} } as never,
    events: { async publish() {} } as never,
    repository: repository as never,
    cache: new MemoryCache(),
    queue: {
      async enqueue(_queue: string, name: string, payload: unknown, options: unknown) {
        enqueued.push({ name, payload, options });
      },
    } as never,
    realtime: {
      async emit(room: string, event: string, data: unknown) {
        emitted.push({ room, event, data });
      },
    } as never,
    legacyAutoConfirm: async () => world.legacy ?? false,
    now: () => NOW,
  });
  const run = <T>(fn: () => Promise<T>, context: never = system as never) =>
    runWithContext(context, fn);
  return { service, run, order, decisions, enqueued, emitted, saved };
}

describe('deciding a new order', () => {
  it('off: writes nothing, keeps the old cash switch, and watches nothing', async () => {
    const legacy = setup({ policy: { mode: 'off' }, legacy: true });
    expect(await legacy.run(() => legacy.service.decideOrder('o1'))).toBe(true);
    expect(legacy.decisions.size).toBe(0);
    expect(legacy.enqueued).toHaveLength(0);

    const plain = setup({ policy: { mode: 'off' } });
    expect(await plain.run(() => plain.service.decideOrder('o1'))).toBe(false);
    expect(plain.decisions.size).toBe(0);
    expect(plain.enqueued).toHaveLength(0);
  });

  it('shadow: writes the verdict down but leaves the order to a person', async () => {
    const { service, run, decisions, enqueued } = setup();
    expect(await run(() => service.decideOrder('o1'))).toBe(false);
    expect(decisions.get('o1')).toMatchObject({
      mode: 'shadow',
      verdict: 'confirm',
      reasons: [],
      policyVersion: 0,
      readyAt: NOW,
      dueAt: new Date(NOW.getTime() + 5 * 60_000),
    });
    expect(enqueued).toEqual([
      {
        name: 'order-review-deadline',
        payload: { tenantId: 't1', orderId: 'o1', dueAt: '2026-12-10T09:05:00.000Z' },
        options: { jobId: 'review-deadline:o1', delayMs: 300_000 },
      },
    ]);
  });

  it('live: confirms what the rules pass, writes it down, and keeps a net under the confirm', async () => {
    const { service, run, decisions, enqueued } = setup({ policy: { mode: 'live' } });
    expect(await run(() => service.decideOrder('o1'))).toBe(true);
    expect(decisions.get('o1')).toMatchObject({
      mode: 'live',
      verdict: 'confirm',
      policyVersion: 3,
    });
    // Not the desk's turn (no readyAt), but a timer: should the confirm fail, the order is seen.
    expect(decisions.get('o1')?.['readyAt']).toBeUndefined();
    expect(enqueued.map((job) => job.name)).toEqual(['order-review-deadline']);
  });

  it('live: one stall of a cross-bazaar trip goes to a person', async () => {
    const { service, run, decisions } = setup({
      policy: { mode: 'live' },
      order: { groupId: 'g1' },
    });
    expect(await run(() => service.decideOrder('o1'))).toBe(false);
    expect(decisions.get('o1')).toMatchObject({
      verdict: 'review',
      reasons: [{ code: 'group_order' }],
    });
  });

  it('live: a new customer goes to a person, with the reason and a clock', async () => {
    const { service, run, decisions, enqueued } = setup({ policy: { mode: 'live' }, delivered: 0 });
    expect(await run(() => service.decideOrder('o1'))).toBe(false);
    expect(decisions.get('o1')).toMatchObject({
      verdict: 'review',
      reasons: [{ code: 'new_customer', actual: 0, limit: 1 }],
    });
    expect(enqueued).toHaveLength(1);
  });

  it('live: an unpaid card order waits, and confirms itself when its money arrives', async () => {
    const { service, run, decisions, enqueued } = setup({
      policy: { mode: 'live' },
      order: { paymentMethod: 'CARD' },
    });
    expect(await run(() => service.decideOrder('o1'))).toBe(false);
    expect(decisions.get('o1')).toMatchObject({ verdict: 'wait' });
    // Waiting for the customer's money is not the desk's time.
    expect(enqueued).toHaveLength(0);

    expect(await run(() => service.decideOrder('o1', 'AUTHORIZED'))).toBe(true);
    expect(decisions.get('o1')).toMatchObject({ verdict: 'confirm' });
  });

  it('leaves an order that is no longer waiting alone', async () => {
    const { service, run, decisions } = setup({
      policy: { mode: 'live' },
      order: { status: 'CONFIRMED' },
    });
    expect(await run(() => service.decideOrder('o1'))).toBe(false);
    expect(decisions.size).toBe(0);
  });

  it('never lets a broken rule cost the customer their order', async () => {
    const { service, run } = setup({ policy: { mode: 'live' } });
    (
      service as unknown as { repository: { customerRecord: () => never } }
    ).repository.customerRecord = () => {
      throw new Error('database gone');
    };
    expect(await run(() => service.decideOrder('o1'))).toBe(false);
  });
});

describe('the deadline', () => {
  const due = new Date(NOW.getTime() - 1000);

  it('does nothing when it comes early or the order was answered', async () => {
    const early = setup();
    expect(
      await early.run(() => early.service.onDeadline('o1', new Date(NOW.getTime() + 60_000))),
    ).toBe('none');
    const answered = setup({ order: { status: 'CONFIRMED' } });
    expect(await answered.run(() => answered.service.onDeadline('o1', due))).toBe('none');
    expect([...early.emitted, ...answered.emitted]).toHaveLength(0);
  });

  it('escalate: alerts the city’s desk and marks the decision', async () => {
    const { service, run, decisions, emitted } = setup();
    await run(() => service.decideOrder('o1'));
    expect(await run(() => service.onDeadline('o1', due))).toBe('escalated');
    expect(emitted).toEqual([
      {
        room: 'operator:tashkent',
        event: 'operator.attention',
        data: {
          kind: 'order.overdue',
          orderId: 'o1',
          number: 'B-1',
          cityId: 'tashkent',
          waitedMinutes: 7,
        },
      },
    ]);
    expect(decisions.get('o1')).toMatchObject({ escalatedAt: NOW });
  });

  it('cancel: hands the order back to be cancelled, alerting nobody, and marks it', async () => {
    const { service, run, emitted, decisions } = setup({ policy: { fallback: 'cancel' } });
    await run(() => service.decideOrder('o1'));
    expect(await run(() => service.onDeadline('o1', due))).toBe('cancel');
    expect(emitted).toHaveLength(0);
    expect(decisions.get('o1')).toMatchObject({ escalatedAt: NOW });
  });

  it('the sweep finds deadlines whose job was lost, once', async () => {
    const { service, run, emitted } = setup({ policy: { reviewMinutes: 1 } });
    await run(() => service.decideOrder('o1'));
    // Not due yet: nothing. A minute past the deadline the job never ran: the sweep acts in its
    // place, and only once.
    expect(await run(() => service.sweepDeadlines())).toEqual([]);
    expect(emitted).toHaveLength(0);
    (service as unknown as { now: () => Date }).now = () => new Date(NOW.getTime() + 2 * 60_000);
    expect(await run(() => service.sweepDeadlines())).toEqual([]);
    expect(emitted.map((entry) => entry.event)).toEqual(['operator.attention']);
    expect(await run(() => service.sweepDeadlines())).toEqual([]);
    expect(emitted).toHaveLength(1);

    const cancelling = setup({ policy: { reviewMinutes: 1, fallback: 'cancel' } });
    await cancelling.run(() => cancelling.service.decideOrder('o1'));
    (cancelling.service as unknown as { now: () => Date }).now = () =>
      new Date(NOW.getTime() + 2 * 60_000);
    expect(await cancelling.run(() => cancelling.service.sweepDeadlines())).toEqual(['o1']);
  });
});

describe('a person’s call', () => {
  it('is the desk’s move, set beside the machine’s once', async () => {
    const { service, run, decisions } = setup();
    await run(() => service.decideOrder('o1'));
    await run(() => service.recordMove('o1', 'cancel', 'operator-user'));
    await run(() => service.recordMove('o1', 'confirm', 'operator-user'));
    expect(decisions.get('o1')).toMatchObject({ humanVerdict: 'cancel', humanAt: NOW });
  });

  it('is not the platform’s own move, nor the customer’s', async () => {
    const { service, run, decisions } = setup();
    await run(() => service.decideOrder('o1'));
    await run(() => service.recordMove('o1', 'confirm', null));
    await run(() => service.recordMove('o1', 'cancel', 'customer-user'));
    expect(decisions.get('o1')?.['humanVerdict']).toBeUndefined();
  });
});

describe('the policy', () => {
  it('is read by the desk and changed only by those who configure the platform', async () => {
    const { service, run, saved } = setup();
    expect((await run(() => service.getPolicy(), as(['OPERATOR']))).orderConfirm.mode).toBe(
      'shadow',
    );
    await expect(
      run(
        () => service.updatePolicy({ orderConfirm: { mode: 'live' } as OrderConfirmPolicy }),
        as(['OPERATOR']),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(run(() => service.getPolicy(), as(['CUSTOMER']))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(saved).toHaveLength(0);
  });

  it('is saved whole, with defaults filled, and read back fresh', async () => {
    const { service, run, saved } = setup();
    const after = await run(
      () =>
        service.updatePolicy({
          orderConfirm: { mode: 'live', maxTotal: null } as OrderConfirmPolicy,
        }),
      as(['ADMIN']),
    );
    expect(saved[0]).toMatchObject({
      orderConfirm: { mode: 'live', maxTotal: null, reviewMinutes: 5 },
      sensors: { hideMissingHours: 3, scalePhotoMinutes: 90, courierLooks: true },
    });
    expect(after.orderConfirm).toMatchObject({ mode: 'live', maxTotal: null });
  });

  it('changes one part and keeps the other as it was', async () => {
    const { service, run, saved } = setup({ policy: { mode: 'live', maxItems: 12 } });
    const after = await run(
      () =>
        service.updatePolicy({
          sensors: { hideMissingHours: null, scalePhotoMinutes: 30, courierLooks: false },
        }),
      as(['ADMIN']),
    );
    expect(saved[0]).toMatchObject({
      orderConfirm: { mode: 'live', maxItems: 12 },
      sensors: { hideMissingHours: null, scalePhotoMinutes: 30, courierLooks: false },
    });
    expect(await run(() => service.sensors())).toEqual(after.sensors);
  });

  it('keeps every rule that was not sent, inside a part too', async () => {
    const { service, run, saved } = setup({
      policy: { mode: 'shadow', maxTotal: 5_000_000, methods: ['CASH'], fallback: 'cancel' },
    });
    await run(
      () => service.updatePolicy({ orderConfirm: { mode: 'live' } as OrderConfirmPolicy }),
      as(['ADMIN']),
    );
    expect(saved[0]).toMatchObject({
      orderConfirm: { mode: 'live', maxTotal: 5_000_000, methods: ['CASH'], fallback: 'cancel' },
    });
  });

  it('refuses a save over rules somebody changed meanwhile', async () => {
    const { service, run } = setup({ policy: { mode: 'shadow' } });
    const repository = (service as unknown as { repository: { policy: () => Promise<unknown> } })
      .repository;
    const read = repository.policy.bind(repository);
    // Read at version 3, but by the time of the write it is 4.
    repository.policy = async () => {
      const row = await read();
      (service as unknown as { repository: { savePolicy: unknown } }).repository.savePolicy =
        async () => false;
      return row;
    };
    await expect(
      run(() => service.updatePolicy({ sensors: { courierLooks: false } as never }), as(['ADMIN'])),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('refuses a save made from an older page than the stored rules', async () => {
    const { service, run, saved } = setup({ policy: { mode: 'off' } });
    const { version } = await run(() => service.getPolicy(), as(['ADMIN']));
    // Somebody else switched the autopilot off meanwhile; this tab still shows the old version.
    await run(
      () => service.updatePolicy({ sensors: { courierLooks: false } as never }),
      as(['ADMIN']),
    );
    await expect(
      run(
        () => service.updatePolicy({ orderConfirm: { mode: 'live' } as never, version }),
        as(['ADMIN']),
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(saved).toHaveLength(1);
  });

  it('reads a stored part that no longer parses as its defaults, without failing', async () => {
    const { service, run } = setup({ policy: { mode: 'bogus' } as never });
    expect((await run(() => service.getPolicy(), as(['OPERATOR']))).orderConfirm.mode).toBe(
      'shadow',
    );
  });

  it('has substitution rules: three minutes, then the line leaves the bill', async () => {
    const { service, run } = setup();
    expect(await run(() => service.substitutions())).toEqual({
      askMinutes: 3,
      unanswered: 'REMOVE',
    });
  });
});
