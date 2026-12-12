'use client';

import { parseCounterPrice, tr } from '@bazar/storefront';
import type { HaggleDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import Link from 'next/link';
import { useState } from 'react';

import { deskTime } from '@/features/labels';
import { api, apiErrorText } from '@/lib/api';

/**
 * One «просят скидку» waiting for the stall's answer: yes at the customer's price, yes at the
 * stall's own number, or no. The customer hears at once, and the price holds for a day. On the
 * bazaar-wide board the row names its stall (`storeName`); on the stall's own page it does not.
 */
export function HaggleRow({
  row,
  storeName,
  onDone,
}: {
  row: HaggleDto;
  storeName?: string;
  /** The answer went out: what to tell the desk. */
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
          {storeName === undefined ? null : (
            <>
              <Link href={`/stores/${row.storeId}`} className="underline decoration-dotted">
                {storeName}
              </Link>{' '}
              ·{' '}
            </>
          )}
          просят {formatMoney(row.askedPrice.amount)} вместо {formatMoney(row.listPrice.amount)}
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
