/**
 * The desk's autopilot: the policy the desk sets, the decisions the machine writes down, and how
 * well those decisions agree with the people who made the same call.
 */
import type {
  AutomationMode,
  DecisionReason,
  DecisionVerdict,
  HumanVerdict,
  LookSource,
  PaymentMethod,
  ReviewFallback,
  SubstitutionAnswer,
  SubstitutionAnsweredBy,
} from '@bazar/constants';
import type { Id, IsoDateTime } from './common.js';

export interface OrderConfirmPolicy {
  mode: AutomationMode;
  /** Above this total (minor units) a person looks; null — no limit. */
  maxTotal: number | null;
  /** Lines above which a person looks; null — no limit. */
  maxItems: number | null;
  /** Delivered orders a customer needs before the machine trusts them. */
  minDeliveredOrders: number;
  /** Failed orders, or orders cancelled after confirmation, a customer may have had lately. */
  maxRecentProblems: number;
  /** Payment methods the machine may confirm. None waits for money: all are paid after confirming. */
  methods: PaymentMethod[];
  /**
   * Minutes a person has to answer an order that is theirs; null — no deadline. An order for a later
   * slot has at least until shortly before the slot (`AUTOMATION.SCHEDULED_REVIEW_LEAD_MINUTES`).
   */
  reviewMinutes: number | null;
  fallback: ReviewFallback;
}

/**
 * The courier as the desk's eyes at the bazaar: what they report while buying changes the shelf and
 * answers customers by itself.
 */
export interface SensorsPolicy {
  /** A good the courier found missing is taken off sale for this many hours; null — never. */
  hideMissingHours: number | null;
  /** A courier's scale photo this fresh answers «Покажите товар» for the same good; null — never. */
  scalePhotoMinutes: number | null;
  /** Couriers at the stall see the waiting «Покажите товар» and may answer them. */
  courierLooks: boolean;
}

/**
 * «Позвонить мне» without the call: the courier asks in the app, the customer taps an answer, and
 * the clock answers for a customer who does not.
 */
export interface SubstitutionsPolicy {
  /** Minutes the customer has to answer before the fallback stands. */
  askMinutes: number;
  /** What happens when nobody answers in time. */
  unanswered: SubstitutionAnswer;
}

export interface AutomationPolicyDto {
  orderConfirm: OrderConfirmPolicy;
  sensors: SensorsPolicy;
  substitutions: SubstitutionsPolicy;
  /** Grows on every change; each decision names the version it was made under. */
  version: number;
  updatedAt: IsoDateTime | null;
}

export interface DecisionReasonDto {
  code: DecisionReason;
  /** The number behind the reason: the total, the count, the limit. */
  actual?: number;
  limit?: number;
}

export interface AutomationDecisionDto {
  id: Id;
  orderId: Id;
  orderNumber: string | null;
  mode: AutomationMode;
  verdict: DecisionVerdict;
  reasons: DecisionReasonDto[];
  policyVersion: number;
  /** When the order became a person's to answer, and by when. */
  readyAt: IsoDateTime | null;
  dueAt: IsoDateTime | null;
  escalatedAt: IsoDateTime | null;
  humanVerdict: HumanVerdict | null;
  humanAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

export interface AutomationStatsDto {
  since: IsoDateTime;
  decisions: number;
  verdicts: Record<DecisionVerdict, number>;
  /** Of the orders ready to go, the share the machine would confirm by itself. */
  coverage: number | null;
  /** Its «confirm» verdicts a person checked: agreed, or cancelled the order. */
  checkedConfirms: number;
  falseConfirms: number;
  /** agreed ÷ checked; null until anything was checked. */
  precision: number | null;
  /** «review» verdicts a person confirmed anyway: what stricter rules cost in desk time. */
  needlessReviews: number;
  escalated: number;
  /** Median seconds from ready to a person's answer. */
  medianAnswerSeconds: number | null;
  topReasons: { code: DecisionReason; count: number }[];
  /** Enough checked verdicts and enough agreement to switch to live. */
  readyForLive: boolean;
  sensors: SensorsStatsDto;
  substitutions: SubstitutionsStatsDto;
}

export interface SensorsStatsDto {
  /** «Покажите товар» answered in the window, by who answered. */
  looksAnswered: Record<LookSource, number>;
  /** Asks that ran out unanswered in the window. */
  looksLapsed: number;
  /** Goods off sale right now on a courier's report, coming back by themselves. */
  hiddenNow: number;
}

export interface SubstitutionsStatsDto {
  /** Questions the couriers asked in the window. */
  asked: number;
  /** How they were settled: by the customer, by the desk on the phone, by the clock. */
  answeredBy: Record<SubstitutionAnsweredBy, number>;
}
