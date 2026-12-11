/**
 * The minute sweep under the autopilot's delayed jobs: overdue deadlines are acted on, overdue
 * substitution questions are settled, hidden goods come back — and one part failing does not stop
 * the others.
 */
import { describe, expect, it } from 'vitest';
import { autopilotSweepJob } from '../../src/jobs/workers/autopilot-sweep.job.js';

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
        sweepDeadlines:
          overrides['deadlines'] ??
          (async () => {
            calls.push('deadlines');
            return 2;
          }),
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
  it('runs every part', async () => {
    const { run, calls, errors } = sweep();
    await run();
    expect(calls).toEqual(['deadlines', 'substitutions', 'hidden goods']);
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
