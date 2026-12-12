/**
 * What was actually bought: when the bill may still be corrected, and by how much — weighed goods
 * by what a scale shows, and any line short or not at all when the stall did not have it.
 */
import {
  PRODUCT_UNIT,
  SUBSTITUTION_ANSWER,
  WEIGHTED_UNITS,
  type ProductUnit,
} from '@bazar/constants';
import type { ActualQuantity } from '../types/index.js';

/** A scale differs from the order by a handful of grams or a slice more, not by a multiple. */
const OVERRUN_FACTOR = 2;
/** Small orders need room too: 200 g of cheese is cut as 300 g, which is more than half as much again. */
const OVERRUN_FLOOR: Partial<Record<ProductUnit, number>> = {
  [PRODUCT_UNIT.KG]: 1,
  [PRODUCT_UNIT.G]: 1000,
};

/** The most the scale may show for a line ordered as `ordered`, in the line's own unit. */
export function maxActualQuantity(unit: ProductUnit, ordered: number): number {
  return Math.max(ordered * OVERRUN_FACTOR, ordered + (OVERRUN_FLOOR[unit] ?? 0));
}

/** Goods counted in whole pieces: a stall has four flatbreads or five, never four and a half. */
const WHOLE_UNITS: readonly ProductUnit[] = [PRODUCT_UNIT.PCS, PRODUCT_UNIT.PACK, PRODUCT_UNIT.BOX];

/**
 * What the courier may report for a line ordered as `ordered`: a weighed good, anything a scale
 * could show for it; any other good, as much as was ordered or less (whole pieces for pieces).
 * Zero is always allowed — the stall did not have it — and the line leaves the bill.
 */
export function isBuyableQuantity(unit: ProductUnit, ordered: number, actual: number): boolean {
  if (!Number.isFinite(actual) || actual < 0) return false;
  if (WEIGHTED_UNITS.includes(unit)) return actual <= maxActualQuantity(unit, ordered);
  if (WHOLE_UNITS.includes(unit) && !Number.isInteger(actual)) return false;
  return actual <= ordered;
}

/** Where a line stands: the courier's last report for it, else what was ordered. */
export function boughtSoFar(item: { quantity: unknown; actualQuantity?: unknown }): number {
  return item.actualQuantity === null || item.actualQuantity === undefined
    ? Number(item.quantity)
    : Number(item.actualQuantity);
}

/**
 * The most the customer agreed to pay, once weighed goods come out heavier: the checkout total and
 * their chosen share of the weighed lines on top. Counted goods cannot come out above what was
 * ordered, so they add nothing. Rounded up: the limit never falls a tiyin short of the promise.
 */
export function billLimit(
  total: number,
  lines: readonly { unit: ProductUnit; total: number }[],
  overrunPercent: number,
): number {
  const weighed = lines
    .filter((line) => WEIGHTED_UNITS.includes(line.unit))
    .reduce((sum, line) => sum + line.total, 0);
  return total + Math.ceil((weighed * overrunPercent) / 100);
}

/** A line of the order as the weighing reads it. */
export interface WeighedLine {
  id: string;
  productId: string | null;
  name: unknown;
  unit: ProductUnit;
  quantity: unknown;
  actualQuantity: unknown;
  weighingPhotoUrl: string | null;
}

/** A line the stall did not have (all of it, or some of the pieces), as the customer is told. */
export interface MissingLine {
  orderItemId: string;
  /** The good, when it still exists: what the stall ran out of. */
  productId: string | null;
  name: Record<string, string>;
  quantity: number;
}

/**
 * What the customer has not been told yet: lines newly not there at all, or counted goods newly
 * short. A lighter weighing is the scale, not a shortage; a report that repeats an earlier one is
 * no news. Report lines that are not this order's are not lines here.
 */
export function newlyMissing(
  lines: readonly WeighedLine[],
  report: readonly ActualQuantity[],
): MissingLine[] {
  const byId = new Map(lines.map((line) => [line.id, line]));
  return report.flatMap((reported) => {
    const line = byId.get(reported.orderItemId);
    if (line === undefined) return [];
    const before = boughtSoFar(line);
    const now = reported.actualQuantity;
    const short = now === 0 || (!WEIGHTED_UNITS.includes(line.unit) && now < before);
    return short && now < before
      ? [
          {
            orderItemId: line.id,
            productId: line.productId,
            name: line.name as Record<string, string>,
            quantity: now,
          },
        ]
      : [];
  });
}

/**
 * Lines the customer agreed to have swapped for something like them («Заменить похожим»). What the
 * courier weighs on such a line is the replacement, not the good that was ordered.
 */
export function replacedLineIds(
  asks: readonly { orderItemId: string; answer: string | null }[],
): Set<string> {
  return new Set(
    asks.filter((ask) => ask.answer === SUBSTITUTION_ANSWER.REPLACE).map((ask) => ask.orderItemId),
  );
}

/**
 * Fresh photos of goods on the scale: the courier's eyes, which may answer «Покажите товар». Only
 * of a good that still exists and was bought; a photo sent again with a later report is the same
 * old shot, not a live look (the repository keeps its time the same way). A replaced line's photo
 * shows the replacement: it would answer «Покажите товар» about the ordered good with a picture of
 * something else.
 */
export function freshScalePhotos(
  lines: readonly WeighedLine[],
  report: readonly ActualQuantity[],
  replaced: ReadonlySet<string> = new Set(),
): { productId: string; url: string }[] {
  const byId = new Map(lines.map((line) => [line.id, line]));
  return report.flatMap((reported) => {
    const line = byId.get(reported.orderItemId);
    return reported.photoUrl === undefined ||
      line === undefined ||
      line.productId === null ||
      replaced.has(line.id) ||
      reported.actualQuantity === 0 ||
      reported.photoUrl === line.weighingPhotoUrl
      ? []
      : [{ productId: line.productId, url: reported.photoUrl }];
  });
}

/**
 * Goods the stall did not have although their line was bought: the line was filled with a
 * replacement. For the shelf that is the same news as a line not bought at all — the ordered good
 * is out — even though the customer is not told it is missing (they agreed to the swap).
 */
export function replacedGoods(
  lines: readonly WeighedLine[],
  report: readonly ActualQuantity[],
  replaced: ReadonlySet<string>,
): string[] {
  const byId = new Map(lines.map((line) => [line.id, line]));
  return report.flatMap((reported) => {
    const line = byId.get(reported.orderItemId);
    return line === undefined || line.productId === null || !replaced.has(line.id)
      ? []
      : [line.productId];
  });
}
