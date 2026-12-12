import { ApiError } from '@bazar/api-client';
import { describe, expect, it } from 'vitest';

import { apiErrorText } from './api';

const refused = (status: number, code: string, message = 'The rules were changed meanwhile') =>
  new ApiError(status, { code, message });

describe('what the desk reads when the API refuses', () => {
  it('says the refusal in Russian by its code, never the English message', () => {
    expect(apiErrorText(refused(403, 'FORBIDDEN'), 'x')).toBe('Нет прав на это действие');
    expect(apiErrorText(refused(409, 'CONFLICT'), 'x')).toBe(
      'Уже изменилось — обновите страницу и попробуйте снова',
    );
    expect(apiErrorText(refused(422, 'VALIDATION'), 'x')).toBe('Проверьте введённые данные');
    expect(apiErrorText(refused(404, 'NOT_FOUND'), 'x')).toBe('Не найдено — возможно, уже удалено');
    expect(apiErrorText(ApiError.network(new Error('offline')), 'x')).toBe('Нет связи с сервером');
  });

  it('says «уже изменилось» only for a race, and what was refused otherwise', () => {
    expect(
      apiErrorText(refused(409, 'CONFLICT', 'Order status changed concurrently, retry'), 'x'),
    ).toBe('Уже изменилось — обновите страницу и попробуйте снова');
    expect(apiErrorText(refused(409, 'CONFLICT', 'The courier is not on shift'), 'x')).toBe(
      'Курьер не на смене',
    );
    expect(apiErrorText(refused(409, 'CONFLICT', 'Already paid'), 'x')).toBe('Уже оплачено');
    expect(
      apiErrorText(
        refused(409, 'CONFLICT', 'A price below 50% of the list price is too deep a cut'),
        'x',
      ),
    ).toBe('Слишком большая скидка: не ниже 50% цены на витрине');
    expect(apiErrorText(refused(409, 'CONFLICT', 'Something the desk never met'), 'x')).toBe(
      'Сейчас это сделать нельзя',
    );
  });

  it('names the fields a validation refusal names', () => {
    const invalid = (details?: Record<string, string[]>) =>
      new ApiError(422, {
        code: 'VALIDATION',
        message: 'Validation failed',
        ...(details ? { details } : {}),
      });
    expect(apiErrorText(invalid({ reason: ['Too short'] }), 'x')).toBe('Проверьте поле: причина');
    expect(
      apiErrorText(
        invalid({ 'schedule.0.opensAt': ['x'], 'schedule.1.closesAt': ['x'], slug: ['x'] }),
        'x',
      ),
    ).toBe('Проверьте поля: часы работы, slug');
    expect(apiErrorText(invalid({ _: ['Bad request'] }), 'x')).toBe('Проверьте введённые данные');
    expect(apiErrorText(invalid(), 'x')).toBe('Проверьте введённые данные');
  });

  it('falls back to the status for a code the panel does not know', () => {
    expect(apiErrorText(refused(409, 'SOMETHING_NEW'), 'x')).toBe('Сейчас это сделать нельзя');
    expect(apiErrorText(refused(418, 'SOMETHING_NEW'), 'Не сохранилось')).toBe('Не сохранилось');
  });

  it('says the caller’s fallback for server faults and errors that are not the API’s', () => {
    expect(apiErrorText(refused(500, 'INTERNAL'), 'Не сохранилось')).toBe('Не сохранилось');
    expect(apiErrorText(refused(503, 'UNAVAILABLE'), 'Не сохранилось')).toBe('Не сохранилось');
    expect(apiErrorText(ApiError.malformed(502), 'Не сохранилось')).toBe('Не сохранилось');
    expect(apiErrorText(new Error('boom'), 'Не сохранилось')).toBe('Не сохранилось');
  });
});
