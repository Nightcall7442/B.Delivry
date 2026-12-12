/**
 * What a stall's Goods screen rests on — the desk keeps every stall's shelf: the shelf as the API
 * hands it over, the order the goods are shown in, the search over them, the two numbers edited
 * there — price and stock — and the desk's counter price on a customer's «попросить скидку».
 *
 * Money crosses the wire as integer tiyin; the desk reads and types soum: «12 500» on the screen
 * is 1 250 000 in the request.
 */
import {
  CURRENCY_MINOR_UNITS,
  DEFAULT_CURRENCY,
  HAGGLE,
  PRODUCT_UNIT,
  type Currency,
  type ProductUnit,
} from '@bazar/constants';
import type { HaggleDto, MoneyDto, Translated, UpdateProductDto } from '@bazar/types';

import { tr } from './i18n.js';
import {
  MAX_PRICE_TIERS,
  MAX_SET_PIECES,
  piecePriceOfSet,
  setPriceOf,
  tierProblem,
  type PriceTier,
} from './tiers.js';

/** A `ProductDto` cut down to what the shelf shows and the desk edits. */
export interface StallProduct {
  id: string;
  storeId: string;
  name: Translated;
  unit: ProductUnit;
  price: MoneyDto;
  /** On sale: the price struck through for the customer (the lowest of last week); null = no sale. */
  oldPrice: MoneyDto | null;
  /** Quantity prices, per unit in minor units, by quantity ascending (tiers.ts). */
  tiers: PriceTier[];
  /** The smallest order, in the good's unit: a quantity price starts above it. */
  minQuantity: number;
  /** The «В наличии» switch: off = the customer does not see the good at all. */
  available: boolean;
  /** null = the stall does not count this good (the normal case at a bazaar). */
  stock: number | null;
  imageUrl: string | null;
  arrivedAt: string | null;
}

export type InputResult<T> = { ok: true; value: T } | { ok: false; error: string };

// ---- the shelf ----------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A number, or the decimal string the database driver writes for one («12.500»). */
function numeric(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

const UNITS: readonly string[] = Object.values(PRODUCT_UNIT);
const CURRENCIES: readonly string[] = Object.keys(CURRENCY_MINOR_UNITS);

function toStallProduct(row: unknown): StallProduct | null {
  if (!isRecord(row) || typeof row.id !== 'string' || typeof row.storeId !== 'string') return null;
  const priceField = row.price;
  const amount = isRecord(priceField) ? numeric(priceField.amount) : numeric(priceField);
  if (amount === null) return null;
  const currencyField = isRecord(priceField) ? priceField.currency : row.currency;
  const currency: Currency =
    typeof currencyField === 'string' && CURRENCIES.includes(currencyField)
      ? (currencyField as Currency)
      : DEFAULT_CURRENCY;
  const name = isRecord(row.name)
    ? Object.fromEntries(Object.entries(row.name).filter(([, text]) => typeof text === 'string'))
    : {};
  const photo = Array.isArray(row.images) ? row.images.find(isRecord) : undefined;
  const oldField = row.oldPrice;
  const oldAmount = isRecord(oldField) ? numeric(oldField.amount) : numeric(oldField);
  // A row's tier has a bare price and a decimal string; a DTO's a MoneyDto and a number.
  const tiers = (Array.isArray(row.priceTiers) ? row.priceTiers : [])
    .filter(isRecord)
    .flatMap((tier) => {
      const minQuantity = numeric(tier.minQuantity);
      const price = isRecord(tier.price) ? numeric(tier.price.amount) : numeric(tier.price);
      return minQuantity === null || price === null ? [] : [{ minQuantity, price }];
    })
    .sort((a, b) => a.minQuantity - b.minQuantity);
  return {
    id: row.id,
    storeId: row.storeId,
    name: name as Translated,
    unit:
      typeof row.unit === 'string' && UNITS.includes(row.unit)
        ? (row.unit as ProductUnit)
        : PRODUCT_UNIT.PCS,
    price: { amount, currency },
    oldPrice: oldAmount !== null && oldAmount > amount ? { amount: oldAmount, currency } : null,
    tiers,
    minQuantity: numeric(row.minQuantity) ?? 1,
    available: row.available !== false,
    stock: numeric(row.stock),
    imageUrl: typeof photo?.url === 'string' ? photo.url : null,
    arrivedAt: typeof row.arrivedAt === 'string' ? row.arrivedAt : null,
  };
}

/**
 * The goods list (`GET /products`) answers database rows, not `ProductDto`s: the price is a
 * bare integer beside its `currency`, the stock a decimal string. Both shapes are read, so the day
 * that route starts answering DTOs nothing here changes. Rows that are not goods are dropped, and a
 * good that two pages both carried (one was created between the requests) counts once.
 */
export function toStallProducts(rows: readonly unknown[]): StallProduct[] {
  const seen = new Set<string>();
  const products: StallProduct[] = [];
  for (const row of rows) {
    const product = toStallProduct(row);
    if (product === null || seen.has(product.id)) continue;
    seen.add(product.id);
    products.push(product);
  }
  return products;
}

/** Counted and nothing left: the switch may still be on, but nobody can buy it. */
export const isSoldOut = (product: Pick<StallProduct, 'stock'>): boolean =>
  product.stock !== null && product.stock <= 0;

/** «12», «1,5», «0,25»: at most three decimals, the comma Russian readers expect. */
export const stockText = (stock: number): string =>
  String(Number(stock.toFixed(3))).replace('.', ',');

/** On sale with stock first, then on sale with nothing left, then off the shelf; A–Я inside each. */
const rank = (product: StallProduct): number =>
  !product.available ? 2 : isSoldOut(product) ? 1 : 0;

export function sortStallProducts(products: readonly StallProduct[]): StallProduct[] {
  return [...products].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      tr(a.name, 'ru').localeCompare(tr(b.name, 'ru'), 'ru', { sensitivity: 'base' }),
  );
}

