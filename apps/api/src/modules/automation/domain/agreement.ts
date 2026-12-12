/**
 * How far the machine can be trusted, from the pairs it wrote down: its verdict beside what a person
 * then did with the same order. Pure, so the numbers on the desk's screen are the numbers the tests
 * check.
 *
 *   machine confirm + person confirm → agreed
 *   machine confirm + person cancel  → a false confirm: the one mistake that costs a customer
 *   machine review  + person confirm → a needless review: costs desk time, not money
 *   machine review  + person cancel  → caught
 *
 * Decisions from before every method was paid after confirming may read «wait» (the order waited
 * for its money): counted as written, but nobody's call — not in the coverage, nor in the reasons
 * that send orders to a person.
 */
import {
  AUTOMATION,
  DECISION_VERDICT,
  HUMAN_VERDICT,
  type DecisionReason,
  type DecisionVerdict,
  type HumanVerdict,
} from '@bazar/constants';
import type { AutomationStatsDto, DecisionReasonDto } from '@bazar/types';

export interface DecisionPair {
  verdict: DecisionVerdict;
  reasons: DecisionReasonDto[];
  readyAt: Date | null;
  escalatedAt: Date | null;
  humanVerdict: HumanVerdict | null;
  humanAt: Date | null;
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
};

export function agreementStats(
  pairs: readonly DecisionPair[],
  since: Date,
): Omit<AutomationStatsDto, 'sensors' | 'substitutions'> {
  const verdicts: Record<DecisionVerdict, number> = {
    [DECISION_VERDICT.CONFIRM]: 0,
    [DECISION_VERDICT.REVIEW]: 0,
    [DECISION_VERDICT.WAIT]: 0,
  };
  let checkedConfirms = 0;
  let falseConfirms = 0;
  let needlessReviews = 0;
  let escalated = 0;
  const answerSeconds: number[] = [];
  const reasonCounts = new Map<DecisionReason, number>();

  for (const pair of pairs) {
    verdicts[pair.verdict] += 1;
    if (pair.escalatedAt !== null) escalated += 1;
    // What sends an order to a person: the reasons of a «review», not an old «wait».
    if (pair.verdict === DECISION_VERDICT.REVIEW) {
      for (const reason of pair.reasons) {
        reasonCounts.set(reason.code, (reasonCounts.get(reason.code) ?? 0) + 1);
      }
    }
    if (pair.humanVerdict === null) continue;

    if (pair.verdict === DECISION_VERDICT.CONFIRM) {
      checkedConfirms += 1;
      if (pair.humanVerdict === HUMAN_VERDICT.CANCEL) falseConfirms += 1;
    } else if (
      pair.verdict === DECISION_VERDICT.REVIEW &&
      pair.humanVerdict === HUMAN_VERDICT.CONFIRM
    ) {
      needlessReviews += 1;
    }
    if (pair.readyAt !== null && pair.humanAt !== null) {
      answerSeconds.push(
        Math.max(0, Math.round((pair.humanAt.getTime() - pair.readyAt.getTime()) / 1000)),
      );
    }
  }

  // An old «wait» was nobody's call: the share is of the orders the machine had a verdict on.
  const decided = verdicts[DECISION_VERDICT.CONFIRM] + verdicts[DECISION_VERDICT.REVIEW];
  const precision =
    checkedConfirms === 0 ? null : (checkedConfirms - falseConfirms) / checkedConfirms;

  return {
    since: since.toISOString(),
    decisions: pairs.length,
    verdicts,
    coverage: decided === 0 ? null : verdicts[DECISION_VERDICT.CONFIRM] / decided,
    checkedConfirms,
    falseConfirms,
    precision,
    needlessReviews,
    escalated,
    medianAnswerSeconds: median(answerSeconds),
    topReasons: [...reasonCounts.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count),
    readyForLive:
      checkedConfirms >= AUTOMATION.READY_MIN_CHECKED &&
      precision !== null &&
      precision >= AUTOMATION.READY_MIN_PRECISION,
  };
}
