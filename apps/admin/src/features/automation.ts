/**
 * The autopilot in the desk's words: what each reason and verdict means, with the number behind it.
 */
import type {
  AutomationMode,
  DecisionReason,
  DecisionVerdict,
  HumanVerdict,
} from '@bazar/constants';
import type { DecisionReasonDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';

export const MODE_LABEL: Record<AutomationMode, { title: string; text: string }> = {
  off: {
    title: 'Выключен',
    text: 'Автопилот ничего не решает и не записывает. Работает только старый переключатель «наличные — сразу» из настроек.',
  },
  shadow: {
    title: 'Тень',
    text: 'Автопилот решает каждый заказ и записывает решение, но подтверждаете вы. Его решения сравниваются с вашими — так видно, можно ли ему доверять. Срок ответа действует и здесь: не ответили вовремя — сработает выбранное ниже (тревога или отмена).',
  },
  live: {
    title: 'Боевой',
    text: 'Заказы, которые прошли все правила, подтверждаются сами и сразу уходят курьерам. Остальные ждут вас — с причинами.',
  },
};

export const VERDICT_LABEL: Record<DecisionVerdict, string> = {
  confirm: 'подтвердил бы',
  review: 'нужен человек',
  // Only on decisions from before every method was paid after confirming.
  wait: 'ждал оплату (старое правило)',
};

export const HUMAN_LABEL: Record<HumanVerdict, string> = {
  confirm: 'подтвердили',
  cancel: 'отклонили',
};

const REASON_TEXT: Record<DecisionReason, string> = {
  // No longer given: shown on old decisions only.
  awaiting_payment: 'Ждал оплату (старое правило)',
  method_not_allowed: 'Способ оплаты только через человека',
  total_above_limit: 'Сумма выше лимита',
  too_many_items: 'Много позиций',
  new_customer: 'Новый покупатель',
  recent_problems: 'Были проблемы с заказами',
  group_order: 'Часть сборного заказа',
};

export const reasonTitle = (code: DecisionReason): string => REASON_TEXT[code];

/** «Сумма выше лимита: 1 250 000 сум при лимите 1 000 000 сум». */
export function describeReason(reason: DecisionReasonDto): string {
  const title = REASON_TEXT[reason.code];
  if (reason.actual === undefined || reason.limit === undefined) return title;
  if (reason.code === 'total_above_limit') {
    return `${title}: ${formatMoney(reason.actual)} при лимите ${formatMoney(reason.limit)}`;
  }
  if (reason.code === 'new_customer') {
    return `${title}: доставлено ${reason.actual}, нужно ${reason.limit}`;
  }
  return `${title}: ${reason.actual} при лимите ${reason.limit}`;
}
