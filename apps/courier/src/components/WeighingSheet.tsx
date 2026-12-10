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
 * A third binds it once they have paid: money already taken is not taken again, so the bill may
 * only go down.
 */
import {
  PAYMENT_STATUS,
  WEIGHING_STATUSES,
  WEIGHTED_UNITS,
  type OrderStatus,
  type SubstitutionAnswer,
} from '@bazar/constants';
import { isApiError } from '@bazar/api-client';
import { Button, Text, api, color, font, radius, scale } from '@bazar/mobile';
import {
  SUBSTITUTION_TEXT,
  UNIT_LABEL,
  askCountdown,
  isAskOpen,
  mergeAsks,
  receiveAsk,
  receiveAsks,
  tr,
  upsertSubstitutionAsk,
} from '@bazar/storefront';
import { WS_EVENT, type OrderDto, type OrderItemDto, type SubstitutionAskDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Image, Linking, Pressable, StyleSheet, TextInput, View } from 'react-native';

interface Line {
  item: OrderItemDto;
  weighed: boolean;
  /** Weighed lines: the scale, as typed. */
  weight: string;
  /** Counted lines: how many the stall had, 0…ordered. */
  count: number;
  /** «Нет у продавца»: the line leaves the bill. */
  missing: boolean;
  photoUrl: string | null;
  uploading: boolean;
}

const lineOf = (item: OrderItemDto): Line => {
  const bought = item.actualQuantity ?? item.quantity;
  return {
    item,
    weighed: WEIGHTED_UNITS.includes(item.unit),
    weight: String(bought),
    count: bought,
    missing: item.actualQuantity === 0,
    photoUrl: item.weighingPhotoUrl,
    uploading: false,
  };
};

/**
 * A fresh read of the order under the sheet: what the courier has typed, counted and shot stays;
 * the line's stored state (what was reported before, the photo on file) is the server's, so the
 * next save compares against what the server has now.
 */
const relined = (current: readonly Line[], items: readonly OrderItemDto[]): Line[] =>
  items.map((item) => {
    const before = current.find((line) => line.item.id === item.id);
    return before === undefined ? lineOf(item) : { ...before, item };
  });

/**
 * What a scale shows: digits and one decimal point, at most grams' worth of decimals (the API keeps
 * three). A comma from a Russian keyboard is the same point.
 */
const cleanWeight = (raw: string): string => {
  const typed = raw.replace(/,/g, '.').replace(/[^\d.]/g, '');
  const dot = typed.indexOf('.');
  if (dot === -1) return typed;
  return `${typed.slice(0, dot)}.${typed
    .slice(dot + 1)
    .replace(/\./g, '')
    .slice(0, 3)}`;
};

const weightOf = (line: Line) => Number(line.weight.replace(',', '.'));

/**
 * The answer the sheet acts on: given, or — once the time is up — the desk's fallback. The server
 * applies that fallback itself before any weighing is written, so blocking on it is safe even
 * before the server has said so; only the label waits for the server (see the caption below).
 */
const standing = (ask: SubstitutionAskDto, now: number): SubstitutionAnswer | null =>
  ask.answer ?? (Date.parse(ask.dueAt) <= now ? ask.fallback : null);

const ANSWER_TEXT: Record<SubstitutionAnswer, string> = {
  REPLACE: 'заменить похожим, не дороже',
  REMOVE: 'убрать из заказа',
};

/** What the line comes to: nothing when missing, else the scale or the count. */
const boughtOf = (line: Line) => (line.missing ? 0 : line.weighed ? weightOf(line) : line.count);

/** Paid already: what went back cannot be taken again, so the bill may only go down. */
const isPaid = (order: OrderDto) =>
  order.paymentStatus === PAYMENT_STATUS.CAPTURED ||
  order.paymentStatus === PAYMENT_STATUS.PARTIALLY_REFUNDED;

const ENDED_STATUSES: readonly OrderStatus[] = ['CANCELLED', 'FAILED', 'REFUNDED'];
/** The order left the stall under the sheet: said once, then the shift is read again. */
const goneText = (status: OrderStatus | null) =>
  status !== null && ENDED_STATUSES.includes(status)
    ? 'Заказ отменён — покупать его больше не нужно. Обновляем смену'
    : 'Заказ больше не собирается — обновляем смену';

