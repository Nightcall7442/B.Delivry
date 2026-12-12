/**
 * One line of the weighing sheet: what was ordered, the customer's wish for it, the scale or the
 * count, «Нет у продавца», and — when the customer asked to be called — their answer about it.
 */
import type { OrderStatus, SubstitutionAnswer } from '@bazar/constants';
import { Text, color, font, radius, scale } from '@bazar/mobile';
import {
  SUBSTITUTION_ANSWER_TEXT,
  UNIT_LABEL,
  askCountdown,
  isAskOpen,
  tr,
} from '@bazar/storefront';
import type { SubstitutionAskDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { Image, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { cleanWeight, type Line } from './lines';

const ANSWERED_BY: Record<NonNullable<SubstitutionAskDto['answeredBy']>, string> = {
  customer: 'Покупатель',
  desk: 'Оператор',
  timeout: 'Без ответа',
};

/**
 * Where the question stands, under the line. Once answered: who answered and what, with the price
 * a replacement may not exceed. While open: the countdown and what silence means. Past the
 * deadline here, only the server says whether an answer made it in: until it does, the fallback is
 * what will stand, not what the customer said.
 */
function askCaption(
  ask: SubstitutionAskDto,
  line: Line,
  orderStatus: OrderStatus,
  now: number,
): string {
  if (ask.answer !== null) {
    const by = ask.answeredBy === null ? ANSWERED_BY.customer : ANSWERED_BY[ask.answeredBy];
    const price =
      ask.answer === 'REPLACE'
        ? ` ${formatMoney(line.item.unitPrice.amount)} / ${UNIT_LABEL[line.item.unit]}`
        : '';
    return `${by}: ${SUBSTITUTION_ANSWER_TEXT[ask.answer]}${price}`;
  }
  const fallback = SUBSTITUTION_ANSWER_TEXT[ask.fallback];
  return isAskOpen(ask, orderStatus, now)
    ? `Ждём ответ покупателя · ${askCountdown(ask.dueAt, now)} · иначе: ${fallback}`
    : `Проверяем ответ… · если ответа не было: ${fallback}`;
}

export function WeighingLine({
  line,
  ask,
  answer,
  orderStatus,
  now,
  canAsk,
  asking,
  onChange,
  onShoot,
  onAsk,
}: {
  line: Line;
  /** The courier's question about this line, once asked. */
  ask: SubstitutionAskDto | undefined;
  /** The answer that stands for it (see `standingAnswer`). */
  answer: SubstitutionAnswer | null;
  orderStatus: OrderStatus;
  now: number;
  /** The customer asked to be called: a missing line may be put to them in their app. */
  canAsk: boolean;
  /** «Спросить покупателя» is out: `busy` for this line, `blocked` for another (or the order gone). */
  asking: 'busy' | 'blocked' | null;
  onChange: (patch: Partial<Line>) => void;
  onShoot: () => void;
  onAsk: () => void;
}) {
  const unit = UNIT_LABEL[line.item.unit];
  const name = tr(line.item.name, 'ru');
  // The customer asked to take it off: a line marked missing stays missing.
  const locked = answer === 'REMOVE' && line.missing;
  const { quantity } = line.item;

  return (
    <View style={[s.line, line.missing && s.lineGone]}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text role="body" numberOfLines={1} style={line.missing ? s.struck : undefined}>
          {name}
        </Text>
        <Text role="caption" style={s.figures}>
          заказано {quantity} {unit} · {formatMoney(line.item.unitPrice.amount)} / {unit}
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
                onChangeText={(value) => onChange({ weight: cleanWeight(value) })}
                keyboardType="decimal-pad"
                style={s.input}
                placeholder="0.000"
                placeholderTextColor={color.inkFaint}
                accessibilityLabel={`Вес: ${name}`}
              />
              <Text role="muted">{unit}</Text>
              <Pressable
                onPress={onShoot}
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
                onPress={() => onChange({ count: Math.max(0, line.count - 1) })}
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
                onPress={() => onChange({ count: Math.min(quantity, line.count + 1) })}
                disabled={line.count >= quantity}
                style={[s.step, line.count >= quantity && { opacity: 0.4 }]}
                accessibilityRole="button"
                accessibilityLabel={`Больше: ${name}`}
              >
                <Text role="title">+</Text>
              </Pressable>
            </>
          )}
        </View>
        <Pressable
          onPress={() => onChange({ missing: !line.missing })}
          disabled={locked}
          hitSlop={8}
          style={s.toggle}
          accessibilityRole="switch"
          accessibilityLabel={`Нет у продавца: ${name}`}
          accessibilityState={{ checked: line.missing, disabled: locked }}
        >
          <Text role="caption" style={{ color: locked ? color.inkFaint : color.brand600 }}>
            {line.missing
              ? answer === 'REPLACE'
                ? 'Взял похожее'
                : 'Всё-таки есть'
              : 'Нет у продавца'}
          </Text>
        </Pressable>
        {canAsk && line.missing && ask === undefined ? (
          // The customer asked to be called: they answer in their app instead.
          <Pressable
            onPress={onAsk}
            disabled={asking !== null}
            style={s.ask}
            accessibilityRole="button"
            accessibilityLabel={`Спросить покупателя: ${name}`}
            accessibilityState={{ disabled: asking !== null, busy: asking === 'busy' }}
          >
            <Text role="caption" style={{ color: color.ink }}>
              {asking === 'busy' ? 'Спрашиваем…' : 'Спросить покупателя'}
            </Text>
          </Pressable>
        ) : null}
        {ask !== undefined ? (
          <Text role="caption" style={[s.answer, ask.answer === null && s.waiting]}>
            {askCaption(ask, line, orderStatus, now)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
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
});
