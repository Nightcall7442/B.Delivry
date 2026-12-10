'use client';

import { parseCounterPrice, tr } from '@bazar/storefront';
import { WS_EVENT, type HaggleDto, type ProductLookDto, type StoreDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { FileButton } from '@/features/file-button';
import { deskTime } from '@/features/labels';
import { api, apiErrorText } from '@/lib/api';

/**
 * What customers asked the stalls for and are waiting on: a lower price («попросить скидку») and a
 * live photo of a good («Покажите товар»). The desk answers for the stall — it calls the seller or
 * the courier at the counter, then answers here; the customer hears at once.
 */
export default function RequestsPage() {
  const [haggles, setHaggles] = useState<HaggleDto[]>([]);
  const [looks, setLooks] = useState<ProductLookDto[]>([]);
  const [stores, setStores] = useState<Record<string, StoreDto>>({});
  const [note, setNote] = useState<string | null>(null);
  /** The last read failed: the lists below may be stale or empty for that reason, not «нет просьб». */
  const [failed, setFailed] = useState(false);
  /** Nothing has been read yet: an empty list is not an answer until the first read lands. */
  const [loaded, setLoaded] = useState(false);
  // The socket, the poll and an answer each start a read; only the latest one may write the lists,
  // so a slow earlier read cannot bring back a request that was just answered.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const [openHaggles, openLooks] = await Promise.all([api().haggle.open(), api().looks.open()]);
      if (ticket !== latest.current) return;
      setHaggles(openHaggles);
      setLooks(openLooks);
      setFailed(false);
    } catch {
      if (ticket === latest.current) setFailed(true);
    } finally {
      if (ticket === latest.current) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
    api()
      .stores.all()
      .then((all) => setStores(Object.fromEntries(all.map((store) => [store.id, store]))))
      .catch(() => undefined);
  }, [load]);

  // A new ask lands on the city's board at once; a slow poll keeps the page honest across restarts.
  useEffect(() => {
    let cancelled = false;
    const realtime = api().realtime;
    const off = realtime.on(WS_EVENT.OPERATOR_REQUEST, () => void load());
    // Asks sent while the socket was down are not replayed.
    const offReconnect = realtime.onReconnect(() => void load());
    void realtime.connect();
    api()
      .geo.cities()
      .then((cities) => {
        if (cancelled) return;
        for (const city of cities) realtime.join(`operator:${city.id}`);
      })
      .catch(() => undefined);
    const timer = setInterval(() => void load(), 20_000);
    return () => {
      cancelled = true;
      off();
      offReconnect();
      clearInterval(timer);
    };
  }, [load]);

  const say = (text: string) => {
    setNote(text);
    setTimeout(() => setNote(null), 2500);
  };
  /** What an empty list says: nothing asked, still reading, or the read failed. */
  const empty = !loaded ? (
    <p className="px-4 py-3 text-sm text-ink-muted">Загружаем…</p>
  ) : failed ? (
    <p role="alert" className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm text-danger">
      Не удалось загрузить запросы — проверьте связь.
      <button type="button" className="btn-secondary" onClick={() => void load()}>
        Повторить
      </button>
    </p>
  ) : (
    <p className="px-4 py-3 text-sm text-ink-muted">Новых просьб нет.</p>
  );
  const storeName = (storeId: string) => {
    const store = stores[storeId];
    return store ? tr(store.name, 'ru') : 'Прилавок';
  };

  return (
    <div>
      <h1 className="font-display text-headline font-extrabold">Запросы</h1>
      <p className="mt-2 text-lead">
        Покупатели ждут ответа прилавка. Свяжитесь с продавцом и ответьте за него — покупатель
        узнает сразу.
      </p>
      {/* On the ground, not on paper: ochre as text, the one accent that reads there. */}
      {note ? <p className="mt-2 text-sm text-[var(--ochre-light)]">{note}</p> : null}
      {/* A failed refresh over lists already shown: they may be out of date. */}
      {failed && haggles.length + looks.length > 0 ? (
        <p role="alert" className="mt-2 flex flex-wrap items-center gap-3 text-sm text-danger">
          Список не обновился — проверьте связь.
          <button type="button" className="btn-secondary" onClick={() => void load()}>
            Повторить
          </button>
        </p>
      ) : null}

      <h2 className="font-display mt-6 text-title font-bold text-[var(--cream)]">
        Просят скидку · {haggles.length}
      </h2>
      <div className="card mt-3 divide-y divide-line">
        {haggles.length === 0 ? empty : null}
        {haggles.map((row) => (
          <HaggleRow
            key={row.id}
            row={row}
            storeName={storeName(row.storeId)}
            onDone={(text) => {
              say(text);
              void load();
            }}
          />
        ))}
      </div>

      <h2 className="font-display mt-8 text-title font-bold text-[var(--cream)]">
        Покажите товар · {looks.length}
      </h2>
      <div className="card mt-3 divide-y divide-line">
        {looks.length === 0 ? empty : null}
        {looks.map((row) => (
          <LookRow
            key={row.id}
            row={row}
            storeName={storeName(row.storeId)}
            onDone={(text) => {
              say(text);
              void load();
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** Yes at the customer's price, yes at the stall's own number, or no. The price holds for a day. */
function HaggleRow({
  row,
  storeName,
  onDone,
}: {
  row: HaggleDto;
  storeName: string;
  onDone: (text: string) => void;
}) {
  const [counter, setCounter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answer = async (accept: boolean) => {
    // «Согласен» with a number of its own is a counter-offer: between the ask and the list price,
    // typed as people type sums («15 000», «12,5»). Checked here, so a typo is never sent.
    let price: number | undefined;
    if (accept && counter.trim() !== '') {
      const parsed = parseCounterPrice(counter, row);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      price = parsed.value;
    }
    setBusy(true);
    setError(null);
    try {
      await api().haggle.answer(row.id, { accept, ...(price === undefined ? {} : { price }) });
      onDone(accept ? 'Цена отправлена покупателю' : 'Отказ отправлен');
    } catch (cause) {
      setError(apiErrorText(cause, 'Не получилось ответить — проверьте связь'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
      <div className="min-w-[220px] flex-1">
        <div className="font-medium">{tr(row.productName, 'ru')}</div>
        <div className="text-xs tabular-nums text-ink-muted">
          <Link href={`/stores/${row.storeId}`} className="underline decoration-dotted">
            {storeName}
          </Link>{' '}
          · просят {formatMoney(row.askedPrice.amount)} вместо {formatMoney(row.listPrice.amount)}
          {row.message ? ` · «${row.message}»` : ''} · ждёт до {deskTime(row.expiresAt)}
        </div>
      </div>
      <input
        className={`field w-28 tabular-nums ${error ? 'border-danger' : ''}`}
        placeholder="своя цена"
        inputMode="decimal"
        aria-label="Своя цена, сум"
        aria-invalid={error ? true : undefined}
        value={counter}
        onChange={(event) => {
          setCounter(event.target.value);
          setError(null);
        }}
      />
      <button
        type="button"
        className="btn-primary"
        disabled={busy}
        onClick={() => void answer(true)}
      >
        Согласен
      </button>
      <button
        type="button"
        className="btn-secondary"
        disabled={busy}
        onClick={() => void answer(false)}
      >
        Нет
      </button>
      {error ? (
        <p role="alert" className="w-full text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The photo the seller (or the courier at the counter) sent: uploaded here, it goes to the customer. */
function LookRow({
  row,
  storeName,
  onDone,
}: {
  row: ProductLookDto;
  storeName: string;
  onDone: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const uploaded = await api().uploads.image('product-images', file, file.type || 'image/jpeg');
      await api().looks.answer(row.id, { photoUrl: uploaded.url });
      onDone('Фото отправлено покупателю');
    } catch (cause) {
      onDone(apiErrorText(cause, 'Фото не ушло — проверьте связь'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
      <div className="min-w-[220px] flex-1">
        <div className="font-medium">{tr(row.productName, 'ru')}</div>
        <div className="text-xs tabular-nums text-ink-muted">
          <Link href={`/stores/${row.storeId}`} className="underline decoration-dotted">
            {storeName}
          </Link>{' '}
          · ждёт до {deskTime(row.expiresAt)}
        </div>
      </div>
      <FileButton
        className="btn-primary"
        accept="image/*"
        disabled={busy}
        onFile={(file) => void upload(file)}
      >
        {busy ? 'Загружаем…' : 'Загрузить фото'}
      </FileButton>
    </div>
  );
}
