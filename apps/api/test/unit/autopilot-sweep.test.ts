/**
 * The minute sweep under the autopilot's delayed jobs: overdue deadlines are acted on (a cancel the
 * desk beat is fine), overdue substitution questions are settled, hidden goods come back — and one
 * part failing does not stop the others.
 */
import { describe, expect, it } from 'vitest';
import { ConflictError } from '../../src/common/errors/index.js';
import { autopilotSweepJob } from '../../src/jobs/workers/autopilot-sweep.job.js';
import { UNANSWERED_REASON } from '../../src/jobs/workers/order-review-deadline.job.js';

function sweep(overrides: Record<string, () => Promise<unknown>> = {}) {
  const calls: string[] = [];
  const errors: string[] = [];
  const handler = autopilotSweepJob({
    logger: {
      error(context: { part?: string; orderId?: string }) {
        errors.push(context.part ?? context.orderId ?? '?');
      },
      warn() {},
      info() {},
      debug() {},
    },
    services: {
      automation: {
        sweepDeadlines: overrides['deadlines'] ?? (async () => ['o1', 'o2']),
      },
      orders: {
        async cancelBySystem(orderId: string, reason: string) {
          calls.push(`cancel ${orderId}: ${reason}`);
          if (orderId === 'o2') throw new ConflictError('the desk answered');
        },
      },
      substitutions: {
        settleAllOverdue:
          overrides['substitutions'] ??
          (async () => {
            calls.push('substitutions');
            return 1;
          }),
      },
      products: {
        async restoreAllDue() {
          calls.push('hidden goods');
          return 2;
        },
      },
    },
  } as never);
  return { run: () => handler({ tenantId: 't1' }), calls, errors };
}

describe('the autopilot sweep', () => {
  it('acts for every lost timer, and takes a cancel the desk beat calmly', async () => {
    const { run, calls, errors } = sweep();
    await run();
    expect(calls).toEqual([
      `cancel o1: ${UNANSWERED_REASON}`,
      `cancel o2: ${UNANSWERED_REASON}`,
      'substitutions',
      'hidden goods',
    ]);
    expect(errors).toEqual([]);
  });

  it('goes on with the other parts when one fails', async () => {
    const { run, calls, errors } = sweep({
      deadlines: async () => {
        throw new Error('database gone');
      },
    });
    await run();
    expect(calls).toEqual(['substitutions', 'hidden goods']);
    expect(errors).toEqual(['deadlines']);
  });
});
