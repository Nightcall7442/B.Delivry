/**
 * The two promises about lines that do not come out as ordered: how much more the bill may grow
 * when weighed goods come out heavier (the limit picked at checkout), and the courier's question
 * when the stall has no such line. Pure helpers for both customer apps; the API decides.
 */
import { isApiError } from '@bazar/api-client';
import {
  OVERRUN_PERCENT_CHOICES,
  type OverrunPercent,
  type ProductUnit,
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

/** Still waiting for the customer: unanswered and before its deadline. */
export const isAskOpen = (ask: SubstitutionAskDto, now: number = Date.now()): boolean =>
  ask.answer === null && Date.parse(ask.dueAt) > now;

/**
 * The order's questions with one replaced or added, as the websocket sends them (the event carries
 * the whole question as it stands now, plus its order id, which the list does not keep).
 */
export function upsertSubstitutionAsk(
  asks: readonly SubstitutionAskDto[],
  event: SubstitutionAskDto,
): SubstitutionAskDto[] {
  const ask: SubstitutionAskDto = {
    id: event.id,
    orderItemId: event.orderItemId,
    fallback: event.fallback,
    answer: event.answer,
    answeredBy: event.answeredBy,
    dueAt: event.dueAt,
    answeredAt: event.answeredAt,
    createdAt: event.createdAt,
  };
  return asks.some((row) => row.id === ask.id)
    ? asks.map((row) => (row.id === ask.id ? ask : row))
    : [...asks, ask];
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
