import { parsePriceInput, type InputResult } from '@bazar/storefront';

/** Zero typed as people type it: «0», «0,00», «000». */
const ZERO = /^\s*0+([.,]0*)?\s*$/;

/**
 * An optional sum in soum as typed («50 000», «12500,5») → tiyin; empty is `null`, which each form
 * reads its own way (the tariff's, no limit). Zero is a price no counter would take, so it is
 * refused unless `allowZero` — where zero is a rule of its own (no minimum order) the API keeps.
 * `invalid` is the form's own sentence for anything that is not a sum, naming what empty means.
 */
export function parseOptionalSum(
  text: string,
  { allowZero = false, invalid }: { allowZero?: boolean; invalid: string },
): InputResult<number | null> {
  if (text.trim() === '') return { ok: true, value: null };
  if (allowZero && ZERO.test(text)) return { ok: true, value: 0 };
  const parsed = parsePriceInput(text);
  if (parsed.ok) return parsed;
  if (parsed.error.startsWith('Слишком')) return { ok: false, error: 'Слишком большая сумма' };
  return { ok: false, error: invalid };
}
