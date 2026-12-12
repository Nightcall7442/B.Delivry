'use client';

import { SALE } from '@bazar/constants';
import {
  UNIT_LABEL,
  discountPercent,
  isFractionalUnit,
  isSetPriced,
  parseSaleInput,
  parseTierRows,
  sameTiers,
  tierRowsOf,
  toStallProducts,
  tr,
  type InputResult,
  type PriceTier,
  type TierRow,
} from '@bazar/storefront';
import type { ProductDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { Fragment, useState } from 'react';

import { api } from '@/lib/api';

import { useStallAction } from '../_hooks/use-stall-action';

/** The ladder's rows as the desk edits them: the steps it has, then blank rows up to three. */
function tierRowsFor(product: ProductDto): TierRow[] {
  const view = toStallProducts([product])[0];
  return view ? tierRowsOf(view) : [];
}

/**
 * «Честная скидка» and quantity prices of one good — what the stall's own app used to offer. The
 * desk types the new price only; the customer sees the lowest price of the last week struck
 * through. Quantity prices: «от 10 кг по 16 000» for weighed goods, «3 шт за 10 000» for counted
 * ones, up to three steps.
 */
export function ProductDeals({
  product,
  onChange,
  say,
}: {
  product: ProductDto;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const currency = product.price.currency;
  const unit = UNIT_LABEL[product.unit];
  const setPriced = isSetPriced(product.unit);
  const [sale, setSale] = useState('');
  const [rows, setRows] = useState<TierRow[]>(() => tierRowsFor(product));
  const [errors, setErrors] = useState<{ sale?: string | undefined; tiers?: string | undefined }>(
    {},
  );
  const { busy, run: runStall } = useStallAction(say);

  /** A change to the good; the saved good comes back and resets the ladder to what it now holds. */
  const run = (action: () => Promise<ProductDto>, done: string, failed: string) =>
    runStall(async () => {
      const saved = await action();
      setRows(tierRowsFor(saved));
      setErrors({});
      say(`${tr(product.name, 'ru')}: ${done}`);
      onChange();
    }, failed);

  const startSale = () => {
    const cut = parseSaleInput(sale, product.price);
    if (!cut.ok || cut.value === null) {
      setErrors({ ...errors, sale: cut.ok ? 'Впишите цену со скидкой' : cut.error });
      return;
    }
    const price = cut.value;
    void run(
      async () => {
        const saved = await api().catalog.startSale(product.id, { amount: price, currency });
        setSale('');
        return saved;
      },
      'скидка включена',
      'Скидка не включилась',
    );
  };

  const saveTiers = (clear: boolean) => {
    const ladder: InputResult<PriceTier[]> = clear
      ? { ok: true, value: [] }
      : parseTierRows(rows, {
          unit: product.unit,
          minQuantity: product.minQuantity,
          price: product.price,
        });
    if (!ladder.ok) {
      setErrors({ ...errors, tiers: ladder.error });
      return;
    }
    const current = toStallProducts([product])[0]?.tiers ?? [];
    if (sameTiers(ladder.value, current)) {
      setErrors({ ...errors, tiers: undefined });
      return say(`${tr(product.name, 'ru')}: без изменений`);
    }
    void run(
      () =>
        api().catalog.setTiers(
          product.id,
          ladder.value.map((tier) => ({
            minQuantity: tier.minQuantity,
            price: { amount: tier.price, currency },
          })),
        ),
      clear ? 'опт снят' : 'опт сохранён',
      'Опт не сохранился',
    );
  };

  const editRow = (index: number, patch: Partial<TierRow>) => {
    setRows(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    setErrors({ ...errors, tiers: undefined });
  };

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div>
        <span className="eyebrow">Скидка</span>
        {product.oldPrice ? (
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <span>
              −{discountPercent(product)}%: покупатель видит{' '}
              <s className="tabular-nums">{formatMoney(product.oldPrice.amount)}</s> зачёркнутой.
              Цена ниже в строке — скидка глубже, выше — скидка снимется.
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() =>
                void run(() => api().catalog.endSale(product.id), 'скидка снята', 'Скидка осталась')
              }
            >
              Снять скидку
            </button>
          </div>
        ) : (
          <div className="mt-1 flex flex-wrap items-start gap-2">
            <label className="block">
              <input
                className={`field w-32 tabular-nums ${errors.sale ? 'border-danger' : ''}`}
                inputMode="decimal"
                placeholder="новая цена"
                aria-label={`Цена со скидкой, сум / ${unit}`}
                aria-invalid={errors.sale ? true : undefined}
                value={sale}
                disabled={busy}
                onChange={(e) => {
                  setSale(e.target.value);
                  setErrors({ ...errors, sale: undefined });
                }}
              />
            </label>
            <button type="button" className="btn-primary" disabled={busy} onClick={startSale}>
              Включить скидку
            </button>
            <span className="w-full text-xs text-ink-muted">
              {errors.sale ? (
                <span className="text-danger">{errors.sale}</span>
              ) : (
                `Сум за ${unit}. Зачёркнутой покупатель увидит самую низкую цену за ${SALE.REFERENCE_DAYS} дней — скидка честная. У кого товар в избранном, получат уведомление.`
              )}
            </span>
          </div>
        )}
      </div>

      <div>
        <span className="eyebrow">{setPriced ? 'Оптом и «3 за …»' : 'Оптом дешевле'}</span>
        <div className="mt-1 grid grid-cols-[auto_auto] gap-2 sm:w-max">
          <span className="text-xs text-ink-muted">
            {setPriced ? `Сколько, ${unit}` : `От, ${unit}`}
          </span>
          <span className="text-xs text-ink-muted">
            {setPriced ? 'За все, сум' : `По, сум / ${unit}`}
          </span>
          {rows.map((row, i) => (
            <Fragment key={i}>
              <input
                className="field w-24 tabular-nums"
                inputMode={isFractionalUnit(product.unit) ? 'decimal' : 'numeric'}
                aria-label={`Ступень ${i + 1}: количество`}
                value={row.quantity}
                disabled={busy}
                onChange={(e) => editRow(i, { quantity: e.target.value })}
              />
              <input
                className="field w-32 tabular-nums"
                inputMode="decimal"
                aria-label={`Ступень ${i + 1}: цена`}
                value={row.price}
                disabled={busy}
                onChange={(e) => editRow(i, { price: e.target.value })}
              />
            </Fragment>
          ))}
        </div>
        <p className={`mt-1 text-xs ${errors.tiers ? 'text-danger' : 'text-ink-muted'}`}>
          {errors.tiers ??
            (setPriced
              ? 'Возьмут столько — заплатят за все столько. Пустые строки — без акции.'
              : `Кто берёт больше, платит меньше за каждый ${unit} — на весь заказ. Пустые строки — без опта.`)}
        </p>
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => saveTiers(false)}
          >
            Сохранить опт
          </button>
          {(product.priceTiers?.length ?? 0) > 0 ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => saveTiers(true)}
            >
              Снять опт
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
