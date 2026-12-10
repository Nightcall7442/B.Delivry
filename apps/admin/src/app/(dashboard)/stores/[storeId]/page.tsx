'use client';

import {
  CASHBACK,
  DEFAULT_TIMEZONE,
  PERMISSION,
  PROMOTION,
  SALE,
  STORE_TAG,
  STORE_TYPE,
  type StoreTag,
} from '@bazar/constants';
import {
  STORE_TYPE_LABEL,
  UNIT_LABEL,
  arrivedToday,
  discountPercent,
  isFractionalUnit,
  isSetPriced,
  isShopfront,
  PAYMENT_STATUS_TEXT,
  parseCounterPrice,
  parsePriceInput,
  parseSaleInput,
  parseTierRows,
  priceInputText,
  sameTiers,
  stockText,
  tagLabel,
  tierRowsOf,
  toStallProducts,
  tr,
  type InputResult,
  type PriceTier,
  type TierRow,
  validateProductEdit,
} from '@bazar/storefront';
import type {
  HaggleDto,
  ProductDto,
  SalesReportDto,
  StoreDto,
  StoreScheduleDto,
} from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { useParams } from 'next/navigation';
import { Fragment, useEffect, useRef, useState } from 'react';

import { useAuth } from '@/features/auth';
import { Demand } from '@/features/demand';
import { FileButton } from '@/features/file-button';
import { deskDate, deskTime, when } from '@/features/labels';
import { api, apiErrorText } from '@/lib/api';

type Tab = 'products' | 'import' | 'arrivals' | 'haggle' | 'revenue' | 'demand';