const NO_NETWORK = 'Нет связи — попробуйте ещё раз';
const CAMERA_DENIED =
  'Разрешите приложению камеру в настройках телефона — фото весов снимается только камерой';

/** What went wrong, in the courier's words, and what the sheet does about it. */
interface Failure {
  message: string;
  /** reread: the order changed under the sheet; gone: it is no longer this courier's to buy. */
  then: 'stay' | 'reread' | 'gone';
}

const isNetwork = (cause: unknown) =>
  isApiError(cause) && (cause.status === 0 || cause.code === 'NETWORK');

/** Refusals that mean the order is not this courier's to buy any more, whatever the request. */
function lostOrder(cause: unknown): Failure | null {
  if (!isApiError(cause)) return null;
  if (cause.status === 403) {
    return { message: 'Заказ передан другому курьеру — обновляем смену', then: 'gone' };
  }
  if (cause.status === 404 && /^Order (\S+ )?not found/.test(cause.message)) {
    return { message: 'Заказ больше недоступен — обновляем смену', then: 'gone' };
  }
  return null;
}

/**
 * The weighing refused, mapped from the API (orders.service `reprice` and the repository's
 * `applyActualQuantities`) by its error code; the few rare refusals that share the plain CONFLICT
 * code are told apart by their message, and fall back to a re-read if that ever changes.
 */
function saveFailure(cause: unknown): Failure {
  const generic: Failure = {
    message: 'Не удалось сохранить взвешивание — попробуйте ещё раз',
    then: 'stay',
  };
  if (!isApiError(cause)) return generic;
  if (isNetwork(cause)) return { message: NO_NETWORK, then: 'stay' };
  const lost = lostOrder(cause);
  if (lost !== null) return lost;
  if (cause.code === 'BILL_LIMIT') {
    // The server counts the bill from its own rows: read them again so the sum here matches.
    return { message: 'Больше, чем согласен покупатель — взвесьте меньше', then: 'reread' };
  }
  if (cause.status === 422) {
    return { message: 'Вес не подходит к заказанному — проверьте весы', then: 'stay' };
  }
  if (cause.status !== 409) return generic;

  const said = (text: string) => cause.message.startsWith(text);
  if (cause.code === 'WEIGHING_CLOSED') return { message: goneText(null), then: 'gone' };
  if (cause.code === 'BILL_ONLY_DOWN') {
    // Paid while the courier was weighing: the read brings the payment, and the cap with it.
    return {
      message: 'Заказ уже оплачен — сумму можно только уменьшить. Взвесьте меньше',
      then: 'reread',
    };
  }
  if (cause.code === 'ORDER_CHANGED') {
    return {
      message: 'Заказ изменился, пока вы взвешивали — обновили его, проверьте и сохраните ещё раз',
      then: 'reread',
    };
  }
  if (cause.code === 'LINE_REMOVED') {
    return {
      message: 'Покупатель попросил убрать позицию — отметьте её «Нет у продавца»',
      then: 'reread',
    };
  }
  if (said('The scale photo must be one uploaded through the app')) {
    return { message: 'Фото весов не принято — переснимите его', then: 'stay' };
  }
  if (said('The quantity is out of range')) {
    return { message: 'Вес слишком отличается от заказанного — проверьте весы', then: 'stay' };
  }
  if (said('Nothing is left to deliver')) {
    return {
      message: 'Ничего не нашлось — тогда «Назад» → «Не собрать» → «Ничего нет»',
      then: 'stay',
    };
  }
  return {
    message: 'Заказ уже изменился — обновили его, проверьте и сохраните ещё раз',
    then: 'reread',
  };
}

/** «Спросить покупателя» refused, mapped from substitutions.service `ask`. */
function askFailure(cause: unknown): Failure {
  if (!isApiError(cause) || isNetwork(cause)) return { message: NO_NETWORK, then: 'stay' };
  const lost = lostOrder(cause);
  if (lost !== null) return lost;
  if (cause.code === 'WEIGHING_CLOSED') return { message: goneText(null), then: 'gone' };
  if (cause.status === 409 && cause.message.startsWith('The customer already chose')) {
    // The policy changed under the sheet: the read shows what the customer chose instead.
    return {
      message: 'Покупатель уже выбрал, что делать без товара — смотрите пожелание выше',
      then: 'reread',
    };
  }
  if (cause.status === 404) {
    return { message: 'Позиции уже нет в заказе — обновили его', then: 'reread' };
  }
  return { message: 'Не получилось спросить — попробуйте ещё раз', then: 'stay' };
}

