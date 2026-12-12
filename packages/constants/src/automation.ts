/**
 * The desk's autopilot: which orders the machine may confirm by itself, how long a person has for
 * the rest, and when a rule has earned the right to act. Numbers and names only; the rules
 * themselves are evaluated in the API's automation module.
 */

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

/**
 * confirm — no rule objects; review — a rule wants a person.
 * wait — no longer decided: every method is paid after the order is confirmed, so nothing waits
 * for money first. Kept because decisions written before that hold it (and the table's check
 * allows it); the statistics and the desk still read those rows.
 */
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
  /** No longer given (see `wait` above); old decisions still carry it. */
  AWAITING_PAYMENT: 'awaiting_payment',
  METHOD_NOT_ALLOWED: 'method_not_allowed',
  TOTAL_ABOVE_LIMIT: 'total_above_limit',
  TOO_MANY_ITEMS: 'too_many_items',
  NEW_CUSTOMER: 'new_customer',
  RECENT_PROBLEMS: 'recent_problems',
  /** One stall of a cross-bazaar trip: the trip goes or waits as a whole, so a person decides. */
  GROUP_ORDER: 'group_order',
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
  /**
   * An order for a later slot need not be answered within the review minutes: the desk has until
   * this long before its window opens — time enough to find a courier and buy at the bazaar. So a
   * night order for the morning is not escalated, or cancelled by the fallback, in the night.
   */
  SCHEDULED_REVIEW_LEAD_MINUTES: 120,
} as const;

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

/**
 * How much more than the checkout total weighed goods may come to, as the customer chose it: a
 * share of the weighed lines only, since nothing else can come out heavier.
 */
export const OVERRUN_PERCENT_CHOICES = [0, 10, 20] as const;
export type OverrunPercent = (typeof OVERRUN_PERCENT_CHOICES)[number];
export const OVERRUN_PERCENT_DEFAULT: OverrunPercent = 10;

/** A stored or sent number that is one of the choices (a column is a plain integer). */
export const isOverrunPercent = (value: unknown): value is OverrunPercent =>
  (OVERRUN_PERCENT_CHOICES as readonly unknown[]).includes(value);

/** What the customer said about a good the stall did not have, when asked in the app. */
export const SUBSTITUTION_ANSWER = {
  /** Something like it, at the same price or less. */
  REPLACE: 'REPLACE',
  /** Leave it out and take it off the bill. */
  REMOVE: 'REMOVE',
} as const;
export type SubstitutionAnswer = (typeof SUBSTITUTION_ANSWER)[keyof typeof SUBSTITUTION_ANSWER];

/** Who settled a substitution question: the customer, the desk on the phone, or the clock. */
export const SUBSTITUTION_ANSWERED_BY = {
  CUSTOMER: 'customer',
  DESK: 'desk',
  TIMEOUT: 'timeout',
} as const;
export type SubstitutionAnsweredBy =
  (typeof SUBSTITUTION_ANSWERED_BY)[keyof typeof SUBSTITUTION_ANSWERED_BY];

/** The bounds of the substitution settings the desk may set. */
export const SUBSTITUTIONS = {
  ASK_MINUTES_MIN: 1,
  ASK_MINUTES_MAX: 15,
} as const;
