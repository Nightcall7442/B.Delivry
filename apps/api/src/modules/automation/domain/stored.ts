/**
 * Reading back what the autopilot wrote down: JSON columns and grouped counts, as typed values.
 */
import type { DecisionReasonDto } from '@bazar/types';

/**
 * The reasons stored with a decision. The column is plain JSON: anything that is not a reason (a
 * hand edit, a broken write) is left out rather than shown. A code this build no longer knows is
 * kept as written, so the desk's history does not lose it.
 */
export function readReasons(json: unknown): DecisionReasonDto[] {
  return Array.isArray(json) ? json.filter(isReason) : [];
}

const isReason = (value: unknown): value is DecisionReasonDto =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { code?: unknown }).code === 'string';

/**
 * Counts per key, every known key present (zero when nothing was counted). A key outside `keys`
 * (a value this build no longer writes) and a missing one (null) count for nothing.
 */
export function tally<K extends string>(
  keys: readonly K[],
  counted: Iterable<readonly [key: string | null, count: number]>,
): Record<K, number> {
  const totals = Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
  for (const [key, count] of counted) {
    if (key !== null && (keys as readonly string[]).includes(key)) totals[key as K] += count;
  }
  return totals;
}
