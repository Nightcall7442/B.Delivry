'use client';

import { arrivedToday, tr } from '@bazar/storefront';
import type { ProductDto } from '@bazar/types';
import { useState } from 'react';

import { api } from '@/lib/api';

/**
 * «Сегодня привезли»: the morning's delivery ticked off the shelf, and — if the desk says so — a
 * push to the stall's recent customers.
 */
export function Arrivals({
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
  const tick = (productId: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(productId);
    else next.delete(productId);
    setPicked(next);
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
              onChange={(e) => tick(product.id, e.target.checked)}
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