/** Case, «ё» and the Uzbek apostrophes (oʻ, gʻ) must not stand between the desk and a good. */
const fold = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[ʻʼ'’`ʹ]/g, '');

/** Every word typed must be somewhere in the good's name, in any language it has one. */
export function searchStallProducts(
  products: readonly StallProduct[],
  query: string,
): StallProduct[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...products];
  return products.filter((product) => {
    const names = Object.values(product.name).filter((text): text is string => Boolean(text));
    const haystack = fold(names.join(' '));
    return words.every((word) => haystack.includes(word));
  });
}

// ---- price and stock ----------------------------------------------------------------------------

/** The price column is a 32-bit integer of tiyin. */
export const MAX_PRICE_MINOR = 2_147_483_647;
/** Decimal(10,3) in the database. */
const MAX_STOCK = 9_999_999;

const squeeze = (text: string): string => text.replace(/[\s  ]/g, '').replace(',', '.');

/** «12 500», «12500,5» → minor units. */
export function parsePriceInput(
  text: string,
  currency: Currency = DEFAULT_CURRENCY,
): InputResult<number> {
  const cleaned = squeeze(text);
  if (cleaned === '') return { ok: false, error: 'Впишите цену' };
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return { ok: false, error: 'Цена — число, например 12500' };
  }
  const digits = CURRENCY_MINOR_UNITS[currency];
  const [whole = '0', fraction = ''] = cleaned.split('.');
  // Digit by digit, not `Number(text) * 100`: 1.005 is 1.00499… as a float and would round down.
  let minor =
    Number(whole) * 10 ** digits + Number(fraction.slice(0, digits).padEnd(digits, '0') || 0);
  if (fraction.length > digits && fraction.charAt(digits) >= '5') minor += 1;
  if (minor <= 0) return { ok: false, error: 'Цена должна быть больше нуля' };
  if (minor > MAX_PRICE_MINOR) return { ok: false, error: 'Слишком большая цена' };
  return { ok: true, value: minor };
}

/** Minor units → the text the price field opens with: «12500», «12500.5». */
export function priceInputText(minor: number, currency: Currency = DEFAULT_CURRENCY): string {
  const digits = CURRENCY_MINOR_UNITS[currency];
  const major = minor / 10 ** digits;
  return Number.isInteger(major) ? String(major) : major.toFixed(digits).replace(/0+$/, '');
}

