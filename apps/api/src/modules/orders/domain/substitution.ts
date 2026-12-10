/**
 * A substitution question's state, without the world: the answer that stands for a line now.
 */
import type { SubstitutionAnswer } from '@bazar/constants';

/**
 * What stands for a line now: the answer given, else — once the time is up — the fallback, which
 * the clock is about to write down anyway. Null while the customer may still answer.
 */
export function effectiveAnswer(
  ask: { answer: string | null; fallback: string; dueAt: Date },
  now: Date,
): SubstitutionAnswer | null {
  if (ask.answer !== null) return ask.answer as SubstitutionAnswer;
  return ask.dueAt.getTime() <= now.getTime() ? (ask.fallback as SubstitutionAnswer) : null;
}