/** While a question waits: the order is read this often, faster once its deadline has passed. */
const POLL_WAITING_MS = 15_000;
const POLL_SETTLING_MS = 3_000;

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

  const [asks, setAsks] = useState<SubstitutionAskDto[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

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
    setAsks([]);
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
    const receivedAt = Date.now();
    setOrder(fetched);
    setLines((before) => relined(before, fetched.items));
    setAsks((before) => mergeAsks(before, receiveAsks(fetched.substitutionAsks, receivedAt)));
    setNow(receivedAt);
    if (!WEIGHING_STATUSES.includes(fetched.status)) leave(goneText(fetched.status));
  }, [orderId, leave]);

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

  const load = useCallback(() => {
    setError(null);
    void read().catch((cause: unknown) => {
      if (current.current !== orderId) return;
      const lost = lostOrder(cause);
      if (lost !== null) leave(lost.message);
      else setError(isNetwork(cause) ? NO_NETWORK : 'Не удалось загрузить заказ');
    });
  }, [read, orderId, leave]);
  useEffect(load, [load]);

  const settle = (failure: Failure) => {
    if (failure.then === 'gone') {
      leave(failure.message);
      return;
    }
    setError(failure.message);
    if (failure.then === 'reread') refresh();
  };

  // The customer's answer arrives over the socket, moved onto this phone's clock as it comes in.
  useEffect(() => {
    const off = api().realtime.on(WS_EVENT.ORDER_SUBSTITUTION, (event) => {
      if (event.orderId !== orderId || current.current !== orderId) return;
      setAsks((before) => upsertSubstitutionAsk(before, event));
      setNow(Date.now());
    });
    return off;
  }, [orderId]);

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

  const unanswered = asks.filter((ask) => ask.answer === null);
  const waiting = unanswered.length > 0;
  /** Past its deadline here, not settled by the server yet: «Проверяем ответ…». */
  const settling = unanswered.some((ask) => Date.parse(ask.dueAt) <= now);
  const nextDue =
    unanswered
      .map((ask) => Date.parse(ask.dueAt))
      .filter((due) => due > now)
      .sort((a, b) => a - b)[0] ?? null;

  useEffect(() => {
    if (!waiting) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [waiting]);

  // A slow poll in case the socket dropped the answer; the moment a deadline passes, the server is
  // asked what stands (its clock settles the question), and asked again often until it says.
  useEffect(() => {
    if (!waiting) return;
    const poll = setInterval(refresh, settling ? POLL_SETTLING_MS : POLL_WAITING_MS);
    const atDeadline =
      nextDue === null
        ? null
        : setTimeout(
            () => {
              setNow(Date.now());
              refresh();
            },
            Math.max(0, nextDue - Date.now()) + 250,
          );
    return () => {
      clearInterval(poll);
      if (atDeadline !== null) clearTimeout(atDeadline);
    };
  }, [waiting, settling, nextDue, refresh]);

  const askCustomer = async (line: Line) => {
    if (askingNow.current || gone) return;
    askingNow.current = true;
    const id = orderId;
    setAsking(line.item.id);
    setError(null);
    try {
      const ask = await api().orders.askSubstitution(id, line.item.id);
      if (current.current !== id) return;
      setAsks((before) => mergeAsks(before, [receiveAsk(ask)]));
      setNow(Date.now());
    } catch (cause) {
      if (current.current === id) settle(askFailure(cause));
    } finally {
      askingNow.current = false;
      if (current.current === id) setAsking(null);
    }
  };

  const update = (id: string, patch: Partial<Line>) =>
    setLines((before) =>
      before.map((line) => (line.item.id === id ? { ...line, ...patch } : line)),
    );

  // The scale as it stands now, from the camera only: a gallery photo could be any day's weighing,
  // and it also answers customers' «Покажите товар» as a live look.
  const shoot = async (line: Line) => {
    const id = orderId;
    let asset: ImagePicker.ImagePickerAsset | undefined;
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setError(CAMERA_DENIED);
        return;
      }
      setError((before) => (before === CAMERA_DENIED ? null : before));
      const picked = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
      asset = picked.canceled ? undefined : picked.assets?.[0];
    } catch {
      setError('Камера не открылась — попробуйте ещё раз');
      return;
    }
    if (!asset || current.current !== id) return;

    update(line.item.id, { uploading: true });
    try {
      const blob = await fetch(asset.uri).then((response) => response.blob());
      const type = asset.mimeType ?? blob.type ?? 'image/jpeg';
      const uploaded = await api().uploads.image('weighing', blob, type);
      if (current.current !== id) return;
      update(line.item.id, { photoUrl: uploaded.url, uploading: false });
    } catch (cause) {
      if (current.current !== id) return;
      update(line.item.id, { uploading: false });
      setError(
        isNetwork(cause)
          ? 'Нет связи — фото не загрузилось, снимите ещё раз'
          : 'Фото не загрузилось — попробуйте ещё раз',
      );
    }
  };

  const save = async () => {
    if (savingNow.current || gone || !order) return;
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
    if (lines.some((line) => line.weighed && !line.missing && !(weightOf(line) > 0))) {
      setError('Вес должен быть числом больше нуля — или отметьте «Нет у продавца»');
      return;
    }
    if (overLimit > 0) {
      setError(
        paid
          ? `Заказ оплачен — сумму можно только уменьшить. Сейчас больше на ${formatMoney(overLimit)} — взвесьте меньше`
          : `Больше, чем согласен покупатель, на ${formatMoney(overLimit)} — взвесьте меньше`,
      );
      return;
    }
    if (lines.some((line) => boughtOf(line) > 0 && answerFor(line) === 'REMOVE')) {
      setError('Покупатель попросил убрать позицию — отметьте её «Нет у продавца»');
      return;
    }
    if (lines.length > 0 && lines.every((line) => boughtOf(line) === 0)) {
      setError('Ничего не нашлось — тогда «Назад» → «Не собрать» → «Ничего нет»');
      return;
    }
    // Weighed lines always (the scale is the point); counted ones only when bought short. A photo
    // only when it is a new one: the server announces a new shot to «Покажите товар», and the one
    // already on file is not a new look.
    const items = lines
      .filter(
        (line) =>
          line.weighed || boughtOf(line) !== (line.item.actualQuantity ?? line.item.quantity),
      )
      .map((line) => ({
        orderItemId: line.item.id,
        actualQuantity: boughtOf(line),
        ...(line.photoUrl && !line.missing && line.photoUrl !== line.item.weighingPhotoUrl
          ? { photoUrl: line.photoUrl }
          : {}),
      }));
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

  if (!order) {
    return (
      <View style={s.root}>
        <Text role="muted">{error ?? 'Загружаем заказ…'}</Text>
        {error && !gone ? <Button label="Повторить" variant="secondary" onPress={load} /> : null}
      </View>
    );
  }

  const total = lines.reduce(
    (sum, line) => sum + Math.round(line.item.unitPrice.amount * (boughtOf(line) || 0)),
    0,
  );
  // The whole bill as the server will count it, against the customer's own limit.
  const bill = Math.max(
    0,
    total +
      order.totals.deliveryFee.amount +
      order.totals.serviceFee.amount -
      order.totals.discount.amount,
  );
  const limit = order.billLimit?.amount ?? null;
  const paid = isPaid(order);
  // The most the bill may come to: the customer's limit, and once paid, what was paid (the server
  // checks both in the same write).
  const cap = Math.min(limit ?? Infinity, paid ? order.totals.total.amount : Infinity);
  const overLimit = Number.isFinite(cap) ? Math.max(0, bill - cap) : 0;
  const askOf = (line: Line) => asks.find((ask) => ask.orderItemId === line.item.id);
  const answerFor = (line: Line) => {
    const ask = askOf(line);
    return ask === undefined ? null : standing(ask, now);
  };
  const calls = order.substitutionPolicy === 'CALL';
  const absent = lines.filter((line) => boughtOf(line) === 0);
  const less = lines.filter(
    (line) => !line.weighed && boughtOf(line) > 0 && boughtOf(line) < line.item.quantity,
  );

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

      {lines.map((line) => {
        const unit = UNIT_LABEL[line.item.unit];
        const name = tr(line.item.name, 'ru');
        return (
          <View key={line.item.id} style={[s.line, line.missing && s.lineGone]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text role="body" numberOfLines={1} style={line.missing ? s.struck : undefined}>
                {name}
              </Text>
              <Text role="caption" style={s.figures}>
                заказано {line.item.quantity} {unit} · {formatMoney(line.item.unitPrice.amount)} /{' '}
                {unit}
              </Text>
              {line.item.comment ? (
                // The customer's own words for this line: «без кости», «покрупнее».
                <Text role="caption" style={s.wishLine}>
                  «{line.item.comment}»
                </Text>
              ) : null}
              <View style={s.controls}>
                {line.missing ? (
                  <Text role="muted" style={{ flex: 1 }}>
                    Нет у продавца — из счёта уберём
                  </Text>
                ) : line.weighed ? (
                  <>
                    <TextInput
                      value={line.weight}
                      onChangeText={(value) => update(line.item.id, { weight: cleanWeight(value) })}
                      keyboardType="decimal-pad"
                      style={s.input}
                      placeholder="0.000"
                      placeholderTextColor={color.inkFaint}
                      accessibilityLabel={`Вес: ${name}`}
                    />
                    <Text role="muted">{unit}</Text>
                    <Pressable
                      onPress={() => void shoot(line)}
                      disabled={line.uploading}
                      style={[s.photo, line.photoUrl ? s.photoDone : null]}
                      accessibilityRole="button"
                      accessibilityLabel={
                        line.photoUrl ? `Переснять фото весов: ${name}` : `Фото весов: ${name}`
                      }
                      accessibilityState={{ disabled: line.uploading, busy: line.uploading }}
                    >
                      {line.photoUrl ? (
                        // Evidence of the weight, not a picture of the goods: shown as shot, no grade.
                        <Image source={{ uri: line.photoUrl }} style={s.thumb} />
                      ) : (
                        <Text
                          role="caption"
                          style={{ color: line.uploading ? color.inkFaint : color.brand600 }}
                        >
                          {line.uploading ? 'Грузим…' : 'Фото весов'}
                        </Text>
                      )}
                    </Pressable>
                  </>
                ) : (
                  <>
                    <Pressable
                      onPress={() => update(line.item.id, { count: Math.max(0, line.count - 1) })}
                      disabled={line.count <= 0}
                      style={[s.step, line.count <= 0 && { opacity: 0.4 }]}
                      accessibilityRole="button"
                      accessibilityLabel={`Меньше: ${name}`}
                    >
                      <Text role="title">−</Text>
                    </Pressable>
                    <Text role="title" style={s.figures}>
                      {line.count} {unit}
                    </Text>
                    <Pressable
                      onPress={() =>
                        update(line.item.id, {
                          count: Math.min(line.item.quantity, line.count + 1),
                        })
                      }
                      disabled={line.count >= line.item.quantity}
                      style={[s.step, line.count >= line.item.quantity && { opacity: 0.4 }]}
                      accessibilityRole="button"
                      accessibilityLabel={`Больше: ${name}`}
                    >
                      <Text role="title">+</Text>
                    </Pressable>
                  </>
                )}
              </View>
              {(() => {
                const ask = askOf(line);
                const answer = answerFor(line);
                const removed = answer === 'REMOVE';
                const locked = removed && line.missing;
                return (
                  <>
                    <Pressable
                      onPress={() => update(line.item.id, { missing: !line.missing })}
                      disabled={locked}
                      hitSlop={8}
                      style={s.toggle}
                      accessibilityRole="switch"
                      accessibilityLabel={`Нет у продавца: ${name}`}
                      accessibilityState={{ checked: line.missing, disabled: locked }}
                    >
                      <Text
                        role="caption"
                        style={{ color: locked ? color.inkFaint : color.brand600 }}
                      >
                        {line.missing
                          ? answer === 'REPLACE'
                            ? 'Взял похожее'
                            : 'Всё-таки есть'
                          : 'Нет у продавца'}
                      </Text>
                    </Pressable>
                    {calls && line.missing && ask === undefined ? (
                      // The customer asked to be called: they answer in their app instead.
                      <Pressable
                        onPress={() => void askCustomer(line)}
                        disabled={asking !== null || gone}
                        style={s.ask}
                        accessibilityRole="button"
                        accessibilityLabel={`Спросить покупателя: ${name}`}
                        accessibilityState={{
                          disabled: asking !== null || gone,
                          busy: asking === line.item.id,
                        }}
                      >
                        <Text role="caption" style={{ color: color.ink }}>
                          {asking === line.item.id ? 'Спрашиваем…' : 'Спросить покупателя'}
                        </Text>
                      </Pressable>
                    ) : null}
                    {ask !== undefined ? (
                      <Text role="caption" style={[s.answer, ask.answer === null && s.waiting]}>
                        {ask.answer !== null
                          ? `${ask.answeredBy === 'timeout' ? 'Без ответа' : ask.answeredBy === 'desk' ? 'Оператор' : 'Покупатель'}: ${ANSWER_TEXT[ask.answer]}${ask.answer === 'REPLACE' ? ` ${formatMoney(line.item.unitPrice.amount)} / ${unit}` : ''}`
                          : isAskOpen(ask, order.status, now)
                            ? `Ждём ответ покупателя · ${askCountdown(ask.dueAt, now)} · иначе: ${ANSWER_TEXT[ask.fallback]}`
                            : // Time is up here, but only the server says whether an answer made
                              // it in: until it does, the fallback is what will stand, not what
                              // the customer said.
                              `Проверяем ответ… · если ответа не было: ${ANSWER_TEXT[ask.fallback]}`}
                      </Text>
                    ) : null}
                  </>
                );
              })()}
            </View>
          </View>
        );
      })}

      {absent.length > 0 || less.length > 0 ? (
        <Text role="caption" style={{ color: color.ink }}>
          Клиенту напишем, чего не было, и пересчитаем сумму
          {absent.length > 0 ? ` · нет: ${absent.length}` : ''}
          {less.length > 0 ? ` · меньше: ${less.length}` : ''}
        </Text>
      ) : null}

      <View style={s.total}>
        <Text role="muted">Итог товаров</Text>
        <Text style={s.totalValue}>{formatMoney(total)}</Text>
      </View>
      {paid ? (
        // Paid: the money is taken, so heavier goods or a line found after all cannot be added.
        <Text role="caption" style={overLimit > 0 ? s.error : s.figures}>
          {overLimit > 0
            ? `Заказ оплачен — сумму можно только уменьшить. Счёт ${formatMoney(bill)} — больше на ${formatMoney(overLimit)}. Взвесьте меньше.`
            : `Заказ оплачен — сумму можно только уменьшить · счёт до ${formatMoney(cap)}, сейчас ${formatMoney(bill)}`}
        </Text>
      ) : limit !== null ? (
        // The customer's own limit for the whole bill: heavier goods only up to it.
        <Text role="caption" style={overLimit > 0 ? s.error : s.figures}>
          {overLimit > 0
            ? `Счёт ${formatMoney(bill)} — больше согласованного на ${formatMoney(overLimit)}. Взвесьте меньше.`
            : `Покупатель согласен на счёт до ${formatMoney(cap)} · ещё можно ${formatMoney(cap - bill)}`}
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
          style={s.toggle}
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
  line: {
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  lineGone: { opacity: 0.7 },
  struck: { textDecorationLine: 'line-through' },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  input: {
    width: 96,
    height: 44,
    borderRadius: radius.paper,
    backgroundColor: color.sand50,
    paddingHorizontal: 12,
    fontSize: scale.lead.fontSize,
    fontFamily: font.displayBold,
    fontVariant: ['tabular-nums'],
    color: color.ink,
  },
  step: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: color.sand50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photo: {
    marginLeft: 'auto',
    height: 44,
    minWidth: 96,
    borderRadius: radius.paper,
    borderWidth: 1,
    borderColor: color.brand300,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    overflow: 'hidden',
  },
  photoDone: { borderColor: color.brand500, padding: 0 },
  thumb: { width: 96, height: 44 },
  // A thumb's worth of height for the text-only taps: the courier works with one hand at a counter.
  toggle: { marginTop: 2, minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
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
  ask: {
    marginTop: 8,
    minHeight: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    borderRadius: radius.paper,
    borderWidth: 1,
    borderColor: color.brand300,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  answer: { marginTop: 6, color: color.ink, fontVariant: ['tabular-nums'] },
  waiting: { color: color.brand600 },
  wishLine: { color: color.ink, fontStyle: 'italic', marginTop: 2 },
  // Pomegranate, as on the shift sheet: the palette's one red, and it reads on paper.
  error: { ...scale.body, color: color.brand500 },
});
