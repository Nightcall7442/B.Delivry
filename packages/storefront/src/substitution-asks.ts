/**
 * The two promises about lines that do not come out as ordered: how much more the bill may grow
 * when weighed goods come out heavier (the limit picked at checkout), and the courier's question
 * when the stall has no such line. Pure helpers for both customer apps; the API decides.
 */
import { isApiError } from '@bazar/api-client';
import {
  OVERRUN_PERCENT_CHOICES,
  type OrderStatus,
  type OverrunPercent,
  type ProductUnit,
  WEIGHING_STATUSES,
  WEIGHTED_UNITS,
} from '@bazar/constants';
import { createT, type MessageKey } from '@bazar/i18n';
import type { SubstitutionAskDto } from '@bazar/types';

/** True when at least one line is weighed at the stall, so the limit question makes sense. */
export const hasWeighedLines = (lines: readonly { unit: ProductUnit }[]): boolean =>
  lines.some((line) => WEIGHTED_UNITS.includes(line.unit));

/**
 * The most the order may come to, as the API counts it: the checkout total plus the chosen share
 * of the weighed lines, rounded up. A mirror of the server's `billLimit`, for display only.
 */
export function checkoutBillLimit(
  total: number,
  lines: readonly { unit: ProductUnit; total: number }[],
  overrunPercent: number,
): number {
  const weighed = lines
    .filter((line) => WEIGHTED_UNITS.includes(line.unit))
    .reduce((sum, line) => sum + line.total, 0);
  return total + Math.ceil((weighed * overrunPercent) / 100);
}

/** The chips of the limit choice: «Не дороже» / «до +10%» / «до +20%». */
export const overrunChoices = (
  locale: string,
): ReadonlyArray<{ percent: OverrunPercent; label: string }> => {
  const t = createT(locale);
  return OVERRUN_PERCENT_CHOICES.map((percent) => ({
    percent,
    label: t(`overrun.${percent}` as MessageKey),
  }));
};

/**
 * A question as this device received it, its deadline moved onto the device's own clock: the
 * moment it arrived plus the time the server said was left. A phone set minutes fast or slow then
 * still counts the same minutes the server does. Apply once, where an ask comes in (a read of the
 * order, a socket event, an answer); never twice to the same copy.
 */
export function receiveAsk(
  ask: SubstitutionAskDto,
  receivedAt: number = Date.now(),
): SubstitutionAskDto {
  if (ask.answer !== null) return ask;
  return { ...ask, dueAt: new Date(receivedAt + Math.max(0, ask.msLeft)).toISOString() };
}

/** An order's questions, each moved onto this device's clock (see `receiveAsk`). */
export const receiveAsks = (
  asks: readonly SubstitutionAskDto[] | undefined,
  receivedAt: number = Date.now(),
): SubstitutionAskDto[] => (asks ?? []).map((ask) => receiveAsk(ask, receivedAt));

/**
 * Questions that arrived merged into those on screen. An answer is final, so an answered copy is
 * never replaced by an unanswered one (a read that left before the answer, landing after it); a
 * question the incoming copy does not have yet (it came over the socket meanwhile) stays.
 */
export function mergeAsks(
  current: readonly SubstitutionAskDto[] | undefined,
  incoming: readonly SubstitutionAskDto[],
): SubstitutionAskDto[] {
  const byId = new Map((current ?? []).map((ask) => [ask.id, ask]));
  for (const ask of incoming) {
    const before = byId.get(ask.id);
    byId.set(
      ask.id,
      before !== undefined && before.answer !== null && ask.answer === null ? before : ask,
    );
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Still waiting for the customer: unanswered, before its deadline (already on this device's clock,
 * see `receiveAsk`), and the courier still at the stall — once they have left, the server takes no
 * answer whatever the clock says.
 */
export const isAskOpen = (
  ask: SubstitutionAskDto,
  orderStatus: OrderStatus,
  now: number = Date.now(),
): boolean =>
  ask.answer === null && Date.parse(ask.dueAt) > now && WEIGHING_STATUSES.includes(orderStatus);

/**
 * One question from the socket put into the order's list: moved onto this device's clock, and an
 * answer already on screen kept (see `mergeAsks`).
 */
export function upsertSubstitutionAsk(
  asks: readonly SubstitutionAskDto[] | undefined,
  event: SubstitutionAskDto & { orderId?: string },
  receivedAt: number = Date.now(),
): SubstitutionAskDto[] {
  const { orderId: _order, ...ask } = event;
  return mergeAsks(asks, [receiveAsk(ask, receivedAt)]);
}

/**
 * A fresh read of an order put on screen: its questions on this device's clock and merged into
 * those already shown (a socket question or answer that landed while the read was out survives).
 */
export function receiveOrder<T extends { substitutionAsks?: SubstitutionAskDto[] }>(
  current: T | null,
  fetched: T,
  receivedAt: number = Date.now(),
): T {
  return {
    ...fetched,
    substitutionAsks: mergeAsks(
      current?.substitutionAsks,
      receiveAsks(fetched.substitutionAsks, receivedAt),
    ),
  };
}

/** «2:41» to the deadline; «0:00» once it has passed. */
export function askCountdown(dueAt: string, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(dueAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * One line per settled question: «Укроп: заменили похожим (ваш ответ)». A question past its
 * deadline that the server has not settled yet reads as what the clock will settle it to.
 */
export function substitutionAskSummary(
  ask: SubstitutionAskDto,
  name: string,
  locale: string,
): string {
  const t = createT(locale);
  const answer = ask.answer ?? ask.fallback;
  const by = ask.answeredBy ?? 'timeout';
  return `${t(`subAsk.done.${answer}` as MessageKey, { name })} (${t(`subAsk.by.${by}` as MessageKey)})`;
}

/** The API refused the answer because the question is already settled (time up, buying done). */
export const isSettledAskError = (error: unknown): boolean =>
  isApiError(error) && error.status === 409;
