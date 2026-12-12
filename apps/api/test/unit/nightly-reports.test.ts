/**
 * The nightly reports cover the Tashkent day that just ended, worked out when they run — not a date
 * frozen into the schedule when the process booted. A run by hand may still name its day. And a
 * schedule re-registered with a new payload keeps its identity (no second schedule) while its
 * queued next run takes the new payload: otherwise the old frozen date would live on.
 */
import { describe, expect, it, vi } from 'vitest';
import { BullQueue } from '../../src/infrastructure/redis/queue.js';
import { reportDay } from '../../src/jobs/report-day.js';
import { registerSchedulers } from '../../src/jobs/schedulers/index.js';
import { silentLogger } from '../support/index.js';

interface StoredJob {
  id: string;
  name: string;
  data: unknown;
  updateData(data: unknown): Promise<void>;
}

const bull = vi.hoisted(() => ({
  /** Next runs by id, as Redis holds them: a second add with the same id changes nothing. */
  jobs: new Map<string, StoredJob>(),
  adds: [] as { name: string; opts: Record<string, unknown> }[],
}));

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(readonly name: string) {}
    async add(name: string, data: unknown, opts: Record<string, unknown>) {
      bull.adds.push({ name, opts });
      const repeat = opts['repeat'] as { pattern: string; tz: string };
      // The repeat key: name, id, zone and cron — the payload is not part of it.
      const id = `repeat:${name}:${String(opts['jobId'])}:${repeat.tz}:${repeat.pattern}:next`;
      if (!bull.jobs.has(id)) {
        const stored: StoredJob = {
          id,
          name,
          data,
          async updateData(fresh) {
            stored.data = fresh;
          },
        };
        bull.jobs.set(id, stored);
      }
      return { id, name, data };
    }
    async getJob(id: string) {
      return bull.jobs.get(id);
    }
    async close() {}
  },
}));

describe('the day a nightly report covers', () => {
  it('is the Tashkent day that just ended, at 00:30 and on a retry in the small hours', () => {
    // 00:30 Tashkent on 12 December is 19:30 UTC on the 11th.
    const run = reportDay(undefined, new Date('2026-12-11T19:30:00Z'));
    expect(run).toEqual({
      day: '2026-12-11',
      from: new Date('2026-12-10T19:00:00.000Z'),
      to: new Date('2026-12-11T18:59:59.999Z'),
    });
    expect(reportDay(undefined, new Date('2026-12-12T01:00:00Z')).day).toBe('2026-12-11');
  });

  it('is the day a run by hand names', () => {
    expect(reportDay('2026-12-01', new Date('2026-12-11T19:30:00Z'))).toMatchObject({
      day: '2026-12-01',
      from: new Date('2026-11-30T19:00:00.000Z'),
    });
    expect(() => reportDay('yesterday')).toThrow(RangeError);
  });
});

describe('the nightly schedule', () => {
  const queue = () =>
    new BullQueue({} as never, { keyPrefix: 'bazar:' } as never, silentLogger as never);

  it('names no day: the run works it out', async () => {
    bull.jobs.clear();
    await registerSchedulers(queue(), 't1', silentLogger as never);
    const nightly = [...bull.jobs.values()].filter((job) =>
      ['analytics-snapshot', 'daily-reports'].includes(job.name),
    );
    expect(nightly.map((job) => job.data)).toEqual([{ tenantId: 't1' }, { tenantId: 't1' }]);
  });

  it('keeps its identity across a deploy, and its queued run takes the new payload', async () => {
    bull.jobs.clear();
    bull.adds.length = 0;
    // What production holds: the schedule written with the boot day frozen in.
    await queue().schedule(
      'analytics',
      'daily-reports',
      { tenantId: 't1', date: '2026-10-01' },
      '30 0 * * *',
    );
    await queue().schedule('analytics', 'daily-reports', { tenantId: 't1' }, '30 0 * * *');
    expect(bull.jobs.size).toBe(1);
    expect([...bull.jobs.values()][0]?.data).toEqual({ tenantId: 't1' });
    expect(new Set(bull.adds.map((add) => add.opts['jobId']))).toEqual(
      new Set(['repeat-daily-reports']),
    );
  });
});
