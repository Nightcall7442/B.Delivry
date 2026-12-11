import { describe, expect, it } from 'vitest';

import { parseOptionalSum } from './parse-optional-sum';

const invalid = 'Сумма числом — или пусто';

describe('an optional sum as the desk types it', () => {
  it('reads empty as null and a typed sum as tiyin', () => {
    expect(parseOptionalSum('  ', { invalid })).toEqual({ ok: true, value: null });
    expect(parseOptionalSum('50 000', { invalid })).toEqual({ ok: true, value: 5_000_000 });
    expect(parseOptionalSum('12500,5', { invalid })).toEqual({ ok: true, value: 1_250_050 });
  });

  it('takes zero only where zero is a rule of its own', () => {
    expect(parseOptionalSum('0', { allowZero: true, invalid })).toEqual({ ok: true, value: 0 });
    expect(parseOptionalSum('0,00', { allowZero: true, invalid })).toEqual({ ok: true, value: 0 });
    expect(parseOptionalSum('0', { invalid })).toEqual({ ok: false, error: invalid });
  });

  it('says the form’s own sentence for text, and «слишком большая» for a huge sum', () => {
    expect(parseOptionalSum('abc', { invalid })).toEqual({ ok: false, error: invalid });
    expect(parseOptionalSum('9'.repeat(20), { invalid })).toEqual({
      ok: false,
      error: 'Слишком большая сумма',
    });
  });
});
