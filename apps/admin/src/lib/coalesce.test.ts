import { describe, expect, it } from 'vitest';

import { coalesce } from './coalesce';

/** A task whose runs finish when the test says so. */
function controlled() {
  const pending: (() => void)[] = [];
  let runs = 0;
  const task = () => {
    runs += 1;
    return new Promise<void>((resolve) => pending.push(resolve));
  };
  const finish = async () => {
    pending.shift()?.();
    // Let the `finally` that starts the queued run settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { task, finish, runs: () => runs };
}

describe('a coalesced reload', () => {
  it('runs once while busy and once more after, however many calls came meanwhile', async () => {
    const { task, finish, runs } = controlled();
    const reload = coalesce(task);
    reload();
    reload();
    reload();
    reload();
    expect(runs()).toBe(1);
    await finish();
    expect(runs()).toBe(2);
    await finish();
    expect(runs()).toBe(2);
  });

  it('runs again on the next call once idle, and a failed run does not stop it', async () => {
    let runs = 0;
    const reload = coalesce(() => {
      runs += 1;
      return Promise.reject(new Error('offline'));
    });
    reload();
    await new Promise((resolve) => setTimeout(resolve, 0));
    reload();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runs).toBe(2);
  });
});
