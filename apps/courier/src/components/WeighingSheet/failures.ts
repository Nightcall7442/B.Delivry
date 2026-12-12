/**
 * The weighing sheet's refusals, in the courier's words, with what the sheet does about each, told
 * apart by the API's error codes. Anything unknown falls back to a re-read.
 */
import { isApiError, isNetworkError } from '@bazar/api-client';
import { ERROR_CODE, type OrderStatus } from '@bazar/constants';

/** What went wrong, in the courier's words, and what the sheet does about it. */
export interface Failure {
  message: string;
  /** reread: the order changed under the sheet; gone: it is no longer this courier's to buy. */
  then: 'stay' | 'reread' | 'gone';
}

export const NO_NETWORK = 'Нет связи — попробуйте ещё раз';

/** Refused once, the system asks no more: only the phone's settings can allow the camera now. */
export const CAMERA_DENIED =
  'Разрешите приложению камеру в настройках телефона — фото весов снимается только камерой';

export const CAMERA_FAILED = 'Камера не открылась — попробуйте ещё раз';

export const NOTHING_FOUND = 'Ничего не нашлось — тогда «Назад» → «Не собрать» → «Ничего нет»';

export const LINE_REMOVED = 'Покупатель попросил убрать позицию — отметьте её «Нет у продавца»';

const ENDED_STATUSES: readonly OrderStatus[] = ['CANCELLED', 'FAILED', 'REFUNDED'];

/** The order left the stall under the sheet: said once, then the shift is read again. */
export const goneText = (status: OrderStatus | null): string =>
  status !== null && ENDED_STATUSES.includes(status)
    ? 'Заказ отменён — покупать его больше не нужно. Обновляем смену'
    : 'Заказ больше не собирается — обновляем смену';

/** Refusals that mean the order is not this courier's to buy any more, whatever the request. */
export function lostOrder(cause: unknown): Failure | null {
  if (!isApiError(cause)) return null;
  if (cause.status === 403) {
    return { message: 'Заказ передан другому курьеру — обновляем смену', then: 'gone' };
  }
  if (cause.status === 404 && /^Order (\S+ )?not found/.test(cause.message)) {
    return { message: 'Заказ больше недоступен — обновляем смену', then: 'gone' };
  }
  return null;
}

/** The first read of the order failed: the order gone, or a retry worth offering. */
export const loadFailure = (cause: unknown): Failure =>
  lostOrder(cause) ?? {
    message: isNetworkError(cause) ? NO_NETWORK : 'Не удалось загрузить заказ',
    then: 'stay',
  };

/**
 * The weighing refused, mapped from the API (orders.service `reprice` and the repository's
 * `applyActualQuantities`).
 */
export function saveFailure(cause: unknown): Failure {
  const generic: Failure = {
    message: 'Не удалось сохранить взвешивание — попробуйте ещё раз',
    then: 'stay',
  };
  if (isNetworkError(cause)) return { message: NO_NETWORK, then: 'stay' };
  if (!isApiError(cause)) return generic;
  const lost = lostOrder(cause);
  if (lost !== null) return lost;
  if (cause.code === ERROR_CODE.BILL_LIMIT) {
    // The server counts the bill from its own rows: read them again so the sum here matches.
    return { message: 'Больше, чем согласен покупатель — взвесьте меньше', then: 'reread' };
  }
  if (cause.status === 422) {
    return { message: 'Вес не подходит к заказанному — проверьте весы', then: 'stay' };
  }
  if (cause.status !== 409) return generic;

  if (cause.code === ERROR_CODE.WEIGHING_CLOSED) return { message: goneText(null), then: 'gone' };
  if (cause.code === ERROR_CODE.BILL_ONLY_DOWN) {
    // Paid while the courier was weighing: the read brings the payment, and the cap with it.
    return {
      message: 'Заказ уже оплачен — сумму можно только уменьшить. Взвесьте меньше',
      then: 'reread',
    };
  }
  if (cause.code === ERROR_CODE.ORDER_CHANGED) {
    return {
      message: 'Заказ изменился, пока вы взвешивали — обновили его, проверьте и сохраните ещё раз',
      then: 'reread',
    };
  }
  if (cause.code === ERROR_CODE.LINE_REMOVED) return { message: LINE_REMOVED, then: 'reread' };
  if (cause.code === ERROR_CODE.PHOTO_NOT_UPLOADED) {
    return { message: 'Фото весов не принято — переснимите его', then: 'stay' };
  }
  if (cause.code === ERROR_CODE.QUANTITY_OUT_OF_RANGE) {
    return { message: 'Вес слишком отличается от заказанного — проверьте весы', then: 'stay' };
  }
  if (cause.code === ERROR_CODE.NOTHING_LEFT) return { message: NOTHING_FOUND, then: 'stay' };
  return {
    message: 'Заказ уже изменился — обновили его, проверьте и сохраните ещё раз',
    then: 'reread',
  };
}

/** «Спросить покупателя» refused, mapped from substitutions.service `ask`. */
export function askFailure(cause: unknown): Failure {
  if (isNetworkError(cause) || !isApiError(cause)) return { message: NO_NETWORK, then: 'stay' };
  const lost = lostOrder(cause);
  if (lost !== null) return lost;
  if (cause.code === ERROR_CODE.WEIGHING_CLOSED) return { message: goneText(null), then: 'gone' };
  if (cause.code === ERROR_CODE.POLICY_NOT_CALL) {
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

/** A weighing photo that did not upload: the line keeps its old one, or none. */
export const uploadFailure = (cause: unknown): string =>
  isNetworkError(cause)
    ? 'Нет связи — фото не загрузилось, снимите ещё раз'
    : 'Фото не загрузилось — попробуйте ещё раз';
