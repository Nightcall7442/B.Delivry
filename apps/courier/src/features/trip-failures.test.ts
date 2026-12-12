import { describe, expect, it } from '@jest/globals';
import { ApiError } from '@bazar/api-client';

import { CHANGED, tripFailure } from './trip-failures';

const refusal = (status: number, code: string, message = 'x') =>
  new ApiError(status, { code, message });

describe('a trip step the server refused', () => {
  it('keeps the card for what the courier fixes where they stand', () => {
    expect(tripFailure(refusal(422, 'TOO_FAR_FROM_DROPOFF'))).toEqual({
      message: 'Вы далеко от адреса клиента — подойдите к двери и нажмите ещё раз',
      reload: false,
    });
    expect(tripFailure(refusal(409, 'ASK_OPEN'))).toEqual({
      message: 'Дождитесь ответа покупателя на вопрос о замене',
      reload: false,
    });
    expect(tripFailure(refusal(422, 'INVALID_HANDOVER_CODE')).reload).toBe(false);
  });

  it('reads the shift again when the card is ahead of the trip, or the order moved', () => {
    expect(tripFailure(refusal(409, 'NOT_PICKED_UP'))).toEqual({
      message: 'Сначала заберите заказ у продавца',
      reload: true,
    });
    expect(tripFailure(refusal(409, 'CONFLICT', 'The order is closed'))).toEqual({
      message: CHANGED,
      reload: true,
    });
  });

  it('shows anything else as it came', () => {
    expect(tripFailure(new Error('Без геолокации на смену не выйти'))).toEqual({
      message: 'Без геолокации на смену не выйти',
      reload: false,
    });
    expect(tripFailure('boom')).toEqual({ message: 'Что-то пошло не так', reload: false });
  });
});
