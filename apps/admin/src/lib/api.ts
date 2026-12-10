/**
 * One API client for the panel. Everything here runs in the browser: the
 * dispatcher is a signed-in operator, and nothing is public.
 */
import { createApiClient, isApiError, type ApiClient, type Tokens } from '@bazar/api-client';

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
const CONFLICT = 'Уже изменилось — обновите страницу и попробуйте снова';
const VALIDATION = 'Проверьте введённые данные';
const NOT_FOUND = 'Не найдено — возможно, уже удалено';
const OFFLINE = 'Нет связи с сервером';

const CODE_TEXT: Record<string, string> = {
  FORBIDDEN,
  CONFLICT,
  VALIDATION,
  NOT_FOUND,
  NETWORK: OFFLINE,
  RATE_LIMITED: 'Слишком часто — подождите минуту и попробуйте снова',
  PAYLOAD_TOO_LARGE: 'Файл слишком большой',
  INVALID_STATE_TRANSITION: 'Заказ уже в другом статусе — обновите страницу',
  ORDER_NOT_CANCELLABLE: 'Этот заказ уже нельзя отменить',
  BILL_LIMIT: 'Сумма выйдет за предел, на который согласился покупатель',
  INSUFFICIENT_BALANCE: 'На балансе не хватает денег',
  PAYMENT_FAILED: 'Оплата не прошла',
  PAYMENT_NOT_REFUNDABLE: 'Этот платёж нельзя вернуть',
  NO_COURIER_AVAILABLE: 'Свободных курьеров нет',
  COURIER_BUSY: 'Курьер уже везёт другой заказ',
  OFFER_EXPIRED: 'Предложение курьеру уже истекло',
  STORE_CLOSED: 'Точка сейчас закрыта',
};

/** When the code is new to the panel, the HTTP status still says what kind of refusal it was. */
const STATUS_TEXT: Record<number, string> = {
  0: OFFLINE,
  400: VALIDATION,
  403: FORBIDDEN,
  404: NOT_FOUND,
  409: CONFLICT,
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
  return CODE_TEXT[error.code] ?? STATUS_TEXT[error.status] ?? fallback;
}
