import { ApiError } from '@bazar/api-client';
import { describe, expect, it } from 'vitest';

import { apiErrorText } from './api';

const refused = (status: number, code: string) =>
  new ApiError(status, { code, message: 'The rules were changed meanwhile' });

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

  it('falls back to the status for a code the panel does not know', () => {
    expect(apiErrorText(refused(409, 'SOMETHING_NEW'), 'x')).toBe(
      'Уже изменилось — обновите страницу и попробуйте снова',
    );
    expect(apiErrorText(refused(418, 'SOMETHING_NEW'), 'Не сохранилось')).toBe('Не сохранилось');
  });

  it('says the caller’s fallback for server faults and errors that are not the API’s', () => {
    expect(apiErrorText(refused(500, 'INTERNAL'), 'Не сохранилось')).toBe('Не сохранилось');
    expect(apiErrorText(refused(503, 'UNAVAILABLE'), 'Не сохранилось')).toBe('Не сохранилось');
    expect(apiErrorText(ApiError.malformed(502), 'Не сохранилось')).toBe('Не сохранилось');
    expect(apiErrorText(new Error('boom'), 'Не сохранилось')).toBe('Не сохранилось');
  });
});
