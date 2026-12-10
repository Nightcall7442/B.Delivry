/**
 * The courier's question when the stall has no such line and the customer asked to be called:
 * a card that waits for «заменить» or «убрать» with the clock running, and, once settled, one
 * line per good saying what was done and who decided.
 */
import type { SubstitutionAnswer } from '@bazar/constants';
import type { MessageKey } from '@bazar/i18n';
import { Button, Panel, Text, color, radius, useLocale } from '@bazar/mobile';
import { askCountdown, isAskOpen, substitutionAskSummary, tr } from '@bazar/storefront';
import type { OrderDto, SubstitutionAskDto } from '@bazar/types';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

const lineName = (order: OrderDto, orderItemId: string, locale: string): string => {
  const item = order.items.find((row) => row.id === orderItemId);
  return item ? tr(item.name, locale) : '';
};

/**
 * The screen's clock for the questions: it ticks every second while one is open, so the countdown
 * moves and a question past its deadline leaves the cards for the summary at the same moment.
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

/** The open questions, each a card of its own with two answers and the time left. */
export function SubstitutionQuestions({
  order,
  now,
  onAnswer,
}: {
  order: OrderDto;
  now: number;
  onAnswer: (askId: string, answer: SubstitutionAnswer) => Promise<void>;
}) {
  const { locale, t } = useLocale();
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
        <View key={ask.id} style={s.ask} accessibilityRole="alert">
          <Text role="title">
            {t('subAsk.title', { name: lineName(order, ask.orderItemId, locale) })}
          </Text>
          <Text role="body" style={s.left}>
            {t('subAsk.left', { time: askCountdown(ask.dueAt, now) })}
          </Text>
          <View style={s.actions}>
            <Button
              label={t('subAsk.replace')}
              disabled={sending !== null}
              onPress={() => void answer(ask.id, 'REPLACE')}
              style={s.button}
            />
            <Button
              label={t('subAsk.remove')}
              variant="secondary"
              disabled={sending !== null}
              onPress={() => void answer(ask.id, 'REMOVE')}
              style={s.button}
            />
          </View>
          <Text role="caption" style={{ marginTop: 8 }}>
            {t('subAsk.replaceHint')}. {t(`subAsk.fallback.${ask.fallback}` as MessageKey)}.
          </Text>
          {failed === ask.id ? (
            <Text role="caption" style={{ marginTop: 4, color: color.danger }}>
              {t('subAsk.failed')}
            </Text>
          ) : null}
        </View>
      ))}
    </>
  );
}

/** What became of the lines the stall did not have, once each question is settled. */
export function SubstitutionSummary({ order, now }: { order: OrderDto; now: number }) {
  const { locale, t } = useLocale();
  const settled = order.substitutionAsks.filter((ask) => !isAskOpen(ask, now));
  if (settled.length === 0) return null;
  return (
    <Panel style={s.summary}>
      <Text role="title" style={{ marginBottom: 6 }}>
        {t('subAsk.settled')}
      </Text>
      {settled.map((ask) => (
        <Text key={ask.id} role="muted">
          {substitutionAskSummary(ask, lineName(order, ask.orderItemId, locale), locale)}
        </Text>
      ))}
    </Panel>
  );
}

const s = StyleSheet.create({
  // It waits for an answer: paper with a pomegranate edge, the clock under the name.
  ask: {
    marginTop: 12,
    padding: 14,
    backgroundColor: color.tile,
    borderRadius: radius.paper,
    borderWidth: 2,
    borderColor: color.brand500,
  },
  left: { marginTop: 2, color: color.brand600, fontWeight: '600', fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  button: { flexGrow: 1, flexBasis: 140, height: 48 },
  summary: { marginTop: 12, padding: 14, backgroundColor: color.tile, borderRadius: radius.paper },
});
