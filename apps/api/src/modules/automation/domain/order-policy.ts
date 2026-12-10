/**
 * The confirm rules, as a pure function: the same facts and the same policy always give the same
 * verdict, with every reason that led to it. No database, no clock, no context — so a rule can be
 * tested on a table of cases, replayed on yesterday's orders, and explained to the desk.
 */
import {
  AUTOMATION_MODE,
  DECISION_REASON,
  DECISION_VERDICT,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  PAY_LATER_METHODS,
  REVIEW_FALLBACK,
  type DecisionVerdict,
  type PaymentMethod,
  type PaymentStatus,
} from '@bazar/constants';
import type {
  DecisionReasonDto,
  OrderConfirmPolicy,
  SensorsPolicy,
  SubstitutionsPolicy,
} from '@bazar/types';

/**
 * A new tenant starts in shadow: nothing is decided for the desk, but from the first order on the
 * machine writes down what it would have done, so the switch to live is a reading of the numbers,
 * not a leap of faith.
 */
export const DEFAULT_ORDER_CONFIRM_POLICY: OrderConfirmPolicy = {
  mode: AUTOMATION_MODE.SHADOW,
  // 1 000 000 sum: a family's bazaar run is well under it; a restaurant's week is a call worth making.
  maxTotal: 100_000_000,
  maxItems: 30,
  minDeliveredOrders: 1,
  maxRecentProblems: 0,
  methods: Object.values(PAYMENT_METHOD),
  reviewMinutes: 5,
  fallback: REVIEW_FALLBACK.ESCALATE,
};

/**
 * On from the start: hiding what the courier found missing spares the next customers an order the
 * stall cannot fill, and is undone by itself; a scale photo minutes old is the honest «now».
 */
export const DEFAULT_SENSORS_POLICY: SensorsPolicy = {
  hideMissingHours: 3,
  scalePhotoMinutes: 90,
  courierLooks: true,
};

/**
 * A courier at the stall cannot wait long, and a good the customer did not agree to is worse than
 * one left out: three minutes, then it leaves the bill.
 */
export const DEFAULT_SUBSTITUTIONS_POLICY: SubstitutionsPolicy = {
  askMinutes: 3,
  unanswered: 'REMOVE',
};

/** What the rules look at. Gathered once by the service; nothing here reads the world. */
export interface OrderFacts {
  total: number;
  itemCount: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  /** This customer's delivered orders, all time. */
  deliveredOrders: number;
  /**
   * Within the problem window, orders that went wrong because of the customer: a courier at the door
   * nobody opened, or a cancel by the customer after the desk said yes. A stall that ran out, or no
   * courier found, is not the customer's record.
   */
  recentProblems: number;
  /**
   * One order of a cross-bazaar trip. Its stalls share one courier, and a follower's search waits
   * for the leader: confirming one alone can strand it, so the trip is a person's call.
   */
  grouped: boolean;
}

export interface OrderVerdict {
  verdict: DecisionVerdict;
  reasons: DecisionReasonDto[];
}

/** Paid at the door or on credit, or the money is already held: the order can go. */
export const paymentReady = (method: PaymentMethod, status: PaymentStatus): boolean =>
  PAY_LATER_METHODS.includes(method) ||
  status === PAYMENT_STATUS.AUTHORIZED ||
  status === PAYMENT_STATUS.CAPTURED;

/**
 * Every rule is checked, not just the first that fails: the desk sees all the reasons at once, and
 * the statistics learn which rule costs the most desk time.
 *
 * Any rule's objection means a person (review). With none, an unpaid online order waits for its
 * money (wait) — the customer's step, not the desk's. Otherwise the machine would confirm.
 */
export function evaluateOrder(facts: OrderFacts, policy: OrderConfirmPolicy): OrderVerdict {
  const reasons: DecisionReasonDto[] = [];

  if (!policy.methods.includes(facts.paymentMethod)) {
    reasons.push({ code: DECISION_REASON.METHOD_NOT_ALLOWED });
  }
  if (policy.maxTotal !== null && facts.total > policy.maxTotal) {
    reasons.push({
      code: DECISION_REASON.TOTAL_ABOVE_LIMIT,
      actual: facts.total,
      limit: policy.maxTotal,
    });
  }
  if (policy.maxItems !== null && facts.itemCount > policy.maxItems) {
    reasons.push({
      code: DECISION_REASON.TOO_MANY_ITEMS,
      actual: facts.itemCount,
      limit: policy.maxItems,
    });
  }
  if (facts.deliveredOrders < policy.minDeliveredOrders) {
    reasons.push({
      code: DECISION_REASON.NEW_CUSTOMER,
      actual: facts.deliveredOrders,
      limit: policy.minDeliveredOrders,
    });
  }
  if (facts.recentProblems > policy.maxRecentProblems) {
    reasons.push({
      code: DECISION_REASON.RECENT_PROBLEMS,
      actual: facts.recentProblems,
      limit: policy.maxRecentProblems,
    });
  }

  if (facts.grouped) reasons.push({ code: DECISION_REASON.GROUP_ORDER });

  if (reasons.length > 0) return { verdict: DECISION_VERDICT.REVIEW, reasons };
  if (!paymentReady(facts.paymentMethod, facts.paymentStatus)) {
    return {
      verdict: DECISION_VERDICT.WAIT,
      reasons: [{ code: DECISION_REASON.AWAITING_PAYMENT }],
    };
  }
  return { verdict: DECISION_VERDICT.CONFIRM, reasons: [] };
}
