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
 */
import { WEIGHTED_UNITS, type SubstitutionAnswer } from '@bazar/constants';
import { isApiError } from '@bazar/api-client';
import { Button, Text, api, color, font, radius, scale } from '@bazar/mobile';
import { SUBSTITUTION_TEXT, UNIT_LABEL, tr } from '@bazar/storefront';
import { WS_EVENT, type OrderDto, type OrderItemDto, type SubstitutionAskDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, TextInput, View } from 'react-native';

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

const weightOf = (line: Line) => Number(line.weight.replace(',', '.'));

/** The answer that stands: given, or — once the time is up — the desk's fallback. */
const standing = (ask: SubstitutionAskDto, now: number): SubstitutionAnswer | null =>
  ask.answer ?? (new Date(ask.dueAt).getTime() <= now ? ask.fallback : null);

const ANSWER_TEXT: Record<SubstitutionAnswer, string> = {
  REPLACE: 'заменить похожим, не дороже',
  REMOVE: 'убрать из заказа',
};

const countdown = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
/** What the line comes to: nothing when missing, else the scale or the count. */
const boughtOf = (line: Line) => (line.missing ? 0 : line.weighed ? weightOf(line) : line.count);

export function WeighingSheet({
  orderId,
  busy,
  onDone,
}: {
  orderId: string;
  busy: boolean;
  /** Called once the actual quantities are saved; the caller taps "picked up" next. */
  onDone: () => void;
}) {
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [asks, setAsks] = useState<SubstitutionAskDto[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    api()
      .orders.get(orderId)
      .then((fetched) => {
        setOrder(fetched);
        setAsks(fetched.substitutionAsks);
        setLines(
          fetched.items.map((item) => {
            const weighed = WEIGHTED_UNITS.includes(item.unit);
            const bought = item.actualQuantity ?? item.quantity;
            return {
              item,
              weighed,
              weight: String(bought),
              count: bought,
              missing: item.actualQuantity === 0,
              photoUrl: item.weighingPhotoUrl,
              uploading: false,
            };
          }),
        );
      })
      .catch(() => setError('Не удалось загрузить заказ'));
  }, [orderId]);

  // The customer's answer arrives over the socket; the order is re-read on a slow poll in case the
  // socket dropped it. Only the questions are taken from it: the sheet's own edits stay.
  const refreshAsks = useCallback(async () => {
    const fetched = await api().orders.get(orderId);
    setAsks(fetched.substitutionAsks);
  }, [orderId]);
  const open = asks.some((ask) => ask.answer === null);
  useEffect(() => {
    const off = api().realtime.on(WS_EVENT.ORDER_SUBSTITUTION, (event) => {
      if (event.orderId !== orderId) return;
      const { orderId: _order, ...ask } = event;
      setAsks((before) => [...before.filter((entry) => entry.id !== ask.id), ask]);
    });
    return off;
  }, [orderId]);
  useEffect(() => {
    if (!open) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void refreshAsks().catch(() => undefined), 15_000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [open, refreshAsks]);

  const askCustomer = async (line: Line) => {
    setAsking(line.item.id);
    setError(null);
    try {
      const ask = await api().orders.askSubstitution(orderId, line.item.id);
      setAsks((before) => [...before.filter((entry) => entry.id !== ask.id), ask]);
      setNow(Date.now());
    } catch (cause) {
      setError(
        isApiError(cause)
          ? `Не получилось спросить: ${cause.message}`
          : 'Нет связи — попробуйте ещё раз',
      );
    } finally {
      setAsking(null);
    }
  };

  const update = (id: string, patch: Partial<Line>) =>
    setLines((current) =>
      current.map((line) => (line.item.id === id ? { ...line, ...patch } : line)),
    );

  // The scale as it stands now, from the camera only: a gallery photo could be any day's weighing,
  // and it also answers customers' «Покажите товар» as a live look.
  const shoot = async (line: Line) => {
    let asset: ImagePicker.ImagePickerAsset | undefined;
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setError(
          'Разрешите приложению камеру в настройках телефона — фото весов снимается только камерой',
        );
        return;
      }
      const picked = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
      asset = picked.canceled ? undefined : picked.assets?.[0];
    } catch {
      setError('Камера не открылась — попробуйте ещё раз');
      return;
    }
    if (!asset) return;

    update(line.item.id, { uploading: true });
    try {
      const blob = await fetch(asset.uri).then((response) => response.blob());
      const type = asset.mimeType ?? blob.type ?? 'image/jpeg';
      const uploaded = await api().uploads.image('weighing', blob, type);
      update(line.item.id, { photoUrl: uploaded.url, uploading: false });
    } catch {
      update(line.item.id, { uploading: false });
      setError('Фото не загрузилось — попробуйте ещё раз');
    }
  };

  const save = async () => {
    setError(null);
    if (lines.some((line) => line.weighed && !line.missing && !(weightOf(line) > 0))) {
      setError('Вес должен быть числом больше нуля — или отметьте «Нет у продавца»');
      return;
    }
    if (overLimit > 0) {
      setError(`Больше, чем согласен покупатель, на ${formatMoney(overLimit)} — взвесьте меньше`);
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
    // Weighed lines always (the scale is the point); counted ones only when bought short.
    const items = lines
      .filter(
        (line) =>
          line.weighed || boughtOf(line) !== (line.item.actualQuantity ?? line.item.quantity),
      )
      .map((line) => ({
        orderItemId: line.item.id,
        actualQuantity: boughtOf(line),
        ...(line.photoUrl && !line.missing ? { photoUrl: line.photoUrl } : {}),
      }));
    setSaving(true);
    try {
      if (items.length > 0) await api().orders.actualQuantities(orderId, items);
      onDone();
    } catch (cause) {
      setError(
        isApiError(cause) && cause.code === 'BILL_LIMIT'
          ? 'Больше, чем согласен покупатель — взвесьте меньше'
          : isApiError(cause) && cause.status === 409
            ? 'Вес сильно отличается от заказанного, заказ уже изменился или уже оплачен (тогда сумму можно только уменьшить) — проверьте весы, при необходимости позвоните оператору'
            : 'Не удалось сохранить взвешивание',
      );
    } finally {
      setSaving(false);
    }
  };

  if (!order) return <Text role="muted">{error ?? 'Загружаем заказ…'}</Text>;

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
  const overLimit = limit === null ? 0 : Math.max(0, bill - limit);
  const askOf = (line: Line) => asks.find((ask) => ask.orderItemId === line.item.id);
  const answerFor = (line: Line) => {
    const ask = askOf(line);
    return ask === undefined ? null : standing(ask, now);
  };
  const calls = order.substitutionPolicy === 'CALL';
  const gone = lines.filter((line) => boughtOf(line) === 0);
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
        return (
          <View key={line.item.id} style={[s.line, line.missing && s.lineGone]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text role="body" numberOfLines={1} style={line.missing ? s.struck : undefined}>
                {tr(line.item.name, 'ru')}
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
                      onChangeText={(value) =>
                        update(line.item.id, { weight: value.replace(/[^\d.,]/g, '') })
                      }
                      keyboardType="decimal-pad"
                      style={s.input}
                      placeholder="0.000"
                      placeholderTextColor={color.inkFaint}
                      accessibilityLabel={`Вес: ${tr(line.item.name, 'ru')}`}
                    />
                    <Text role="muted">{unit}</Text>
                    <Pressable
                      onPress={() => void shoot(line)}
                      disabled={line.uploading}
                      style={[s.photo, line.photoUrl ? s.photoDone : null]}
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
                      accessibilityLabel="Меньше"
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
                      accessibilityLabel="Больше"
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
                return (
                  <>
                    <Pressable
                      onPress={() => update(line.item.id, { missing: !line.missing })}
                      disabled={removed && line.missing}
                      hitSlop={8}
                      style={{ marginTop: 6, alignSelf: 'flex-start' }}
                      accessibilityRole="switch"
                      accessibilityState={{
                        checked: line.missing,
                        disabled: removed && line.missing,
                      }}
                    >
                      <Text
                        role="caption"
                        style={{ color: removed && line.missing ? color.inkFaint : color.brand600 }}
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
                        disabled={asking !== null}
                        style={s.ask}
                        accessibilityRole="button"
                        accessibilityState={{
                          disabled: asking !== null,
                          busy: asking === line.item.id,
                        }}
                      >
                        <Text role="caption" style={{ color: color.ink }}>
                          {asking === line.item.id ? 'Спрашиваем…' : 'Спросить покупателя'}
                        </Text>
                      </Pressable>
                    ) : null}
                    {ask !== undefined ? (
                      <Text role="caption" style={[s.answer, answer === null && s.waiting]}>
                        {answer === null
                          ? `Ждём ответ покупателя · ${countdown(new Date(ask.dueAt).getTime() - now)} · иначе: ${ANSWER_TEXT[ask.fallback]}`
                          : `${ask.answer === null || ask.answeredBy === 'timeout' ? 'Без ответа' : ask.answeredBy === 'desk' ? 'Оператор' : 'Покупатель'}: ${ANSWER_TEXT[answer]}${answer === 'REPLACE' ? ` ${formatMoney(line.item.unitPrice.amount)} / ${unit}` : ''}`}
                      </Text>
                    ) : null}
                  </>
                );
              })()}
            </View>
          </View>
        );
      })}

      {gone.length > 0 || less.length > 0 ? (
        <Text role="caption" style={{ color: color.ink }}>
          Клиенту напишем, чего не было, и пересчитаем сумму
          {gone.length > 0 ? ` · нет: ${gone.length}` : ''}
          {less.length > 0 ? ` · меньше: ${less.length}` : ''}
        </Text>
      ) : null}

      <View style={s.total}>
        <Text role="muted">Итог товаров</Text>
        <Text style={s.totalValue}>{formatMoney(total)}</Text>
      </View>
      {limit !== null ? (
        // The customer's own limit for the whole bill: heavier goods only up to it.
        <Text role="caption" style={overLimit > 0 ? s.error : s.figures}>
          {overLimit > 0
            ? `Счёт ${formatMoney(bill)} — больше согласованного на ${formatMoney(overLimit)}. Взвесьте меньше.`
            : `Покупатель согласен на счёт до ${formatMoney(limit)} · ещё можно ${formatMoney(limit - bill)}`}
        </Text>
      ) : null}

      {error ? <Text style={s.error}>{error}</Text> : null}

      <Button
        label={saving || busy ? 'Секунду…' : 'Сохранить и забрать'}
        disabled={saving || busy || overLimit > 0 || lines.some((line) => line.uploading)}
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
