'use client';

import { PERMISSION, STORE_TYPE } from '@bazar/constants';
import { STORE_TYPE_LABEL, priceInputText, type InputResult } from '@bazar/storefront';
import { formatMoney } from '@bazar/utils/money';
import { useState } from 'react';

import { useAuth } from '@/features/auth';
import { FileButton } from '@/features/file-button';
import { api } from '@/lib/api';
import { parseOptionalSum } from '@/lib/parse-optional-sum';
import { uploadImage } from '@/lib/upload-image';

import { useStallAction } from '../_hooks/use-stall-action';
import { backwardDay, dayLabel, scheduleOf, weekForm, type DayForm } from './schedule';
import { ScheduleEditor } from './schedule-editor';
import type { StallCardProps } from './stall-card';

const CHAIN_SLUG = /^[a-z0-9-]{2,40}$/;

type ShopField = 'chain' | 'minOrder' | 'freeFrom';

/**
 * A sum the shop sets for itself; empty — the tariff's own. Zero is a rule of its own (no minimum,
 * delivery free from the first soum) and the API keeps it, though a price would refuse it.
 */
const parseShopSum = (text: string): InputResult<number | null> =>
  parseOptionalSum(text, {
    allowZero: true,
    invalid: 'Сумма числом, например 50 000 или 0, — или пусто: по тарифу',
  });

/** The field's text for a stored sum: empty is «по тарифу». */
const sumText = (minor: number | null): string => (minor === null ? '' : priceInputText(minor));

/** What the user may not change, read out: «по тарифу» or the sum. */
const tariff = (minor: number | null): string =>
  minor === null ? 'по тарифу' : formatMoney(minor);

