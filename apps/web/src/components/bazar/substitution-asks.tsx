/**
 * The courier's question when the stall has no such line and the customer asked to be called:
 * a slip that waits for «заменить» or «убрать» with the clock running, and, once settled, one
 * line per good saying what was done and who decided.
 */
'use client';

import type { OrderStatus, SubstitutionAnswer } from '@bazar/constants';
import { createT, type MessageKey } from '@bazar/i18n';
import { askCountdown, isAskOpen, substitutionAskSummary, tr } from '@bazar/storefront';
import type { OrderDto, SubstitutionAskDto } from '@bazar/types';
import { useEffect, useRef, useState } from 'react';

import s from './bazar.module.css';

const lineName = (order: OrderDto, orderItemId: string, locale: string): string => {
  const item = order.items.find((row) => row.id === orderItemId);
  return item ? tr(item.name, locale) : '';
};

/** A clock reading older than this means the interval has not ticked yet: read the clock again. */
const STALE_MS = 1000;

/**
 * The screen's clock for the questions: it ticks every second while one is open, so the countdown
 * moves and a question past its deadline leaves the slips for the summary at the same moment.
 */
export function useAskClock(
  asks: readonly SubstitutionAskDto[],
  status: OrderStatus | null,
): number {
  const [now, setNow] = useState(() => Date.now());
  const current = Date.now();
  // Decided on the clock as it is: `now` may be the reading from mount, minutes old.
  const ticking = status !== null && asks.some((ask) => isAskOpen(ask, status, current));
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ticking]);
  // While ticking, one reading per second keeps every slip on the same second; the render that
  // starts the ticking (and any before the first tick) reads the clock itself.
  return ticking && current - now < STALE_MS ? now : current;
}

/** What a screen reader says once when a question appears: the line and what happens if silent. */
const askAnnouncement = (order: OrderDto, ask: SubstitutionAskDto, locale: string): string => {
  const t = createT(locale);
  return `${t('subAsk.title', { name: lineName(order, ask.orderItemId, locale) })}. ${t(
    `subAsk.fallback.${ask.fallback}` as MessageKey,
  )}.`;
};

/** The open questions, each a slip of its own with two answers and the time left. */
export function SubstitutionQuestions({
  order,
  locale,
  now,
  onAnswer,
}: {
  order: OrderDto;
  locale: string;
  now: number;
  onAnswer: (askId: string, answer: SubstitutionAnswer) => Promise<void>;
}) {
  const t = createT(locale);
  const [sending, setSending] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Open only while the courier is at the stall: a cancelled or picked-up order shows no slip.
  const open = (order.substitutionAsks ?? []).filter((ask) => isAskOpen(ask, order.status, now));

  // A question is news once: announced politely (not as an alert, which would interrupt and,
  // around a ticking clock, repeat every second) and its slip scrolled into view.
  const seen = useRef(new Set<string>());
  const slips = useRef(new Map<string, HTMLElement>());
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const fresh = open.filter((ask) => !seen.current.has(ask.id));
    if (fresh.length === 0) return;
    for (const ask of fresh) seen.current.add(ask.id);
    setAnnouncement(fresh.map((ask) => askAnnouncement(order, ask, locale)).join(' '));
    const first = slips.current.get(fresh[0]!.id);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    first?.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' });
  }, [open, order, locale]);

  const answer = async (askId: string, choice: SubstitutionAnswer) => {
    setSending(askId);
    setFailed(null);
    try {
      await onAnswer(askId, choice);
    } catch {
      setFailed(askId);
    } finally {
      setSending(null);
    }
  };

  return (
    <>
      {/* Always in the page: a live region added together with its text is often not read. */}
      <p className={s.srOnly} aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      {open.map((ask) => (
        <section
          key={ask.id}
          ref={(node) => {
            if (node) slips.current.set(ask.id, node);
            else slips.current.delete(ask.id);
          }}
          className={`${s.receipt} ${s.sheet} ${s.ask}`}
          aria-labelledby={`ask-${ask.id}`}
        >
          <span id={`ask-${ask.id}`} className={s.rcName}>
            {t('subAsk.title', { name: lineName(order, ask.orderItemId, locale) })}
          </span>
          {/* Read when reached, never announced on its own: it changes every second. */}
          <span className={s.rcHaggle} aria-live="off">
            {t('subAsk.left', { time: askCountdown(ask.dueAt, now) })}
          </span>
          <div className={s.askActions}>
            <button
              type="button"
              className={s.rcCta}
              disabled={sending !== null}
              aria-busy={sending === ask.id}
              onClick={() => void answer(ask.id, 'REPLACE')}
            >
              {t('subAsk.replace')}
            </button>
            <button
              type="button"
              className={`${s.rcCta} ${s.rcCtaQuiet}`}
              disabled={sending !== null}
              aria-busy={sending === ask.id}
              onClick={() => void answer(ask.id, 'REMOVE')}
            >
              {t('subAsk.remove')}
            </button>
          </div>
          <p className={s.rcHint}>
            {t('subAsk.replaceHint')}. {t(`subAsk.fallback.${ask.fallback}` as MessageKey)}.
          </p>
          {failed === ask.id ? (
            <p role="alert" className={`${s.rcHint} ${s.rcWarn}`}>
              {t('subAsk.failed')}
            </p>
          ) : null}
        </section>
      ))}
    </>
  );
}

/** What became of the lines the stall did not have, once each question is settled. */
export function SubstitutionSummary({
  order,
  locale,
  now,
}: {
  order: OrderDto;
  locale: string;
  now: number;
}) {
  const t = createT(locale);
  const settled = (order.substitutionAsks ?? []).filter(
    (ask) => !isAskOpen(ask, order.status, now),
  );
  if (settled.length === 0) return null;
  return (
    <section className={`${s.receipt} ${s.sheet}`}>
      <div className={s.rcHead}>
        <span className={s.rcTitle}>{t('subAsk.settled')}</span>
      </div>
      {settled.map((ask) => (
        <p key={ask.id} className={s.rcHint}>
          {substitutionAskSummary(ask, lineName(order, ask.orderItemId, locale), locale)}
        </p>
      ))}
    </section>
  );
}
