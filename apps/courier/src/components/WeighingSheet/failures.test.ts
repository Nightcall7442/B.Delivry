import { describe, expect, it } from '@jest/globals';
import { ApiError } from '@bazar/api-client';

import { askFailure, goneText, loadFailure, saveFailure, uploadFailure } from './failures';

const refusal = (status: number, code: string, message = 'x') =>
  new ApiError(status, { code, message });

describe('weighing failures', () => {
  it('says no network for a request that got no answer', () => {
    expect(saveFailure(refusal(0, 'NETWORK'))).toEqual({
      message: 'Нет связи — попробуйте ещё раз',
      then: 'stay',
    });
    expect(askFailure(refusal(0, 'NETWORK')).then).toBe('stay');
    expect(loadFailure(refusal(0, 'NETWORK')).message).toBe('Нет связи — попробуйте ещё раз');
    expect(uploadFailure(refusal(0, 'NETWORK'))).toMatch(/^Нет связи/);
  });

  it('leaves when the order is no longer this courier’s', () => {
    expect(saveFailure(refusal(403, 'FORBIDDEN')).then).toBe('gone');
    expect(loadFailure(refusal(404, 'NOT_FOUND', 'Order abc not found')).then).toBe('gone');
    expect(saveFailure(refusal(409, 'WEIGHING_CLOSED'))).toEqual({
      message: goneText(null),
      then: 'gone',
    });
  });

  it('reads the order again when it changed under the sheet', () => {
    for (const code of ['BILL_LIMIT', 'BILL_ONLY_DOWN', 'ORDER_CHANGED', 'LINE_REMOVED']) {
      expect(saveFailure(refusal(code === 'BILL_LIMIT' ? 422 : 409, code)).then).toBe('reread');
    }
    expect(saveFailure(refusal(409, 'CONFLICT', 'Something new')).then).toBe('reread');
    expect(askFailure(refusal(409, 'POLICY_NOT_CALL')).then).toBe('reread');
  });

  it('keeps the sheet open for the courier’s own mistakes', () => {
    expect(saveFailure(refusal(409, 'QUANTITY_OUT_OF_RANGE')).message).toBe(
      'Вес слишком отличается от заказанного — проверьте весы',
    );
    expect(saveFailure(refusal(409, 'PHOTO_NOT_UPLOADED')).then).toBe('stay');
    expect(saveFailure(refusal(409, 'NOTHING_LEFT')).then).toBe('stay');
  });

  it('says why the order is gone when it was cancelled', () => {
    expect(goneText('CANCELLED')).toMatch(/^Заказ отменён/);
    expect(goneText('PICKED_UP')).toBe('Заказ больше не собирается — обновляем смену');
  });
});