/** Shops: the chain, its own order limits and hours; stalls leave this alone. */
export function ShopCard({ store, onChange, say }: StallCardProps) {
  const { user } = useAuth();
  // The API lets the desk keep the hours; the money rules are pricing's and the chain is the
  // admins' (it takes vendor:write). Fields the user may not change are shown, not offered.
  const canPricing = user?.permissions.includes(PERMISSION.PRICING_WRITE) ?? false;
  const canChain = user?.permissions.includes(PERMISSION.VENDOR_WRITE) ?? false;
  const [chain, setChain] = useState(store.chainSlug ?? '');
  const [minOrder, setMinOrder] = useState(sumText(store.minOrder));
  const [freeFrom, setFreeFrom] = useState(sumText(store.freeDeliveryThreshold));
  // Each day as it is stored: a closed Sunday stays closed unless someone opens it here.
  const [week, setWeek] = useState<DayForm[]>(() => weekForm(store.schedule));
  const [errors, setErrors] = useState<Partial<Record<ShopField, string>>>({});
  const { busy, run } = useStallAction(say);
  // The type is the admins' and the API does not change it from this form: shown, not edited.
  const shopType = store.type !== STORE_TYPE.BAZAAR_STALL && store.type !== STORE_TYPE.ENTREPRENEUR;

  const setDay = (weekday: number, patch: Partial<DayForm>) =>
    setWeek((before) =>
      before.map((day) => (day.weekday === weekday ? { ...day, ...patch } : day)),
    );
  /** A field typed into: its value, and its error gone until the next save. */
  const edit = (field: ShopField, set: (text: string) => void) => (text: string) => {
    set(text);
    setErrors(({ [field]: _gone, ...rest }) => rest);
  };

  // The board over the door: the chain's logo where a stall would have a face.
  const uploadLogo = (file: File) =>
    run(async () => {
      const logoUrl = await uploadImage('store-images', file);
      await api().stores.update(store.id, { logoUrl });
      say('Логотип обновлён — он на вывеске у покупателя');
      onChange();
    }, 'Логотип не загрузился');

  const save = async () => {
    // The money rules are read only from those who may change them: for anyone else the fields
    // are not on the form, and whatever the store holds must not keep the hours from saving.
    const keep = (value: number | null): InputResult<number | null> => ({ ok: true, value });
    const min = canPricing ? parseShopSum(minOrder) : keep(store.minOrder);
    const free = canPricing ? parseShopSum(freeFrom) : keep(store.freeDeliveryThreshold);
    const slug = chain.trim() || null;
    const found: typeof errors = {
      ...(min.ok ? {} : { minOrder: min.error }),
      ...(free.ok ? {} : { freeFrom: free.error }),
      ...(slug !== null && !CHAIN_SLUG.test(slug)
        ? { chain: 'Латиница, цифры и дефис, от 2 до 40 знаков' }
        : {}),
    };
    const badDay = backwardDay(week);
    if (Object.keys(found).length > 0 || badDay || !min.ok || !free.ok) {
      setErrors(found);
      say(
        badDay
          ? `${dayLabel(badDay.weekday) || 'День'}: открытие должно быть раньше закрытия`
          : 'Проверьте отмеченные поля — ничего не сохранено',
      );
      return;
    }
    // Only what changed goes out: an unchanged field is not the operator's to overwrite, and a
    // field the user may not change is never sent at all.
    const scheduleChanged = JSON.stringify(week) !== JSON.stringify(weekForm(store.schedule));
    const update = {
      ...(canChain && shopType && slug !== store.chainSlug ? { chainSlug: slug } : {}),
      ...(canPricing && min.value !== store.minOrder ? { minOrder: min.value } : {}),
      ...(canPricing && free.value !== store.freeDeliveryThreshold
        ? { freeDeliveryThreshold: free.value }
        : {}),
      ...(scheduleChanged ? { schedule: scheduleOf(week) } : {}),
    };
    if (Object.keys(update).length === 0) {
      say('Без изменений');
      return;
    }
    setErrors({});
    await run(async () => {
      await api().stores.update(store.id, update);
      say('Сохранено — покупатели видят часы и условия на витрине');
      onChange();
    }, 'Не сохранилось');
  };

  return (
    <div className="card mt-3 p-4">
      <div className="flex items-center gap-4">
        {store.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={store.logoUrl} alt="" className="h-12 w-12 rounded-lg object-contain" />
        ) : null}
        <div className="flex-1">
          <div className="font-display text-lead font-bold">
            Часы и условия · {STORE_TYPE_LABEL[store.type]}
          </div>
          <div className="max-w-2xl text-xs text-ink-muted">
            {shopType
              ? 'Филиалы одной сети — одна витрина, заказ уходит в ближайший. Логотип стоит на вывеске вместо лица продавца.'
              : 'Свои минимальный заказ и порог бесплатной доставки; пусто — как в тарифе.'}
          </div>
        </div>
        <FileButton
          className="btn-secondary"
          accept="image/*"
          disabled={busy}
          onFile={(file) => void uploadLogo(file)}
        >
          Логотип
        </FileButton>
      </div>
      {/* Every field keeps its name above it: a filled «50000» says nothing on its own. */}
      <div className="mt-3 grid items-start gap-3 sm:grid-cols-3">
        {/* A chain is the shops' business: a stall at the bazaar has none. */}
        {shopType && canChain ? (
          <LabelledField
            label="Сеть"
            value={chain}
            error={errors.chain}
            onChange={edit('chain', (text) => setChain(text.toLowerCase()))}
            placeholder="korzinka"
            maxLength={40}
          />
        ) : null}
        {canPricing ? (
          <>
            <LabelledField
              label="Минимальный заказ, сум"
              value={minOrder}
              error={errors.minOrder}
              onChange={edit('minOrder', setMinOrder)}
              placeholder="по тарифу"
              sum
            />
            <LabelledField
              label="Бесплатная доставка от, сум"
              value={freeFrom}
              error={errors.freeFrom}
              onChange={edit('freeFrom', setFreeFrom)}
              placeholder="по тарифу"
              sum
            />
          </>
        ) : null}
      </div>
      {/* What the user may not change, read out rather than offered as fields that would 403. */}
      {!canPricing || (shopType && !canChain) ? (
        <p className="mt-2 text-xs text-ink-muted">
          {shopType && !canChain ? `Сеть: ${store.chainSlug ?? 'нет'}. ` : ''}
          {!canPricing
            ? `Минимальный заказ: ${tariff(store.minOrder)}; бесплатная доставка от: ${tariff(store.freeDeliveryThreshold)}. `
            : ''}
          Это меняет администратор.
        </p>
      ) : null}
      <ScheduleEditor week={week} onDayChange={setDay} />
      <button
        type="button"
        className="btn-primary mt-3"
        disabled={busy}
        onClick={() => void save()}
      >
        Сохранить
      </button>
    </div>
  );
}

/** One field with its name above it and its error under it. A `sum` is typed in soum. */
function LabelledField({
  label,
  value,
  error,
  onChange,
  placeholder,
  maxLength,
  sum = false,
}: {
  label: string;
  value: string;
  error: string | undefined;
  onChange: (text: string) => void;
  placeholder: string;
  maxLength?: number;
  sum?: boolean;
}) {
  return (
    <label className="block">
      <span className="eyebrow">{label}</span>
      <input
        className={`field mt-1 ${sum ? 'tabular-nums' : ''} ${error ? 'border-danger' : ''}`}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        maxLength={maxLength}
        inputMode={sum ? 'decimal' : undefined}
      />
      {error ? <span className="mt-1 block text-xs text-danger">{error}</span> : null}
    </label>
  );
}
