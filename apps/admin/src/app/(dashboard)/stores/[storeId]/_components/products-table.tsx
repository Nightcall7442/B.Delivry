'use client';

import {
  UNIT_LABEL,
  arrivedToday,
  discountPercent,
  isFractionalUnit,
  isSetPriced,
  priceInputText,
  stockText,
  tr,
  validateProductEdit,
} from '@bazar/storefront';
import type { ProductDto } from '@bazar/types';
import { Fragment, useState } from 'react';

import { FileButton } from '@/features/file-button';
import { deskTime } from '@/features/labels';
import { api, apiErrorText } from '@/lib/api';
import { uploadImage } from '@/lib/upload-image';

import { ProductDeals } from './product-deals';

/** A row's price and stock as typed, before they are checked. */
interface Draft {
  price: string;
  stock: string;
}

/** The shelf as a table: price and stock typed in place, on sale or not, a photo per good. */
export function ProductsTable({
  products,
  onChange,
  say,
}: {
  products: ProductDto[];
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [errors, setErrors] = useState<Record<string, { price?: string; stock?: string }>>({});
  /** The good whose sale and quantity prices are open under its row. */
  const [dealsOf, setDealsOf] = useState<string | null>(null);
  const draft = (product: ProductDto): Draft =>
    drafts[product.id] ?? {
      price: priceInputText(product.price.amount, product.price.currency),
      stock: product.stock === null ? '' : stockText(product.stock),
    };
  const edit = (product: ProductDto, key: keyof Draft, text: string) => {
    setDrafts({ ...drafts, [product.id]: { ...draft(product), [key]: text } });
    setErrors(({ [product.id]: _gone, ...rest }) => rest);
  };

  const save = async (product: ProductDto) => {
    // «15 000», «12,5» are prices; «abc» in the stock is a mistake, never «unlimited» or «sold out».
    const result = validateProductEdit(draft(product), product);
    if (!result.ok) {
      setErrors({ ...errors, [product.id]: result.errors });
      return;
    }
    if (!result.changed) return say(`${tr(product.name, 'ru')}: без изменений`);
    try {
      // On sale, a lower price is a deeper cut (struck at the week's lowest); any other change of
      // the price is an edit, and an edit ends the sale — the API's rule.
      const deeper = product.oldPrice !== null && result.update.price.amount < product.price.amount;
      if (deeper) {
        const { stock } = result.update;
        if (stock !== undefined && stock !== product.stock) {
          await api().catalog.updateProduct(product.id, { stock });
        }
        await api().catalog.startSale(product.id, result.update.price);
      } else {
        await api().catalog.updateProduct(product.id, result.update);
      }
      setDrafts(({ [product.id]: _saved, ...rest }) => rest);
      say(`${tr(product.name, 'ru')}: сохранено`);
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Не сохранилось'));
    }
  };
  const toggle = async (product: ProductDto) => {
    try {
      await api().catalog.setAvailability(product.id, !product.available);
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Не удалось изменить'));
    }
  };
  // The new photo goes first; up to four of the old ones stay behind it.
  const photo = async (product: ProductDto, file: File) => {
    try {
      const url = await uploadImage('product-images', file);
      await api().catalog.updateProduct(product.id, {
        images: [{ url }, ...product.images.slice(0, 4).map((i) => ({ url: i.url }))],
      });
      say('Фото обновлено');
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Фото не загрузилось'));
    }
  };

  return (
    <div className="card mt-4 overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left">
          <tr>
            <th className="px-4 py-3">Товар</th>
            <th className="px-4 py-3">Цена, сум</th>
            <th className="px-4 py-3">Остаток</th>
            <th className="px-4 py-3">В продаже</th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {products.map((product) => {
            const name = tr(product.name, 'ru');
            const rowErrors = errors[product.id];
            const tiers = product.priceTiers?.length ?? 0;
            const open = dealsOf === product.id;
            return (
              <Fragment key={product.id}>
                <tr>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-3">
                      <FileButton
                        className="shrink-0 rounded-lg"
                        accept="image/*"
                        onFile={(file) => void photo(product, file)}
                      >
                        <span className="sr-only">Сменить фото: {name}</span>
                        <ProductThumb url={product.images[0]?.url} />
                      </FileButton>
                      <div>
                        <div className="font-medium">{name}</div>
                        <div className="text-xs text-ink-muted">
                          за {UNIT_LABEL[product.unit]}
                          {arrivedToday(product) ? ' · сегодня привезли' : ''}
                          {product.oldPrice ? ` · скидка −${discountPercent(product)}%` : ''}
                          {tiers > 0 ? ' · опт' : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2 align-top">
                    <CellInput
                      className="w-28"
                      label={`Цена: ${name}`}
                      inputMode="decimal"
                      value={draft(product).price}
                      error={rowErrors?.price}
                      onChange={(text) => edit(product, 'price', text)}
                    />
                  </td>
                  <td className="px-4 py-2 align-top">
                    <CellInput
                      className="w-24"
                      label={`Остаток: ${name}`}
                      placeholder="∞"
                      inputMode={isFractionalUnit(product.unit) ? 'decimal' : 'numeric'}
                      value={draft(product).stock}
                      error={rowErrors?.stock}
                      onChange={(text) => edit(product, 'stock', text)}
                    />
                  </td>
                  <td className="px-4 py-2">
                    <button
                      type="button"
                      className={`badge ${product.available ? 'badge-ok' : ''}`}
                      onClick={() => void toggle(product)}
                    >
                      {product.available ? 'да' : 'нет'}
                    </button>
                    {/* Off on a courier's report: it comes back by itself; a tap puts it back now. */}
                    {!product.available && product.hiddenUntil ? (
                      <span className="mt-1 block text-xs text-ink-muted">
                        курьер не нашёл; вернётся: {deskTime(product.hiddenUntil)}
                      </span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    <button
                      type="button"
                      className="btn-secondary mr-2"
                      aria-expanded={open}
                      onClick={() => setDealsOf(open ? null : product.id)}
                    >
                      {isSetPriced(product.unit) ? 'Скидка · «3 за…»' : 'Скидка · опт'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void save(product)}
                    >
                      Сохранить
                    </button>
                  </td>
                </tr>
                {open ? (
                  <tr>
                    <td colSpan={5} className="bg-sand-50 px-4 py-3">
                      <ProductDeals product={product} onChange={onChange} say={say} />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The good's first photo, framed 4:5 like everywhere else, or a place for one. */
function ProductThumb({ url }: { url: string | undefined }) {
  return url ? (
    <span className="photo-grade relative block h-10 w-8 overflow-hidden rounded-lg">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="" className="h-full w-full object-cover" />
    </span>
  ) : (
    <span className="flex h-10 w-8 items-center justify-center rounded-lg bg-sand-100 text-xs text-ink-muted">
      фото
    </span>
  );
}

/** A number typed in a table cell, its error right under it. */
function CellInput({
  className,
  label,
  placeholder,
  inputMode,
  value,
  error,
  onChange,
}: {
  className: string;
  label: string;
  placeholder?: string;
  inputMode: 'decimal' | 'numeric';
  value: string;
  error: string | undefined;
  onChange: (text: string) => void;
}) {
  return (
    <>
      <input
        className={`field ${className} tabular-nums ${error ? 'border-danger' : ''}`}
        placeholder={placeholder}
        inputMode={inputMode}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {error ? <span className="mt-1 block max-w-[10rem] text-xs text-danger">{error}</span> : null}
    </>
  );
}
