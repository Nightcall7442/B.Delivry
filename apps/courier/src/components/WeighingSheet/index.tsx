/**
 * The bazaar's moment of truth: before "Забрал заказ" the courier says what was actually bought.
 * Weighed lines: what the scale showed, photographed. Counted lines: as many as the stall had.
 * Each line carries the customer's wish for it, if any («без кости»).
 * Any line the stall did not have at all is «Нет у продавца» — it leaves the bill and the order
 * goes on (the customer is told, and paid back if they already paid); only when nothing is left
 * does the order fail. The customer sees all of it and the new total before paying.
 *
 * Two of the customer's own answers bind the sheet: the bill limit they agreed at checkout (the
 * scale may not go past it), and — when they asked to be called — their answer to «Спросить
 * покупателя» about a missing line, given in their app within minutes instead of on the phone.
 * A third binds it once their money is held or taken: a hold covers no more than was held, and
 * what went back is not taken again, so the bill may only go down.
 */
import { WEIGHING_STATUSES } from '@bazar/constants';
import { Button, Text, api, color, font, radius, scale } from '@bazar/mobile';
import {
  SUBSTITUTION_TEXT,
  askCountdown,
  billCap,
  billTotal,
  isAskOpen,
  isBillPaid,
  standingAnswer,
} from '@bazar/storefront';
import type { OrderDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, View } from 'react-native';

import { captureFromCamera, uploadShot } from '@/features/camera';

import {
  CAMERA_DENIED,
  CAMERA_FAILED,
  LINE_REMOVED,
  NOTHING_FOUND,
  askFailure,
  goneText,
  loadFailure,
  lostOrder,
  saveFailure,
  uploadFailure,
  type Failure,
} from './failures';
import {
  boughtOf,
  goodsTotal,
  hasUnreadableWeight,
  nothingBought,
  relined,
  shortfall,
  weighingReport,
  type Line,
} from './lines';
import { useAskPolls, useOrderAsks } from './useOrderAsks';
import { WeighingLine } from './WeighingLine';

/** The bill over the most it may come to, in the courier's words: paid, or past the limit. */
const overLimitText = (paid: boolean, over: number): string =>
  paid
    ? `Заказ оплачен — сумму можно только уменьшить. Сейчас больше на ${formatMoney(over)} — взвесьте меньше`
    : `Больше, чем согласен покупатель, на ${formatMoney(over)} — взвесьте меньше`;

/**
 * The bill against its cap, under the total. Paid: the money is taken, so heavier goods or a line
 * found after all cannot be added. Otherwise the customer's own limit for the whole bill: heavier
 * goods only up to it.
 */
function billCaption(bill: number, cap: number, paid: boolean): string {
  const over = Math.max(0, bill - cap);
  if (paid) {
    return over > 0
      ? `Заказ оплачен — сумму можно только уменьшить. Счёт ${formatMoney(bill)} — больше на ${formatMoney(over)}. Взвесьте меньше.`
      : `Заказ оплачен — сумму можно только уменьшить · счёт до ${formatMoney(cap)}, сейчас ${formatMoney(bill)}`;
  }
  return over > 0
    ? `Счёт ${formatMoney(bill)} — больше согласованного на ${formatMoney(over)}. Взвесьте меньше.`
    : `Покупатель согласен на счёт до ${formatMoney(cap)} · ещё можно ${formatMoney(cap - bill)}`;
}

