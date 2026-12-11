'use client';

import { tr } from '@bazar/storefront';
import type { HaggleDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { useCallback, useEffect, useState } from 'react';

import { HaggleRow } from '@/features/haggle-row';
import { api } from '@/lib/api';

/** The asks already settled that stay in view under the open ones. */
const SETTLED_SHOWN = 20;

/** What a settled ask came to, in a word. */
const settledText = (row: HaggleDto): string =>
  row.status === 'ACCEPTED' && row.offeredPrice
    ? `договорились: ${formatMoney(row.offeredPrice.amount)}`
    : row.status === 'DECLINED'
      ? 'отказано'
      : 'истекло';

/**
 * "Просят скидку" at this stall: yes, no, or the stall's own number — the customer hears at once.
 * Asks arrive while the page is open, so the list is read again every 15 seconds.
 */
export function StallHaggles({ storeId, say }: { storeId: string; say: (text: string) => void }) {
  const [rows, setRows] = useState<HaggleDto[]>([]);
  const load = useCallback(
    () =>
      api()
        .haggle.forStore(storeId)
        .then(setRows)
        .catch(() => setRows([])),
    [storeId],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  const pending = rows.filter((row) => row.status === 'PENDING');
  const settled = rows.filter((row) => row.status !== 'PENDING');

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
          <HaggleRow
            key={row.id}
            row={row}
            onDone={(text) => {
              say(text);
              void load();
            }}
          />
        ))}
      </div>
      {settled.length > 0 ? (
        <div className="card mt-3 divide-y divide-line">
          {settled.slice(0, SETTLED_SHOWN).map((row) => (
            <div key={row.id} className="flex items-center gap-3 px-4 py-2 text-sm">
              <span className="flex-1">{tr(row.productName, 'ru')}</span>
              <span className="text-xs tabular-nums text-ink-muted">{settledText(row)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
