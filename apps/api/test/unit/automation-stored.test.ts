/**
 * Reading back what the autopilot stored: the reasons JSON, and grouped counts as a full record.
 */
import { describe, expect, it } from 'vitest';
import { readReasons, tally } from '../../src/modules/automation/domain/stored.js';

describe('the stored reasons of a decision', () => {
  it('read back as written', () => {
    const reasons = [{ code: 'total_above_limit', actual: 9_000_000, limit: 5_000_000 }];
    expect(readReasons(reasons)).toEqual(reasons);
    expect(readReasons([])).toEqual([]);
  });

  it('leave out whatever is not a reason, and read a column that is not a list as none', () => {
    expect(readReasons([{ code: 'group_order' }, null, 'x', { actual: 1 }])).toEqual([
      { code: 'group_order' },
    ]);
    expect(readReasons(null)).toEqual([]);
    expect(readReasons({ code: 'group_order' })).toEqual([]);
  });
});

describe('a tally of grouped counts', () => {
  it('has every known key, zero where nothing was counted', () => {
    expect(tally(['customer', 'desk', 'timeout'], [['desk', 2]])).toEqual({
      customer: 0,
      desk: 2,
      timeout: 0,
    });
  });

  it('adds up repeated keys and drops unknown and missing ones', () => {
    expect(
      tally(
        ['desk', 'scale'],
        [
          ['scale', 1],
          ['scale', 2],
          ['legacy', 5],
          [null, 7],
        ],
      ),
    ).toEqual({ desk: 0, scale: 3 });
  });
});
