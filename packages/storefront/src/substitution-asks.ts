/**
 * The courier's question when the stall has no such line and the customer asked to be called: it
 * waits minutes for «заменить» or «убрать», then the desk's fallback stands. Pure helpers for the
 * customer apps and the courier's sheet; the API decides.
 */
import { isApiError } from '@bazar/api-client';
import { type OrderStatus, type SubstitutionAnswer, WEIGHING_STATUSES } from '@bazar/constants';
import { createT, type MessageKey } from '@bazar/i18n';
import type { SubstitutionAskDto, Translated } from '@bazar/types';

import { tr } from './i18n.js';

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

/**
 * The answer that stands: the customer's (or the desk's), or — once the time is up — the fallback.
 * The server applies that fallback itself before any weighing is written, so the courier may act
 * on it before the server has said so; only a label claiming who decided waits for the server.
 */
export const standingAnswer = (
  ask: SubstitutionAskDto,
  now: number = Date.now(),
): SubstitutionAnswer | null => ask.answer ?? (Date.parse(ask.dueAt) <= now ? ask.fallback : null);

/** The name of the line a question is about; empty when the line has left the order. */
export function askLineName(
  order: { items: readonly { id: string; name: Translated }[] },
  ask: Pick<SubstitutionAskDto, 'orderItemId'>,
  locale: string,
): string {
  const item = order.items.find((row) => row.id === ask.orderItemId);
  return item ? tr(item.name, locale) : '';
}

/** What a screen reader says once when a question appears: the line, and what happens if silent. */
export function askAnnouncement(ask: SubstitutionAskDto, name: string, locale: string): string {
  const t = createT(locale);
  return `${t('subAsk.title', { name })}. ${t(`subAsk.fallback.${ask.fallback}` as MessageKey)}.`;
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