export default function StorePage() {
  const { storeId } = useParams<{ storeId: string }>();
  const [tab, setTab] = useState<Tab>('products');
  const [store, setStore] = useState<StoreDto | null>(null);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [note, setNote] = useState<string | null>(null);

  // Each save reloads the stall; only the latest reload may land, or a slow one started before a
  // save would bring back the shelf as it was.
  const latest = useRef(0);
  const load = () => {
    const ticket = ++latest.current;
    api()
      .stores.get(storeId)
      .then((value) => {
        if (ticket === latest.current) setStore(value);
      })
      .catch(() => undefined);
    allProducts(storeId)
      .then((items) => {
        if (ticket === latest.current) setProducts(items);
      })
      .catch(() => {
        if (ticket === latest.current) setNote('Товары не загрузились — обновите страницу');
      });
  };
  useEffect(load, [storeId]);

  const say = (text: string) => {
    setNote(text);
    setTimeout(() => setNote(null), 2500);
  };

  return (
    <div>
      <h1 className="font-display text-headline font-extrabold">
        {store ? tr(store.name, 'ru') : '…'}
      </h1>
      <p className="mt-1 text-sm text-ink-muted">{store?.address}</p>

      {store ? <CounterPhoto store={store} onChange={load} say={say} /> : null}
      {store && !isShopfront(store) ? <Owner store={store} onChange={load} say={say} /> : null}
      {store ? <Promotion store={store} onChange={load} say={say} /> : null}
      {store ? <Tags store={store} onChange={load} say={say} /> : null}
      {store ? <Shop store={store} onChange={load} say={say} /> : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {(
          [
            ['products', 'Товары'],
            ['import', 'Импорт CSV'],
            ['arrivals', 'Сегодня привезли'],
            ['haggle', 'Торг'],
            ['revenue', 'Выручка'],
            ['demand', 'Спрос'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={tab === key ? 'btn-primary' : 'btn-secondary'}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {/* On the ground, not on paper: ochre as text, the one accent that reads there. */}
      {note ? <p className="mt-2 text-sm text-[var(--ochre-light)]">{note}</p> : null}

      {tab === 'products' ? <Products products={products} onChange={load} say={say} /> : null}
      {tab === 'import' ? <ImportCsv storeId={storeId} onChange={load} say={say} /> : null}
      {tab === 'arrivals' ? (
        <Arrivals storeId={storeId} products={products} onChange={load} say={say} />
      ) : null}
      {tab === 'haggle' ? <Haggle storeId={storeId} say={say} /> : null}
      {tab === 'revenue' ? <Revenue storeId={storeId} /> : null}
      {/* Demand is bazaar-wide on purpose: a gap nobody fills is the vendor's opportunity. */}
      {tab === 'demand' ? <Demand /> : null}
    </div>
  );
}

/**
 * The whole shelf, switched-off goods included: the catalogue lists only goods on sale unless told
 * otherwise, and the desk has to see a good a courier hid to switch it back on. A stall may hold more
 * than one page (100) of goods, so page through all of them.
 */
async function allProducts(storeId: string): Promise<ProductDto[]> {
  const products: ProductDto[] = [];
  for (let page = 1; ; page += 1) {
    const { items, pagination } = await api().catalog.products({
      storeId,
      availableOnly: false,
      page,
      pageSize: 100,
    });
    products.push(...items);
    if (!pagination.hasNext || items.length === 0) return products;
  }
}

/** Monday first, as the bazaar's week reads; the numbers are the API's (0 = Sunday). */
const WEEK: readonly { weekday: number; label: string }[] = [
  { weekday: 1, label: 'Пн' },
  { weekday: 2, label: 'Вт' },
  { weekday: 3, label: 'Ср' },
  { weekday: 4, label: 'Чт' },
  { weekday: 5, label: 'Пт' },
  { weekday: 6, label: 'Сб' },
  { weekday: 0, label: 'Вс' },
];

interface DayForm {
  weekday: number;
  opens: string;
  closes: string;
  closed: boolean;
}

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const minutesOf = (value: string) => {
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** The week as stored: a weekday with no row is closed, as the API reads it. */
const weekForm = (schedule: readonly StoreScheduleDto[]): DayForm[] =>
  WEEK.map(({ weekday }) => {
    const row = schedule.find((entry) => entry.weekday === weekday);
    return row
      ? { weekday, opens: clock(row.opensAt), closes: clock(row.closesAt), closed: row.closed }
      : { weekday, opens: '08:00', closes: '20:00', closed: true };
  });

/** A sum in soum as typed («50 000», «12500,5») → tiyin; empty — the tariff's own. */
function parseSum(text: string): InputResult<number | null> {
  if (text.trim() === '') return { ok: true, value: null };
  const parsed = parsePriceInput(text);
  if (parsed.ok) return parsed;
  if (parsed.error.startsWith('Слишком')) return { ok: false, error: 'Слишком большая сумма' };
  return { ok: false, error: 'Сумма больше нуля, например 50 000 — или пусто: по тарифу' };
}

const CHAIN_SLUG = /^[a-z0-9-]{2,40}$/;

/** Shops: the chain, its own order limits and hours; stalls leave this alone. */
function Shop({
  store,
  onChange,
  say,
}: {
  store: StoreDto;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const { user } = useAuth();
  // The API lets the desk keep the hours; the money rules are pricing's and the chain is the
  // admins' (vendor standing). Fields the user may not change are shown, not offered.
  const canPricing = user?.permissions.includes(PERMISSION.PRICING_WRITE) ?? false;
  const canChain = user?.permissions.includes(PERMISSION.VENDOR_WRITE) ?? false;
  const [chain, setChain] = useState(store.chainSlug ?? '');
  const [minOrder, setMinOrder] = useState(
    store.minOrder === null ? '' : priceInputText(store.minOrder),
  );
  const [freeFrom, setFreeFrom] = useState(
    store.freeDeliveryThreshold === null ? '' : priceInputText(store.freeDeliveryThreshold),
  );
  // Each day as it is stored: a closed Sunday stays closed unless someone opens it here.
  const [week, setWeek] = useState<DayForm[]>(() => weekForm(store.schedule));
  const [errors, setErrors] = useState<Partial<Record<'chain' | 'minOrder' | 'freeFrom', string>>>(
    {},
  );
  const [busy, setBusy] = useState(false);
  // The type is the admins' and the API does not change it from this form: shown, not edited.
  const shopType = store.type !== STORE_TYPE.BAZAAR_STALL && store.type !== STORE_TYPE.ENTREPRENEUR;
  const setDay = (weekday: number, patch: Partial<DayForm>) =>
    setWeek((before) =>
      before.map((day) => (day.weekday === weekday ? { ...day, ...patch } : day)),
    );

  // The board over the door: the chain's logo where a stall would have a face.
  const uploadLogo = async (file: File) => {
    setBusy(true);
    try {
      const uploaded = await api().uploads.image('store-images', file, file.type || 'image/jpeg');
      await api().stores.update(store.id, { logoUrl: uploaded.url });
      say('Логотип обновлён — он на вывеске у покупателя');
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Логотип не загрузился'));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    const min = parseSum(minOrder);
    const free = parseSum(freeFrom);
    const slug = chain.trim() || null;
    const found: typeof errors = {
      ...(min.ok ? {} : { minOrder: min.error }),
      ...(free.ok ? {} : { freeFrom: free.error }),
      ...(slug !== null && !CHAIN_SLUG.test(slug)
        ? { chain: 'Латиница, цифры и дефис, от 2 до 40 знаков' }
        : {}),
    };
    const badDay = week.find((day) => !day.closed && minutesOf(day.opens) >= minutesOf(day.closes));
    if (Object.keys(found).length > 0 || badDay || !min.ok || !free.ok) {
      setErrors(found);
      say(
        badDay
          ? `${WEEK.find((day) => day.weekday === badDay.weekday)?.label ?? 'День'}: открытие должно быть раньше закрытия`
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
      ...(scheduleChanged
        ? {
            schedule: week.map((day) => ({
              weekday: day.weekday,
              opensAt: minutesOf(day.opens),
              closesAt: minutesOf(day.closes),
              closed: day.closed,
            })),
          }
        : {}),
    };
    if (Object.keys(update).length === 0) {
      say('Без изменений');
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      await api().stores.update(store.id, update);
      say('Сохранено — покупатели видят часы и условия на витрине');
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Не сохранилось'));
    } finally {
      setBusy(false);
    }
  };

  const tariff = (minor: number | null) => (minor === null ? 'по тарифу' : formatMoney(minor));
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
          <label className="block">
            <span className="eyebrow">Сеть</span>
            <input
              className={`field mt-1 ${errors.chain ? 'border-danger' : ''}`}
              value={chain}
              aria-invalid={errors.chain ? true : undefined}
              onChange={(e) => {
                setChain(e.target.value.toLowerCase());
                setErrors(({ chain: _gone, ...rest }) => rest);
              }}
              placeholder="korzinka"
              maxLength={40}
            />
            {errors.chain ? (
              <span className="mt-1 block text-xs text-danger">{errors.chain}</span>
            ) : null}
          </label>
        ) : null}
        {canPricing ? (
          <>
            <label className="block">
              <span className="eyebrow">Минимальный заказ, сум</span>
              <input
                className={`field mt-1 tabular-nums ${errors.minOrder ? 'border-danger' : ''}`}
                value={minOrder}
                aria-invalid={errors.minOrder ? true : undefined}
                onChange={(e) => {
                  setMinOrder(e.target.value);
                  setErrors(({ minOrder: _gone, ...rest }) => rest);
                }}
                placeholder="по тарифу"
                inputMode="decimal"
              />
              {errors.minOrder ? (
                <span className="mt-1 block text-xs text-danger">{errors.minOrder}</span>
              ) : null}
            </label>
            <label className="block">
              <span className="eyebrow">Бесплатная доставка от, сум</span>
              <input
                className={`field mt-1 tabular-nums ${errors.freeFrom ? 'border-danger' : ''}`}
                value={freeFrom}
                aria-invalid={errors.freeFrom ? true : undefined}
                onChange={(e) => {
                  setFreeFrom(e.target.value);
                  setErrors(({ freeFrom: _gone, ...rest }) => rest);
                }}
                placeholder="по тарифу"
                inputMode="decimal"
              />
              {errors.freeFrom ? (
                <span className="mt-1 block text-xs text-danger">{errors.freeFrom}</span>
              ) : null}
            </label>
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
      <fieldset className="mt-3">
        <legend className="eyebrow">Часы работы</legend>
        <div className="mt-1 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {week.map((day) => {
            const label = WEEK.find((entry) => entry.weekday === day.weekday)?.label ?? '';
            return (
              <div key={day.weekday} className="flex items-center gap-2 text-sm">
                <span className="w-6 font-semibold">{label}</span>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={!day.closed}
                    aria-label={`${label}: работает`}
                    onChange={(e) => setDay(day.weekday, { closed: !e.target.checked })}
                  />
                  {day.closed ? <span className="text-ink-muted">выходной</span> : null}
                </label>
                {day.closed ? null : (
                  <>
                    <input
                      className="field w-auto tabular-nums"
                      type="time"
                      lang="ru"
                      aria-label={`${label}: открывается`}
                      value={day.opens}
                      onChange={(e) => setDay(day.weekday, { opens: e.target.value })}
                    />
                    <span className="text-ink-muted">—</span>
                    <input
                      className="field w-auto tabular-nums"
                      type="time"
                      lang="ru"
                      aria-label={`${label}: закрывается`}
                      value={day.closes}
                      onChange={(e) => setDay(day.weekday, { closes: e.target.value })}
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>
      </fieldset>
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

/** The whole shelf from one spreadsheet; re-uploads update prices and stock by name. */
function ImportCsv({
  storeId,
  onChange,
  say,
}: {
  storeId: string;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<{
    created: number;
    updated: number;
    skipped: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (file: File) => {
    try {
      setCsv(await file.text());
    } catch {
      say('Файл не прочитался — сохраните его как CSV и попробуйте снова');
    }
  };
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api().stores.importProducts(storeId, csv);
      setResult(r);
      say(`Добавлено ${r.created}, обновлено ${r.updated}, пропущено ${r.skipped.length}`);
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Не получилось загрузить товары'));
    } finally {
      setBusy(false);
    }
  };
  return (
    // On paper, not on the ground: a field on the dark hall reads as a muddy box.
    <div className="card mt-3 p-4">
      <p className="text-sm text-ink-muted">
        Колонки:{' '}
        <code>name_ru;name_uz;price;unit;category;image_url;stock;weight_grams;old_price</code> —
        разделитель любой (табуляция, «;» или «,»), первая строка — заголовок. Цена в сумах, вес в
        граммах, категория — слаг (dairy, grocery…). Строки без фото и с алкоголем/табаком
        пропускаются. Повторная загрузка обновляет цены и остатки по названию.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <FileButton
          className="btn-secondary"
          accept=".csv,text/csv,text/plain"
          onFile={(file) => void pick(file)}
        >
          Выбрать файл
        </FileButton>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || csv.trim() === ''}
          onClick={() => void submit()}
        >
          Загрузить
        </button>
      </div>
      <textarea
        className="field mt-3 min-h-[200px] w-full font-mono text-xs"
        value={csv}
        onChange={(e) => setCsv(e.target.value)}
        placeholder={
          'name_ru;price;unit;category;image_url\nМолоко 3.2%, 1 л;12500;PCS;dairy;https://…'
        }
      />
      {result ? (
        <div className="card mt-3 p-4 text-sm">
          <div>
            Добавлено <b>{result.created}</b>, обновлено <b>{result.updated}</b>, пропущено{' '}
            <b>{result.skipped.length}</b>
          </div>
          {result.skipped.length > 0 ? (
            <div className="mt-2 text-xs text-ink-muted">
              Пропущено (строка: причина): {result.skipped.join(', ')}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Paid placement: a week on top of the home list, paid like Plus — Payme/Click or the wallet. */
function Promotion({
  store,
  onChange,
  say,
}: {
  store: StoreDto;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const live = store.promotedUntil !== null && Date.parse(store.promotedUntil) > Date.now();
  const buy = async (method: 'BALANCE' | 'ONLINE', provider?: 'payme' | 'click') => {
    // The wallet is the vendor's money, charged by the desk on their behalf: name the sum and whose
    // money it is before it moves. A provider checkout asks the payer itself.
    if (
      method === 'BALANCE' &&
      !window.confirm(
        `Списать ${formatMoney(PROMOTION.PRICE_MINOR)} с баланса продавца этой точки за ${PROMOTION.DAYS} дней рекламы? ` +
          'Платит кошелёк продавца, не платформа.',
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const payment = await api().payments.promote(store.id, {
        method,
        ...(provider ? { provider } : {}),
        returnUrl: window.location.href,
      });
      if (payment.confirmationUrl) window.location.href = payment.confirmationUrl;
      else if (payment.status === 'CAPTURED') {
        say('Оплачено — точка поднята');
        onChange();
      } else say(`Платёж: ${PAYMENT_STATUS_TEXT[payment.status].toLowerCase()}`);
    } catch (cause) {
      say(apiErrorText(cause, 'Оплата не прошла — попробуйте позже'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card mt-3 flex flex-wrap items-center gap-3 p-4">
      {/* The title takes the whole row on a phone; the buttons wrap under it. */}
      <div className="min-w-[16rem] flex-1">
        <div className="font-display text-lead font-bold">Реклама: первое место на главной</div>
        <div className="text-xs tabular-nums text-ink-muted">
          {live
            ? `Поднята до ${deskDate(store.promotedUntil!)} · пометка «Реклама» у покупателя`
            : `${PROMOTION.DAYS} дней первым в списке точек за ${formatMoney(PROMOTION.PRICE_MINOR)}`}
        </div>
      </div>
      <button
        type="button"
        className="btn-secondary"
        disabled={busy}
        onClick={() => void buy('BALANCE')}
      >
        С баланса
      </button>
      <button
        type="button"
        className="btn-primary"
        disabled={busy}
        onClick={() => void buy('ONLINE', 'payme')}
      >
        Payme
      </button>
      <button
        type="button"
        className="btn-primary"
        disabled={busy}
        onClick={() => void buy('ONLINE', 'click')}
      >
        Click
      </button>
    </div>
  );
}

/** Badges the customer sees on the stall: eco, halal, homemade, gift. */
function Tags({
  store,
  onChange,
  say,
}: {
  store: StoreDto;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const labels = tagLabel('ru');
  const toggle = async (tag: StoreTag) => {
    const next = store.tags.includes(tag)
      ? store.tags.filter((t) => t !== tag)
      : [...store.tags, tag];
    try {
      await api().stores.update(store.id, { tags: next });
      onChange();
    } catch {
      say('Не сохранилось');
    }
  };
  return (
    <div className="card mt-3 flex flex-wrap items-center gap-2 p-4">
      <span className="mr-2 text-sm font-medium">Бейджи точки</span>
      {Object.values(STORE_TAG).map((tag) => (
        <button
          key={tag}
          type="button"
          className={`badge ${store.tags.includes(tag) ? 'badge-ok' : ''}`}
          onClick={() => void toggle(tag)}
        >
          {labels[tag]}
        </button>
      ))}
    </div>
  );
}

/** "За прилавком": the person the customer sees on the stall page — name, first year here, a line, a photo. */
function Owner({
  store,
  onChange,
  say,
}: {
  store: StoreDto;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [name, setName] = useState(store.ownerName ?? '');
  const [since, setSince] = useState(store.ownerSince ? String(store.ownerSince) : '');
  const [mottoRu, setMottoRu] = useState(store.ownerMotto?.ru ?? '');
  const [mottoUz, setMottoUz] = useState(store.ownerMotto?.uz ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    // The API takes a phrase in any of the languages, each one non-empty: a line left blank is
    // left out, not sent as an empty string it would refuse. The storefront shows the other one.
    const motto = Object.fromEntries(
      (
        [
          ['ru', mottoRu.trim()],
          ['uz', mottoUz.trim()],
        ] as const
      ).filter(([, text]) => text !== ''),
    );
    setBusy(true);
    try {
      await api().stores.update(store.id, {
        ownerName: name.trim() || null,
        ownerSince: since.trim() ? Number(since) : null,
        ownerMotto: Object.keys(motto).length > 0 ? motto : null,
      });
      say('Сохранено — покупатели видят это на странице точки');
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Не сохранилось'));
    } finally {
      setBusy(false);
    }
  };
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const uploaded = await api().uploads.image('store-images', file, file.type || 'image/jpeg');
      await api().stores.update(store.id, { ownerPhotoUrl: uploaded.url });
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Фото не загрузилось'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card mt-3 p-4">
      <div className="flex items-center gap-4">
        {store.ownerPhotoUrl ? (
          // The one camera's grade sits on the frame: an <img> has no ::after of its own.
          <span className="photo-grade relative block h-16 w-16 shrink-0 overflow-hidden rounded-full">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={store.ownerPhotoUrl} alt="" className="h-full w-full object-cover" />
          </span>
        ) : (
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-brand-50 text-lead font-bold text-brand-700">
            {(name || '?').slice(0, 1)}
          </div>
        )}
        <div className="flex-1">
          <div className="font-display text-lead font-bold">За прилавком</div>
          <div className="text-xs text-ink-muted">
            Имя, с какого года на базаре и одна фраза в ваших словах — так покупатель узнаёт, у кого
            берёт.
          </div>
        </div>
        <FileButton
          className="btn-secondary"
          accept="image/*"
          disabled={busy}
          onFile={(file) => void upload(file)}
        >
          Фото
        </FileButton>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_120px]">
        <input
          className="field"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Имя, как вас зовут покупатели: Фарход-ака"
          maxLength={80}
        />
        <input
          className="field tabular-nums"
          value={since}
          onChange={(e) => setSince(e.target.value.replace(/\D/g, '').slice(0, 4))}
          placeholder="С года"
          inputMode="numeric"
        />
        <input
          className="field sm:col-span-2"
          value={mottoRu}
          onChange={(e) => setMottoRu(e.target.value)}
          placeholder="Фраза по-русски: «Зелень режу на рассвете — к обеду её уже нет»"
          maxLength={140}
        />
        <input
          className="field sm:col-span-2"
          value={mottoUz}
          onChange={(e) => setMottoUz(e.target.value)}
          placeholder="Oʻzbekcha: «Koʻkatni tongda oʻraman — tushga qolmaydi»"
          maxLength={140}
        />
      </div>
      <div className="mt-3">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>
          Сохранить
        </button>
      </div>
    </div>
  );
}

/** "Прилавок сейчас": one photo a morning, dated by the server. */
function CounterPhoto({
  store,
  onChange,
  say,
}: {
  store: StoreDto;
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const uploaded = await api().uploads.image('store-images', file, file.type || 'image/jpeg');
      await api().stores.update(store.id, { counterPhotoUrl: uploaded.url });
      say('Фото прилавка обновлено — покупатели видят его на странице точки');
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, 'Фото не загрузилось'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card mt-4 flex items-center gap-4 p-4">
      {store.counterPhotoUrl ? (
        <span className="photo-grade relative block h-20 w-28 shrink-0 overflow-hidden rounded-lg">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={store.counterPhotoUrl} alt="" className="h-full w-full object-cover" />
        </span>
      ) : (
        <div className="flex h-20 w-28 shrink-0 items-center justify-center rounded-lg border border-dashed border-line-strong text-xs text-ink-muted">
          нет фото
        </div>
      )}
      <div className="flex-1">
        <div className="font-display text-lead font-bold">Прилавок сейчас</div>
        <div className="text-xs text-ink-muted">
          {store.counterPhotoAt
            ? `Снято ${when(store.counterPhotoAt)}`
            : 'Сфотографируйте витрину утром — это живая витрина для покупателя.'}
        </div>
      </div>
      <FileButton
        className="btn-secondary"
        accept="image/*"
        disabled={busy}
        onFile={(file) => void upload(file)}
      >
        {busy ? 'Загружаем…' : 'Загрузить фото'}
      </FileButton>
    </div>
  );
}

function Products({
  products,
  onChange,
  say,
}: {
  products: ProductDto[];
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, { price: string; stock: string }>>({});
  const [errors, setErrors] = useState<Record<string, { price?: string; stock?: string }>>({});
  /** The good whose sale and quantity prices are open under its row. */
  const [dealsOf, setDealsOf] = useState<string | null>(null);
  const draft = (product: ProductDto) =>
    drafts[product.id] ?? {
      price: priceInputText(product.price.amount, product.price.currency),
      stock: product.stock === null ? '' : stockText(product.stock),
    };
  const edit = (product: ProductDto, key: 'price' | 'stock', text: string) => {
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
  const photo = async (product: ProductDto, file: File) => {
    try {
      const uploaded = await api().uploads.image('product-images', file, file.type || 'image/jpeg');
      await api().catalog.updateProduct(product.id, {
        images: [{ url: uploaded.url }, ...product.images.slice(0, 4).map((i) => ({ url: i.url }))],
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
                        <span className="sr-only">Сменить фото: {tr(product.name, 'ru')}</span>
                        {/* A product is framed 4:5, like everywhere else. */}
                        {product.images[0] ? (
                          <span className="photo-grade relative block h-10 w-8 overflow-hidden rounded-lg">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={product.images[0].url}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          </span>
                        ) : (
                          <span className="flex h-10 w-8 items-center justify-center rounded-lg bg-sand-100 text-xs text-ink-muted">
                            фото
                          </span>
                        )}
                      </FileButton>
                      <div>
                        <div className="font-medium">{tr(product.name, 'ru')}</div>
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
                    <input
                      className={`field w-28 tabular-nums ${rowErrors?.price ? 'border-danger' : ''}`}
                      inputMode="decimal"
                      aria-label={`Цена: ${tr(product.name, 'ru')}`}
                      aria-invalid={rowErrors?.price ? true : undefined}
                      value={draft(product).price}
                      onChange={(e) => edit(product, 'price', e.target.value)}
                    />
                    {rowErrors?.price ? (
                      <span className="mt-1 block max-w-[10rem] text-xs text-danger">
                        {rowErrors.price}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 align-top">
                    <input
                      className={`field w-24 tabular-nums ${rowErrors?.stock ? 'border-danger' : ''}`}
                      placeholder="∞"
                      inputMode={isFractionalUnit(product.unit) ? 'decimal' : 'numeric'}
                      aria-label={`Остаток: ${tr(product.name, 'ru')}`}
                      aria-invalid={rowErrors?.stock ? true : undefined}
                      value={draft(product).stock}
                      onChange={(e) => edit(product, 'stock', e.target.value)}
                    />
                    {rowErrors?.stock ? (
                      <span className="mt-1 block max-w-[10rem] text-xs text-danger">
                        {rowErrors.stock}
                      </span>
                    ) : null}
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
                      <Deals product={product} onChange={onChange} say={say} />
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

/**
 * «Честная скидка» and quantity prices of one good — what the stall's own app used to offer. The
 * desk types the new price only; the customer sees the lowest price of the last week struck
 * through. Quantity prices: «от 10 кг по 16 000» for weighed goods, «3 шт за 10 000» for counted
 * ones, up to three steps.
 */
function Deals({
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
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<ProductDto>, done: string, fallback: string) => {
    setBusy(true);
    try {
      const saved = await action();
      setRows(tierRowsFor(saved));
      setErrors({});
      say(`${tr(product.name, 'ru')}: ${done}`);
      onChange();
    } catch (cause) {
      say(apiErrorText(cause, fallback));
    } finally {
      setBusy(false);
    }
  };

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
                onChange={(e) => {
                  setRows(rows.map((r, j) => (j === i ? { ...r, quantity: e.target.value } : r)));
                  setErrors({ ...errors, tiers: undefined });
                }}
              />
              <input
                className="field w-32 tabular-nums"
                inputMode="decimal"
                aria-label={`Ступень ${i + 1}: цена`}
                value={row.price}
                disabled={busy}
                onChange={(e) => {
                  setRows(rows.map((r, j) => (j === i ? { ...r, price: e.target.value } : r)));
                  setErrors({ ...errors, tiers: undefined });
                }}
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

/** The ladder's rows as the desk edits them: the steps it has, then blank rows up to three. */
function tierRowsFor(product: ProductDto): TierRow[] {
  const view = toStallProducts([product])[0];
  return view ? tierRowsOf(view) : [];
}

function Arrivals({
  storeId,
  products,
  onChange,
  say,
}: {
  storeId: string;
  products: ProductDto[];
  onChange: () => void;
  say: (text: string) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [photoUrl, setPhotoUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (announce: boolean) => {
    setBusy(true);
    try {
      const r = await api().stores.markArrivals(storeId, {
        productIds: [...picked],
        announce,
        ...(photoUrl ? { photoUrl } : {}),
      });
      say(announce ? `Отмечено ${r.marked}, уведомлений: ${r.notified}` : `Отмечено ${r.marked}`);
      setPicked(new Set());
      onChange();
    } catch {
      say('Не получилось — проверьте права на точку');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="mt-3 text-sm text-ink-muted">
        Отметьте, что пришло утром. Значок «сегодня» держится сутки; рассылка уходит тем, кто
        заказывал здесь за последние 60 дней.
      </p>
      <div className="card mt-3 divide-y divide-line">
        {products.map((product) => (
          <label key={product.id} className="flex items-center gap-3 px-4 py-2 text-sm">
            <input
              type="checkbox"
              checked={picked.has(product.id)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(product.id);
                else next.delete(product.id);
                setPicked(next);
              }}
            />
            <span className="flex-1">{tr(product.name, 'ru')}</span>
            {arrivedToday(product) ? <span className="badge">сегодня</span> : null}
          </label>
        ))}
      </div>
      <div className="card mt-4 flex flex-wrap items-center gap-2 p-4">
        <input
          value={photoUrl}
          onChange={(e) => setPhotoUrl(e.target.value)}
          placeholder="Ссылка на фото прилавка (для push)"
          className="field min-w-[280px] flex-1"
        />
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || picked.size === 0}
          onClick={() => void submit(false)}
        >
          Отметить
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || picked.size === 0}
          onClick={() => void submit(true)}
        >
          Отметить и разослать
        </button>
      </div>
    </div>
  );
}

/** «2026-12-10»: the day an instant falls on in Tashkent, whatever the browser's zone. */
const tashkentDay = (at: Date): string =>
  at.toLocaleDateString('en-CA', { timeZone: DEFAULT_TIMEZONE });

function Revenue({ storeId }: { storeId: string }) {
  const [report, setReport] = useState<SalesReportDto | null>(null);
  // The month's act for the accountant: delivered orders as CSV, downloaded straight from here.
  const [error, setError] = useState<string | null>(null);
  const download = async () => {
    setError(null);
    // The month as the bazaar counts it: on the 1st before 05:00 Tashkent a UTC (or a travelling
    // laptop's) clock would still be in last month.
    const from = `${tashkentDay(new Date()).slice(0, 7)}-01`;
    let report: { filename: string; csv: string };
    try {
      report = await api().stores.report(storeId, { from });
    } catch (cause) {
      setError(apiErrorText(cause, 'Отчёт не скачался — попробуйте ещё раз'));
      return;
    }
    const { filename, csv } = report;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    a.click();
    URL.revokeObjectURL(url);
  };
  useEffect(() => {
    api()
      .analytics.sales({ storeId, granularity: 'day' })
      .then(setReport)
      .catch(() => setReport(null));
  }, [storeId]);
  if (!report) return <p className="mt-3 text-sm text-ink-muted">Считаем…</p>;
  const max = Math.max(1, ...report.series.map((point) => point.value));
  // Days are Tashkent's on both sides: the bucket's instant and the bar it lands in. A UTC key
  // would put an evening's sales after 19:00 into the next day's bar.
  const byDay = new Map<string, number>();
  for (const point of report.series) {
    const key = tashkentDay(new Date(point.at));
    byDay.set(key, (byDay.get(key) ?? 0) + point.value);
  }
  const days = Array.from({ length: 30 }, (_, i) => {
    // Tashkent keeps no summer time: a day there is always 24 hours.
    const at = new Date(Date.now() - (29 - i) * 86_400_000);
    const key = tashkentDay(at);
    return {
      key,
      value: byDay.get(key) ?? 0,
      label: at.toLocaleDateString('ru-RU', {
        timeZone: DEFAULT_TIMEZONE,
        day: 'numeric',
        month: 'short',
      }),
    };
  });
  const delivered = report.byStatus.DELIVERED ?? 0;
  return (
    <div className="mt-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ['Заказов за 30 дней', String(report.orders)],
          ['Доставлено', String(delivered)],
          ['Выручка', formatMoney(report.revenue.amount)],
          ['Скидки', formatMoney(report.discounts.amount)],
        ].map(([label, value]) => (
          <div key={label} className="card p-4">
            <div className="eyebrow">{label}</div>
            <div className="mt-1 text-title font-extrabold tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      <div className="card mt-3 p-4">
        <div className="flex items-baseline justify-between gap-3">
          <div className="eyebrow">По дням, 30 дней</div>
          <div className="text-xs tabular-nums text-ink-muted">
            лучший день — {formatMoney(max === 1 ? 0 : max)}
          </div>
        </div>
        {/* Every day of the month, the quiet ones too: two sales are two thin bars, not two walls. */}
        <div className="mt-3 flex h-32 items-end gap-[3px] border-b border-line">
          {days.map((day) => (
            <div
              key={day.key}
              className={`flex-1 rounded-t ${day.value > 0 ? 'bg-saffron-500' : 'bg-line'}`}
              style={{ height: day.value > 0 ? `${Math.max(4, (day.value / max) * 100)}%` : '2px' }}
              title={`${day.label}: ${formatMoney(day.value)}`}
            />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs tabular-nums text-ink-muted">
          <span>{days[0]?.label}</span>
          <span>{days[days.length - 1]?.label}</span>
        </div>
      </div>
      <p className="mt-2 text-xs text-ink-muted">
        Кешбэк покупателям ({CASHBACK.PERCENT} %) и доставку платит платформа — выручка точки
        считается по товарам.
      </p>
      <button type="button" className="btn-secondary mt-3" onClick={() => void download()}>
        Отчёт за месяц (CSV)
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** "Просят скидку": yes, no, or your own number — the customer hears at once. */
function Haggle({ storeId, say }: { storeId: string; say: (text: string) => void }) {
  const [rows, setRows] = useState<HaggleDto[]>([]);
  const [counter, setCounter] = useState<Record<string, string>>({});
  const load = () =>
    api()
      .haggle.forStore(storeId)
      .then(setRows)
      .catch(() => setRows([]));
  useEffect(() => {
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  const answer = async (row: HaggleDto, accept: boolean) => {
    const own = counter[row.id]?.trim() ?? '';
    let price: number | undefined;
    if (accept && own !== '') {
      const parsed = parseCounterPrice(own, row);
      if (!parsed.ok) return say(parsed.error);
      price = parsed.value;
    }
    try {
      await api().haggle.answer(row.id, { accept, ...(price === undefined ? {} : { price }) });
      say(accept ? 'Цена отправлена покупателю' : 'Отказ отправлен');
      load();
    } catch (cause) {
      say(apiErrorText(cause, 'Не получилось ответить'));
    }
  };

  const pending = rows.filter((row) => row.status === 'PENDING');
  const done = rows.filter((row) => row.status !== 'PENDING');
  const soum = (minor: number) => formatMoney(minor);

  return (
    <div className="mt-3">
      <p className="text-sm text-ink-muted">
        Покупатель называет свою цену за единицу. «Согласен» — по его цене, впишите свою — будет
        встречная. Цена действует для него сутки.
      </p>
      <div className="card mt-3 divide-y divide-line">
        {pending.length === 0 ? (
          <p className="px-4 py-3 text-sm text-ink-muted">Новых просьб нет.</p>
        ) : null}
        {pending.map((row) => (
          <div key={row.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
            <div className="min-w-[200px] flex-1">
              <div className="font-medium">{tr(row.productName, 'ru')}</div>
              <div className="text-xs tabular-nums text-ink-muted">
                просят {soum(row.askedPrice.amount)} вместо {soum(row.listPrice.amount)}
                {row.message ? ` · «${row.message}»` : ''}
              </div>
            </div>
            <input
              className="field w-28 tabular-nums"
              placeholder="своя цена"
              value={counter[row.id] ?? ''}
              onChange={(e) => setCounter({ ...counter, [row.id]: e.target.value })}
            />
            <button type="button" className="btn-primary" onClick={() => void answer(row, true)}>
              Согласен
            </button>
            <button type="button" className="btn-secondary" onClick={() => void answer(row, false)}>
              Нет
            </button>
          </div>
        ))}
      </div>
      {done.length > 0 ? (
        <div className="card mt-3 divide-y divide-line">
          {done.slice(0, 20).map((row) => (
            <div key={row.id} className="flex items-center gap-3 px-4 py-2 text-sm">
              <span className="flex-1">{tr(row.productName, 'ru')}</span>
              <span className="text-xs tabular-nums text-ink-muted">
                {row.status === 'ACCEPTED' && row.offeredPrice
                  ? `договорились: ${soum(row.offeredPrice.amount)}`
                  : row.status === 'DECLINED'
                    ? 'отказано'
                    : 'истекло'}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
