'use client';

import { tr } from '@bazar/storefront';
import { WS_EVENT, type HaggleDto, type ProductLookDto, type StoreDto } from '@bazar/types';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { FileButton } from '@/features/file-button';
import { HaggleRow } from '@/features/haggle-row';
import { deskTime } from '@/features/labels';
import { PageNote } from '@/features/page-note';
import { api, apiErrorText } from '@/lib/api';
import { joinOperatorRooms } from '@/lib/operator-rooms';
import { uploadImage } from '@/lib/upload-image';
import { useFlash } from '@/lib/use-flash';

/**
 * What customers asked the stalls for and are waiting on: a lower price («попросить скидку») and a
 * live photo of a good («Покажите товар»). The desk answers for the stall — it calls the seller or
 * the courier at the counter, then answers here; the customer hears at once.
 */
export default function RequestsPage() {
  const [haggles, setHaggles] = useState<HaggleDto[]>([]);
  const [looks, setLooks] = useState<ProductLookDto[]>([]);
  const [stores, setStores] = useState<Record<string, StoreDto>>({});
  const { note, say } = useFlash();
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
    const realtime = api().realtime;
    const off = realtime.on(WS_EVENT.OPERATOR_REQUEST, () => void load());
    // Asks sent while the socket was down are not replayed.
    const offReconnect = realtime.onReconnect(() => void load());
    const stopJoining = joinOperatorRooms();
    const timer = setInterval(() => void load(), 20_000);
    return () => {
      stopJoining();
      off();
      offReconnect();
      clearInterval(timer);
    };
  }, [load]);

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
      <PageNote text={note} />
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
      const photoUrl = await uploadImage('product-images', file);
      await api().looks.answer(row.id, { photoUrl });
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
