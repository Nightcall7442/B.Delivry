/**
 * One API client for the panel. Everything here runs in the browser: the
 * dispatcher is a signed-in operator, and nothing is public.
 */
import { createApiClient, isApiError, type ApiClient, type Tokens } from '@bazar/api-client';
import { COUNTER_TOO_LOW } from '@bazar/storefront';

const TOKENS_KEY = 'bazar.admin.tokens';
const BASE_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/api/v1';

const signedOutListeners = new Set<() => void>();

export const browserTokens = {
  get(): Tokens | null {
    try {
      const raw = window.localStorage.getItem(TOKENS_KEY);
      return raw ? (JSON.parse(raw) as Tokens) : null;
    } catch {
      return null;
    }
  },
  set(tokens: Tokens | null) {
    try {
      if (tokens) window.localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
      else window.localStorage.removeItem(TOKENS_KEY);
    } catch {
      // Session lasts for this page only.
    }
  },
};

/** A failed refresh anywhere logs the panel out. */
export const onSignedOut = (listener: () => void): (() => void) => {
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
};

let client: ApiClient | null = null;

export function api(): ApiClient {
  client ??= createApiClient({
    baseUrl: BASE_URL,
    tokens: browserTokens,
    locale: () => 'ru',
    onSignedOut: () => signedOutListeners.forEach((listener) => listener()),
  });
  return client;
}

/**
 * What the API's codes mean at the desk. The server's own message is English and meant for logs;
 * the desk reads Russian, so only codes with a known meaning get a sentence of their own.
 */
const FORBIDDEN = 'Нет прав на это действие';
const CHANGED = 'Уже изменилось — обновите страницу и попробуйте снова';
const REFUSED = 'Сейчас это сделать нельзя';
const VALIDATION = 'Проверьте введённые данные';
const NOT_FOUND = 'Не найдено — возможно, уже удалено';
const OFFLINE = 'Нет связи с сервером';

const CODE_TEXT: Record<string, string> = {
  FORBIDDEN,
  VALIDATION,
  NOT_FOUND,
  NETWORK: OFFLINE,
  RATE_LIMITED: 'Слишком часто — подождите минуту и попробуйте снова',
  PAYLOAD_TOO_LARGE: 'Файл слишком большой',
  INVALID_STATE_TRANSITION: 'Заказ уже в другом статусе — обновите страницу',
  ORDER_NOT_CANCELLABLE: 'Этот заказ уже нельзя отменить',
  ORDER_CHANGED: CHANGED,
  WEIGHING_CLOSED: 'Курьер уже закончил покупку',
  NOT_PICKED_UP: 'Курьер ещё не забрал заказ у продавца',
  BILL_LIMIT: 'Сумма выйдет за предел, на который согласился покупатель',
  ASK_SETTLED: 'Уже ответили',
  INSUFFICIENT_BALANCE: 'На балансе не хватает денег',
  PAYMENT_FAILED: 'Оплата не прошла',
  PAYMENT_NOT_REFUNDABLE: 'Этот платёж нельзя вернуть',
  NO_COURIER_AVAILABLE: 'Свободных курьеров нет',
  COURIER_BUSY: 'Курьер уже везёт другой заказ',
  OFFER_EXPIRED: 'Предложение курьеру уже истекло',
  STORE_CLOSED: 'Точка сейчас закрыта',
};

/**
 * A plain CONFLICT is two things. A race — the row moved between the read and the write — is
 * worth a reload, and the API says so in its message («meanwhile», «retry»). Anything else is a
 * standing refusal that a reload will not change, so it gets its own sentence where the desk can
 * meet it, and otherwise a neutral one: never «уже изменилось» for something that did not.
 */
const RACE = /meanwhile|concurrently|retry|try again|reload|^The order is \w+, no longer /i;
const CONFLICT_TEXT: readonly [RegExp, string][] = [
  [/^The courier is not on shift$/, 'Курьер не на смене'],
  [/^The order no longer needs a courier$/, 'Заказу курьер уже не нужен'],
  [/^Release the courier first/, 'Сначала снимите курьера — доставка уже назначена'],
  [/^The trip is already /, 'Доставка уже в другом статусе — обновите страницу'],
  [/^The order is closed$/, 'Заказ уже закрыт'],
  [/^Finish or fail the trip from the delivery/, 'Это закрывается из доставки, не из заказа'],
  [/^No courier is on this trip/, 'На доставке нет курьера — сначала назначьте его'],
  [/^Only invoice orders are marked paid/, 'Вручную отмечается оплата только заказов по счёту'],
  [/^Already paid$/, 'Уже оплачено'],
  [/already answered$/i, 'Уже ответили'],
  [/^The time to answer is up$/, 'Время на ответ вышло'],
  [/^The ask has expired/, 'Запрос уже истёк — покупатель может попросить снова'],
  [/^A counter above the list price/, 'Цена должна быть ниже, чем на витрине'],
  [/too deep a cut$/, COUNTER_TOO_LOW],
  [/^A sale price must be below /, 'Цена со скидкой должна быть ниже самой низкой за неделю'],
];

function conflictText(message: string): string {
  if (RACE.test(message)) return CHANGED;
  return CONFLICT_TEXT.find(([pattern]) => pattern.test(message))?.[1] ?? REFUSED;
}

/** The API's field names, as the desk's forms label them; an unknown one is shown as it is. */
const FIELD_LABEL: Record<string, string> = {
  reason: 'причина',
  phone: 'телефон',
  name: 'название',
  price: 'цена',
  amount: 'сумма',
  minOrder: 'минимальный заказ',
  freeDeliveryThreshold: 'бесплатная доставка от',
  schedule: 'часы работы',
  chainSlug: 'сеть',
};

/** «Проверьте поле: причина» when the API named the fields, the general sentence otherwise. */
function validationText(details: Record<string, string[]> | undefined): string {
  // `schedule.0.opensAt` is the schedule's; `_` is the request as a whole, not a field.
  const fields = [...new Set(Object.keys(details ?? {}).map((path) => path.split('.')[0] ?? ''))]
    .filter((field) => field !== '' && field !== '_')
    .map((field) => FIELD_LABEL[field] ?? field);
  if (fields.length === 0) return VALIDATION;
  return `${fields.length === 1 ? 'Проверьте поле' : 'Проверьте поля'}: ${fields.join(', ')}`;
}

/** When the code is new to the panel, the HTTP status still says what kind of refusal it was. */
const STATUS_TEXT: Record<number, string> = {
  0: OFFLINE,
  400: VALIDATION,
  403: FORBIDDEN,
  404: NOT_FOUND,
  409: REFUSED,
  422: VALIDATION,
};

/**
 * What the API refused, in the desk's words: by code, then by status. Server faults (INTERNAL,
 * 5xx, a body that was not ours) and anything unknown say the caller's `fallback`, which names what
 * did not happen; the raw English message never reaches the screen.
 */
export function apiErrorText(error: unknown, fallback: string): string {
  if (!isApiError(error)) return fallback;
  if (error.status >= 500 || error.code === 'INTERNAL' || error.code === 'MALFORMED_RESPONSE') {
    return fallback;
  }
  if (error.code === 'CONFLICT') return conflictText(error.message);
  if (error.code === 'VALIDATION') return validationText(error.details);
  return CODE_TEXT[error.code] ?? STATUS_TEXT[error.status] ?? fallback;
}