/**
 * «Скидка» on the edit sheet: empty = no sale; otherwise a price below the one on the counter. The
 * API holds the last word — the struck-through price is the lowest of the last week, and a cut
 * that is not below it is refused there.
 */
export function parseSaleInput(text: string, price: MoneyDto): InputResult<number | null> {
  if (squeeze(text) === '') return { ok: true, value: null };
  const parsed = parsePriceInput(text, price.currency as Currency);
  if (!parsed.ok) return parsed;
  if (parsed.value >= price.amount) {
    return { ok: false, error: 'Цена со скидкой — ниже обычной' };
  }
  return parsed;
}

/** The API refuses a price under HAGGLE.MIN_SHARE of the list price; the desk reads why. */
export const COUNTER_TOO_LOW = `Слишком большая скидка: не ниже ${HAGGLE.MIN_SHARE * 100}% цены на витрине`;

/**
 * The desk's own number for a customer's «попросить скидку», in soum as typed → minor units.
 * Between what the customer offers and the price on the counter: lower is a bigger discount than
 * anyone asked for (a typo with a missing zero), and the list price itself is no discount — the
 * desk declines instead. The API's floor holds too: the list price may have gone up since the ask.
 */
export function parseCounterPrice(
  text: string,
  ask: Pick<HaggleDto, 'askedPrice' | 'listPrice'>,
): InputResult<number> {
  const price = parsePriceInput(text, ask.listPrice.currency);
  if (!price.ok) return price;
  if (price.value < ask.askedPrice.amount) {
    return { ok: false, error: 'Ниже, чем просит покупатель: для такой цены нажмите «Согласен»' };
  }
  if (price.value >= ask.listPrice.amount) {
    return { ok: false, error: 'Цена должна быть ниже, чем на витрине, — или откажите' };
  }
  if (price.value < ask.listPrice.amount * HAGGLE.MIN_SHARE) {
    return { ok: false, error: COUNTER_TOO_LOW };
  }
  return price;
}

const FRACTIONAL: readonly ProductUnit[] = [
  PRODUCT_UNIT.KG,
  PRODUCT_UNIT.G,
  PRODUCT_UNIT.L,
  PRODUCT_UNIT.ML,
];

/** Goods that are weighed or poured can be half-stocked; pieces, packs and boxes cannot. */
export const isFractionalUnit = (unit: ProductUnit): boolean => FRACTIONAL.includes(unit);

/** Empty = the stall does not count this good: the value is null. */
export function parseStockInput(text: string, unit: ProductUnit): InputResult<number | null> {
  const cleaned = squeeze(text);
  if (cleaned === '') return { ok: true, value: null };
  const fractional = isFractionalUnit(unit);
  if (!(fractional ? /^\d+(\.\d{1,3})?$/ : /^\d+$/).test(cleaned)) {
    return {
      ok: false,
      error: fractional ? 'Остаток — число, до трёх знаков после запятой' : 'Остаток — целое число',
    };
  }
  const stock = Number(cleaned);
  if (stock > MAX_STOCK) return { ok: false, error: 'Слишком большой остаток' };
  return { ok: true, value: stock };
}

export interface ProductEditInput {
  /** Soum, as typed. */
  price: string;
  stock: string;
}

export type ProductEditResult =
  | {
      ok: true;
      /** False when the desk opened the sheet and saved it as it was: nothing to send. */
      changed: boolean;
      update: Required<Pick<UpdateProductDto, 'price'>> & Pick<UpdateProductDto, 'stock'>;
    }
  | { ok: false; errors: { price?: string; stock?: string } };

/**
 * The edit sheet's two fields against the good: the admin cabinet's payload — the price in minor
 * units, the stock only when typed. An empty stock field cannot switch counting off (the API has no
 * way to say «null»: it would read it as 0 and sell the good out), so on a counted good it is a
 * mistake to be pointed out rather than a silent «leave as is».
 */
