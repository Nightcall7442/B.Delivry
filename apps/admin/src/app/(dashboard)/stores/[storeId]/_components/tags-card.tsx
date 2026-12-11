'use client';

import { STORE_TAG, type StoreTag } from '@bazar/constants';
import { tagLabel } from '@bazar/storefront';

import { api } from '@/lib/api';

import type { StallCardProps } from './stall-card';

/** Badges the customer sees on the stall: eco, halal, homemade, gift. */
export function TagsCard({ store, onChange, say }: StallCardProps) {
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
