/**
 * The courier's question when the stall has no such line and the customer asked to be called:
 * a slip that waits for «заменить» or «убрать» with the clock running, and, once settled, one
 * line per good saying what was done and who decided.
 */
'use client';

import type { SubstitutionAnswer } from '@bazar/constants';
import { createT, type MessageKey } from '@bazar/i18n';
import { askCountdown, isAskOpen, substitutionAskSummary, tr } from '@bazar/storefront';
import type { OrderDto, SubstitutionAskDto } from '@bazar/types';
import { useEffect, useState } from 'react';

import s from './bazar.module.css';

const lineName = (order: OrderDto, orderItemId: string, locale: string): string => {
  const item = order.items.find((row) => row.id === orderItemId);
  return item ? tr(item.name, locale) : '';
};

/**
 * The screen's clock for the questions: it ticks every second while one is open, so the countdown
 * moves and a question past its deadline leaves the slips for the summary at the same moment.
 */
export function useAskClock(asks: readonly SubstitutionAskDto[]): number {
  const [now, setNow] = useState(() => Date.now());
  const ticking = asks.some((ask) => isAskOpen(ask, now));
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ticking]);
  // A question that arrived since the last tick counts as open until the clock says otherwise.
  return ticking ? now : Date.now();
}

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
  const open = order.substitutionAsks.filter((ask) => isAskOpen(ask, now));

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
      {open.map((ask) => (
        <section key={ask.id} className={`${s.receipt} ${s.sheet} ${s.ask}`} role="alert">
          <span className={s.rcName}>
            {t('subAsk.title', { name: lineName(order, ask.orderItemId, locale) })}
          </span>
          <span className={s.rcHaggle}>
            {t('subAsk.left', { time: askCountdown(ask.dueAt, now) })}
          </span>
          <div className={s.askActions}>
            <button
              type="button"
              className={s.rcCta}
              disabled={sending !== null}
              onClick={() => void answer(ask.id, 'REPLACE')}
            >
              {t('subAsk.replace')}
            </button>
            <button
              type="button"
              className={`${s.rcCta} ${s.rcCtaQuiet}`}
              disabled={sending !== null}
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
  const settled = order.substitutionAsks.filter((ask) => !isAskOpen(ask, now));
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