export function validateProductEdit(
  input: ProductEditInput,
  product: Pick<StallProduct, 'price' | 'stock' | 'unit'>,
): ProductEditResult {
  const price = parsePriceInput(input.price, product.price.currency);
  const stock = parseStockInput(input.stock, product.unit);
  const errors: { price?: string; stock?: string } = {};
  if (!price.ok) errors.price = price.error;
  if (!stock.ok) errors.stock = stock.error;
  else if (stock.value === null && product.stock !== null) {
    errors.stock = 'Остаток уже считается — впишите число (0, если товара нет)';
  }
  if (!price.ok || !stock.ok || errors.stock !== undefined) return { ok: false, errors };
  return {
    ok: true,
    changed:
      price.value !== product.price.amount ||
      (stock.value !== null && stock.value !== product.stock),
    update: {
      price: { amount: price.value, currency: product.price.currency },
      ...(stock.value === null ? {} : { stock: stock.value }),
    },
  };
}

// ---- quantity prices ----------------------------------------------------------------------------

/** One step of the ladder as the desk types it: how much, and for what. */
export interface TierRow {
  quantity: string;
  /** Weighed goods: the price of a kilo (a litre…). Counted goods: the price of the whole set. */
  price: string;
}

/** Counted goods are sold «N шт за X» — the set's price is typed; weighed ones by the kilo. */
export const isSetPriced = (unit: ProductUnit): boolean => !isFractionalUnit(unit);

/** The sheet opens on the steps the good has, as the desk typed them, then blank rows to three. */
export function tierRowsOf(product: Pick<StallProduct, 'tiers' | 'unit' | 'price'>): TierRow[] {
  const currency = product.price.currency as Currency;
  const rows = product.tiers.map((tier) => ({
    quantity: stockText(tier.minQuantity),
    price: priceInputText(isSetPriced(product.unit) ? setPriceOf(tier) : tier.price, currency),
  }));
  while (rows.length < MAX_PRICE_TIERS) rows.push({ quantity: '', price: '' });
  return rows;
}

const TIER_ERROR = {
  tooMany: `Не больше ${MAX_PRICE_TIERS} ступеней`,
  quantity: 'Количество — больше минимального заказа',
  price: 'Цена за единицу — ниже обычной',
  order: 'Чем больше берут, тем дешевле: каждая ступень дешевле предыдущей',
} as const;

/**
 * The rows → the ladder the API takes, per unit: blank rows are skipped, a half-filled one is a
 * mistake, a set price becomes the price of a piece (rounded down — the set never costs more than
 * the label). Checked against the price the sheet is about to save, by the API's own rule.
 */
export function parseTierRows(
  rows: readonly TierRow[],
  product: Pick<StallProduct, 'unit' | 'minQuantity'> & { price: MoneyDto },
): InputResult<PriceTier[]> {
  const currency = product.price.currency as Currency;
  const tiers: PriceTier[] = [];
  for (const row of rows) {
    const quantityText = squeeze(row.quantity);
    const priceText = squeeze(row.price);
    if (quantityText === '' && priceText === '') continue;
    if (quantityText === '' || priceText === '') {
      return { ok: false, error: 'Заполните и количество, и цену — или очистите строку' };
    }
    const quantity = parseStockInput(row.quantity, product.unit);
    if (!quantity.ok) return { ok: false, error: quantity.error.replace('Остаток', 'Количество') };
    if (quantity.value === null || quantity.value <= 0) {
      return { ok: false, error: TIER_ERROR.quantity };
    }
    if (isSetPriced(product.unit) && quantity.value > MAX_SET_PIECES) {
      return { ok: false, error: `В наборе — не больше ${MAX_SET_PIECES} шт` };
    }
    const price = parsePriceInput(row.price, currency);
    if (!price.ok) return price;
    tiers.push({
      minQuantity: quantity.value,
      price: isSetPriced(product.unit) ? piecePriceOfSet(price.value, quantity.value) : price.value,
    });
  }
  tiers.sort((a, b) => a.minQuantity - b.minQuantity);
  const problem = tierProblem(tiers, {
    price: product.price.amount,
    minQuantity: product.minQuantity,
    whole: !isFractionalUnit(product.unit),
  });
  return problem === null ? { ok: true, value: tiers } : { ok: false, error: TIER_ERROR[problem] };
}

/** Whether the sheet changed the ladder: nothing to send when it did not. */
export const sameTiers = (a: readonly PriceTier[], b: readonly PriceTier[]): boolean =>
  a.length === b.length &&
  a.every((tier, i) => tier.minQuantity === b[i]?.minQuantity && tier.price === b[i]?.price);
