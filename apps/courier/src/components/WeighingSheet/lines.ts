/**
 * One line of the weighing sheet: the order's item and what the courier says was bought of it.
 * Weighed lines carry what the scale showed, counted ones how many the stall had, and any line may
 * be «Нет у продавца». Pure, so the sums the sheet shows are the sums it sends.
 */
import { WEIGHTED_UNITS } from '@bazar/constants';
import type { OrderItemDto } from '@bazar/types';

export interface Line {
  item: OrderItemDto;
  weighed: boolean;
  /** Weighed lines: the scale, as typed. */
  weight: string;
  /** Counted lines: how many the stall had, 0…ordered. */
  count: number;
  /** «Нет у продавца»: the line leaves the bill. */
  missing: boolean;
  photoUrl: string | null;
  uploading: boolean;
}

/** What the server has stored for the line, or the order as placed before any weighing. */
const reportedOf = (item: OrderItemDto): number => item.actualQuantity ?? item.quantity;

export const lineOf = (item: OrderItemDto): Line => {
  const bought = reportedOf(item);
  return {
    item,
    weighed: WEIGHTED_UNITS.includes(item.unit),
    weight: String(bought),
    count: bought,
    missing: item.actualQuantity === 0,
    photoUrl: item.weighingPhotoUrl,
    uploading: false,
  };
};

/**
 * A fresh read of the order under the sheet: what the courier has typed, counted and shot stays;
 * the line's stored state (what was reported before, the photo on file) is the server's, so the
 * next save compares against what the server has now.
 */
export const relined = (current: readonly Line[], items: readonly OrderItemDto[]): Line[] =>
  items.map((item) => {
    const before = current.find((line) => line.item.id === item.id);
    return before === undefined ? lineOf(item) : { ...before, item };
  });

/**
 * What a scale shows: digits and one decimal point, at most grams' worth of decimals (the API keeps
 * three). A comma from a Russian keyboard is the same point.
 */
export const cleanWeight = (raw: string): string => {
  const typed = raw.replace(/,/g, '.').replace(/[^\d.]/g, '');
  const dot = typed.indexOf('.');
  if (dot === -1) return typed;
  return `${typed.slice(0, dot)}.${typed
    .slice(dot + 1)
    .replace(/\./g, '')
    .slice(0, 3)}`;
};

const weightOf = (line: Line) => Number(line.weight.replace(',', '.'));

/** What the line comes to: nothing when missing, else the scale or the count. */
export const boughtOf = (line: Line): number =>
  line.missing ? 0 : line.weighed ? weightOf(line) : line.count;

/** A weighed line still on the bill whose scale reading is not a weight. */
export const hasUnreadableWeight = (lines: readonly Line[]): boolean =>
  lines.some((line) => line.weighed && !line.missing && !(weightOf(line) > 0));

/** Nothing of the order was found: not a weighing, a failed purchase. */
export const nothingBought = (lines: readonly Line[]): boolean =>
  lines.length > 0 && lines.every((line) => boughtOf(line) === 0);

/** The goods as bought, priced as the order prices them. */
export const goodsTotal = (lines: readonly Line[]): number =>
  lines.reduce(
    (sum, line) => sum + Math.round(line.item.unitPrice.amount * (boughtOf(line) || 0)),
    0,
  );

/** What the customer will be told about: lines not bought at all, and counted lines bought short. */
export const shortfall = (lines: readonly Line[]): { absent: number; less: number } => ({
  absent: lines.filter((line) => boughtOf(line) === 0).length,
  less: lines.filter(
    (line) => !line.weighed && boughtOf(line) > 0 && boughtOf(line) < line.item.quantity,
  ).length,
});

/**
 * The lines the save reports: weighed ones always (the scale is the point), counted ones only when
 * bought short. A photo only when it is a new one: the server announces a new shot to «Покажите
 * товар», and the one already on file is not a new look.
 */
export const weighingReport = (
  lines: readonly Line[],
): { orderItemId: string; actualQuantity: number; photoUrl?: string }[] =>
  lines
    .filter((line) => line.weighed || boughtOf(line) !== reportedOf(line.item))
    .map((line) => ({
      orderItemId: line.item.id,
      actualQuantity: boughtOf(line),
      ...(line.photoUrl && !line.missing && line.photoUrl !== line.item.weighingPhotoUrl
        ? { photoUrl: line.photoUrl }
        : {}),
    }));
