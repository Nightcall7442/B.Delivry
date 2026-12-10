/**
 * The desk's autopilot: which orders the machine may confirm by itself, how long a person has for
 * the rest, and when a rule has earned the right to act. Numbers and names only; the rules
 * themselves are evaluated in the API's automation module.
 */
import { PAYMENT_METHOD, type PaymentMethod } from './payment-methods.js';

/**
 * off — the machine neither decides nor watches (the old blunt switch still applies);
 * shadow — it decides every order and writes the decision down, but a person still acts:
 *   its decisions are compared with the person's, which is how a rule earns trust;
 * live — what it decides to confirm, it confirms; the rest goes to a person, with the reasons.
 */
export const AUTOMATION_MODE = {
  OFF: 'off',
  SHADOW: 'shadow',
  LIVE: 'live',
} as const;
export type AutomationMode = (typeof AUTOMATION_MODE)[keyof typeof AUTOMATION_MODE];

/** confirm — no rule objects; review — a rule wants a person; wait — the customer has not paid yet. */
export const DECISION_VERDICT = {
  CONFIRM: 'confirm',
  REVIEW: 'review',
  WAIT: 'wait',
} as const;
export type DecisionVerdict = (typeof DECISION_VERDICT)[keyof typeof DECISION_VERDICT];

/** What a person did with an order the machine had an opinion on. */
export const HUMAN_VERDICT = {
  CONFIRM: 'confirm',
  CANCEL: 'cancel',
} as const;
export type HumanVerdict = (typeof HUMAN_VERDICT)[keyof typeof HUMAN_VERDICT];

/**
 * Why an order went to a person. Codes, not prose: the desk shows them in its own words, and the
 * statistics count them.
 */
export const DECISION_REASON = {
  AWAITING_PAYMENT: 'awaiting_payment',
  METHOD_NOT_ALLOWED: 'method_not_allowed',
  TOTAL_ABOVE_LIMIT: 'total_above_limit',
  TOO_MANY_ITEMS: 'too_many_items',
  NEW_CUSTOMER: 'new_customer',
  RECENT_PROBLEMS: 'recent_problems',
} as const;
export type DecisionReason = (typeof DECISION_REASON)[keyof typeof DECISION_REASON];

/**
 * When nobody answered an order in time: escalate — the whole desk is alerted and the order stays
 * where it is; cancel — the customer is told we could not take it and any money goes back.
 */
export const REVIEW_FALLBACK = {
  ESCALATE: 'escalate',
  CANCEL: 'cancel',
} as const;
export type ReviewFallback = (typeof REVIEW_FALLBACK)[keyof typeof REVIEW_FALLBACK];

export const AUTOMATION = {
  /** A problem counts against a customer for this long. */
  PROBLEM_WINDOW_DAYS: 30,
  /**
   * A rule is ready to act once a person has checked at least this many of its «confirm» verdicts
   * in shadow, and agreed with at least this share of them.
   */
  READY_MIN_CHECKED: 30,
  READY_MIN_PRECISION: 0.95,
  /** Bounds the desk may set. */
  REVIEW_MINUTES_MAX: 120,
  STATS_DAYS_MAX: 90,
} as const;

/** Paid at the door or on credit: nothing to wait for before the order can go. */
export const PAY_LATER_METHODS: readonly PaymentMethod[] = [
  PAYMENT_METHOD.CASH,
  PAYMENT_METHOD.INVOICE,
];

/**
 * Who answered a «Покажите товар»: the desk (an operator uploaded it), the scale (a courier's photo
 * of the same good on the scale, minutes old), or a courier standing at the stall right now.
 */
export const LOOK_SOURCE = {
  DESK: 'desk',
  SCALE: 'scale',
  COURIER: 'courier',
} as const;
export type LookSource = (typeof LOOK_SOURCE)[keyof typeof LOOK_SOURCE];

/** The bounds of the courier-as-sensor settings the desk may set. */
export const SENSORS = {
  HIDE_HOURS_MAX: 24,
  SCALE_PHOTO_MINUTES_MAX: 240,
} as const;
