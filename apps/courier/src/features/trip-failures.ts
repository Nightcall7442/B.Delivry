/**
 * A trip step the server refused, in the courier's words, and whether the shift is read again.
 * Told apart by the API's error codes; anything unknown keeps the old rule: a conflict means the
 * order moved under the courier, so the card is read again; anything else is shown as it came.
 */
import { isApiError } from '@bazar/api-client';
import { ERROR_CODE } from '@bazar/constants';

export interface TripFailure {
  message: string;
  /** The trip on screen is stale: read the shift again. */
  reload: boolean;
}

/** Refusals that are the courier's to fix where they stand: the card on screen is still right. */
const STAY: Partial<Record<string, string>> = {
  [ERROR_CODE.TOO_FAR_FROM_DROPOFF]:
    'Вы далеко от адреса клиента — подойдите к двери и нажмите ещё раз',
  [ERROR_CODE.ASK_OPEN]: 'Дождитесь ответа покупателя на вопрос о замене',
  [ERROR_CODE.INVALID_HANDOVER_CODE]: 'Код не совпал — спросите у покупателя ещё раз',
};

export const CHANGED = 'Заказ уже изменился — обновили смену';

export function tripFailure(cause: unknown): TripFailure {
  if (isApiError(cause)) {
    const stay = STAY[cause.code];
    if (stay !== undefined) return { message: stay, reload: false };
    // The card showed a step past the stall for a trip that never picked up: read where it is.
    if (cause.code === ERROR_CODE.NOT_PICKED_UP) {
      return { message: 'Сначала заберите заказ у продавца', reload: true };
    }
    // The order moved under the courier (cancelled by the customer or the stall, closed by the
    // desk): the card is dead. Read the trip again so it clears instead of staying on screen.
    if (cause.status === 409) return { message: CHANGED, reload: true };
  }
  return {
    message: cause instanceof Error ? cause.message : 'Что-то пошло не так',
    reload: false,
  };
}