export function WeighingSheet({
  orderId,
  busy,
  onDone,
  onGone,
}: {
  orderId: string;
  busy: boolean;
  /** Called once the actual quantities are saved; the caller taps "picked up" next. */
  onDone: () => void;
  /**
   * The order is no longer being bought (cancelled, handed to another courier, moved past the
   * stall): the caller closes the sheet and reads the shift again. Gets the courier-facing reason.
   */
  onGone?: (message: string) => void;
}) {
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [gone, setGone] = useState(false);
  /** The line whose «Спросить покупателя» is out. */
  const [asking, setAsking] = useState<string | null>(null);
  const questions = useOrderAsks(orderId);
  const { asks, now, receive } = questions;

  // The order this sheet is for, while it is on screen. Every response checks it before landing,
  // so a late answer about another order (or after the sheet closed) changes nothing.
  const current = useRef<string | null>(orderId);
  // Taps arrive faster than state: these stop a second request while the first is out.
  const savingNow = useRef(false);
  const askingNow = useRef(false);
  const left = useRef(false);
  // Kept in a ref so a new callback from the parent does not restart the polls below.
  const onGoneRef = useRef(onGone);
  useEffect(() => {
    onGoneRef.current = onGone;
  });

  // A sheet reused for another order starts from nothing (the caller also keys it by order).
  useEffect(() => {
    current.current = orderId;
    left.current = false;
    setOrder(null);
    setLines([]);
    setError(null);
    setGone(false);
    return () => {
      current.current = null;
    };
  }, [orderId]);

  const leave = useCallback((message: string) => {
    if (left.current) return;
    left.current = true;
    setGone(true);
    setError(message);
    onGoneRef.current?.(message);
  }, []);

  // One read of the order, for the first look and every refresh. The questions are merged, never
  // replaced: an answer that came over the socket while the read was out is final and stays. The
  // courier's own entries stay too (see `relined`).
  const read = useCallback(async () => {
    const id = orderId;
    const fetched = await api().orders.get(id);
    if (current.current !== id) return;
    setOrder(fetched);
    setLines((before) => relined(before, fetched.items));
    receive(fetched.substitutionAsks, Date.now());
    if (!WEIGHING_STATUSES.includes(fetched.status)) leave(goneText(fetched.status));
  }, [orderId, leave, receive]);

  /** A background read failed: only the order being gone is worth saying; the next poll retries. */
  const readFailed = useCallback(
    (cause: unknown) => {
      if (current.current !== orderId) return;
      const lost = lostOrder(cause);
      if (lost !== null) leave(lost.message);
    },
    [orderId, leave],
  );
  const refresh = useCallback(() => {
    void read().catch(readFailed);
  }, [read, readFailed]);

  const settle = useCallback(
    (failure: Failure) => {
      if (failure.then === 'gone') {
        leave(failure.message);
        return;
      }
      setError(failure.message);
      if (failure.then === 'reread') refresh();
    },
    [leave, refresh],
  );

  const load = useCallback(() => {
    setError(null);
    void read().catch((cause: unknown) => {
      if (current.current === orderId) settle(loadFailure(cause));
    });
  }, [read, orderId, settle]);
  useEffect(load, [load]);

  // Whatever the socket missed while the phone slept or the line was down is read again.
  useEffect(() => {
    const offReconnect = api().realtime.onReconnect(refresh);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      offReconnect();
      sub.remove();
    };
  }, [refresh]);

  useAskPolls(questions, refresh);

  if (!order) {
    return (
      <View style={s.root}>
        <Text role="muted">{error ?? 'Загружаем заказ…'}</Text>
        {error && !gone ? <Button label="Повторить" variant="secondary" onPress={load} /> : null}
      </View>
    );
  }

  const goods = goodsTotal(lines);
  // The whole bill as the server will count it, against the most it may come to.
  const bill = billTotal(goods, order.totals);
  const cap = billCap(order);
  const paid = isBillPaid(order);
  const overLimit = cap === null ? 0 : Math.max(0, bill - cap);
  const askOf = (line: Line) => asks.find((ask) => ask.orderItemId === line.item.id);
  const answerFor = (line: Line) => {
    const ask = askOf(line);
    return ask === undefined ? null : standingAnswer(ask, now);
  };
  const { absent, less } = shortfall(lines);

  const update = (id: string, patch: Partial<Line>) =>
    setLines((before) =>
      before.map((line) => (line.item.id === id ? { ...line, ...patch } : line)),
    );

  const askCustomer = async (line: Line) => {
    if (askingNow.current || gone) return;
    askingNow.current = true;
    const id = orderId;
    setAsking(line.item.id);
    setError(null);
    try {
      const ask = await api().orders.askSubstitution(id, line.item.id);
      if (current.current === id) questions.add(ask);
    } catch (cause) {
      if (current.current === id) settle(askFailure(cause));
    } finally {
      askingNow.current = false;
      if (current.current === id) setAsking(null);
    }
  };

  // The scale as it stands now (see `captureFromCamera`); the shot also answers customers'
  // «Покажите товар» as a live look.
  const shoot = async (line: Line) => {
    const id = orderId;
    const capture = await captureFromCamera();
    if (capture.kind === 'denied') {
      setError(CAMERA_DENIED);
      return;
    }
    setError((before) => (before === CAMERA_DENIED ? null : before));
    if (capture.kind === 'failed') {
      setError(CAMERA_FAILED);
      return;
    }
    if (capture.kind === 'cancelled' || current.current !== id) return;

    update(line.item.id, { uploading: true });
    try {
      const photoUrl = await uploadShot(capture.shot);
      if (current.current !== id) return;
      update(line.item.id, { photoUrl, uploading: false });
    } catch (cause) {
      if (current.current !== id) return;
      update(line.item.id, { uploading: false });
      setError(uploadFailure(cause));
    }
  };

  const save = async () => {
    if (savingNow.current || gone) return;
    setError(null);
    const at = Date.now();
    // «Забрал» follows the save, and it closes the customer's window to answer: their question is
    // waited out first, or they would be asked and never heard.
    const open = asks.filter((ask) => isAskOpen(ask, order.status, at));
    if (open.length > 0) {
      const last = open.reduce((a, b) => (Date.parse(a.dueAt) >= Date.parse(b.dueAt) ? a : b));
      setError(
        `Дождитесь ответа покупателя на вопрос о замене — осталось ${askCountdown(last.dueAt, at)}`,
      );
      return;
    }
    if (hasUnreadableWeight(lines)) {
      setError('Вес должен быть числом больше нуля — или отметьте «Нет у продавца»');
      return;
    }
    if (overLimit > 0) {
      setError(overLimitText(paid, overLimit));
      return;
    }
    if (lines.some((line) => boughtOf(line) > 0 && answerFor(line) === 'REMOVE')) {
      setError(LINE_REMOVED);
      return;
    }
    if (nothingBought(lines)) {
      setError(NOTHING_FOUND);
      return;
    }
    const items = weighingReport(lines);
    const id = orderId;
    savingNow.current = true;
    setSaving(true);
    try {
      if (items.length > 0) await api().orders.actualQuantities(id, items);
      if (current.current === id) onDone();
    } catch (cause) {
      if (current.current === id) settle(saveFailure(cause));
    } finally {
      savingNow.current = false;
      if (current.current === id) setSaving(false);
    }
  };

  return (
    <View style={s.root}>
      <Text role="display">Что купили</Text>
      <Text role="muted">
        Вес — с весов и с фото. Чего нет у продавца — отметьте: позиция уйдёт из счёта, заказ не
        отменится.
      </Text>
      <View style={s.wish}>
        <Text role="caption" style={{ color: color.ink }}>
          {SUBSTITUTION_TEXT[order.substitutionPolicy].courier}
        </Text>
      </View>

      {lines.map((line) => (
        <WeighingLine
          key={line.item.id}
          line={line}
          ask={askOf(line)}
          answer={answerFor(line)}
          orderStatus={order.status}
          now={now}
          canAsk={order.substitutionPolicy === 'CALL'}
          asking={asking === line.item.id ? 'busy' : asking !== null || gone ? 'blocked' : null}
          onChange={(patch) => update(line.item.id, patch)}
          onShoot={() => void shoot(line)}
          onAsk={() => void askCustomer(line)}
        />
      ))}

      {absent > 0 || less > 0 ? (
        <Text role="caption" style={{ color: color.ink }}>
          Клиенту напишем, чего не было, и пересчитаем сумму
          {absent > 0 ? ` · нет: ${absent}` : ''}
          {less > 0 ? ` · меньше: ${less}` : ''}
        </Text>
      ) : null}

      <View style={s.total}>
        <Text role="muted">Итог товаров</Text>
        <Text style={s.totalValue}>{formatMoney(goods)}</Text>
      </View>
      {cap !== null ? (
        <Text role="caption" style={overLimit > 0 ? s.error : s.figures}>
          {billCaption(bill, cap, paid)}
        </Text>
      ) : null}

      {error ? (
        <View accessibilityRole="alert">
          <Text style={s.error}>{error}</Text>
        </View>
      ) : null}
      {error === CAMERA_DENIED ? (
        // Refused once, the system asks no more: only the phone's settings can allow it now.
        <Pressable
          onPress={() => void Linking.openSettings().catch(() => undefined)}
          style={s.settings}
          accessibilityRole="button"
        >
          <Text role="caption" style={{ color: color.brand600 }}>
            Открыть настройки
          </Text>
        </Pressable>
      ) : null}

      <Button
        label={saving || busy ? 'Секунду…' : 'Сохранить и забрать'}
        disabled={saving || busy || gone || overLimit > 0 || lines.some((line) => line.uploading)}
        onPress={() => void save()}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { gap: 8 },
  wish: {
    backgroundColor: color.sand50,
    borderRadius: radius.paper,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  total: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginTop: 8,
  },
  totalValue: {
    fontFamily: font.display,
    ...scale.title,
    color: color.ink,
    fontVariant: ['tabular-nums'],
  },
  figures: { fontVariant: ['tabular-nums'] },
  // A thumb's worth of height for a text-only tap: the courier works with one hand at a counter.
  settings: { marginTop: 2, minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  // Pomegranate, as on the shift sheet: the palette's one red, and it reads on paper.
  error: { ...scale.body, color: color.brand500 },
});
