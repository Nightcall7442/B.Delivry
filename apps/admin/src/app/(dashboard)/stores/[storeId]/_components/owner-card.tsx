'use client';

import { useState } from 'react';

import { FileButton } from '@/features/file-button';
import { api } from '@/lib/api';
import { uploadImage } from '@/lib/upload-image';

import { useStallAction } from '../_hooks/use-stall-action';
import type { StallCardProps } from './stall-card';

/**
 * "За прилавком": the person the customer sees on the stall page — name, first year here, a line, a
 * photo. The desk keeps it for them; the words are still theirs.
 */
export function OwnerCard({ store, onChange, say }: StallCardProps) {
  const [name, setName] = useState(store.ownerName ?? '');
  const [since, setSince] = useState(store.ownerSince ? String(store.ownerSince) : '');
  const [mottoRu, setMottoRu] = useState(store.ownerMotto?.ru ?? '');
  const [mottoUz, setMottoUz] = useState(store.ownerMotto?.uz ?? '');
  const { busy, run } = useStallAction(say);

  const save = () => {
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
    return run(async () => {
      await api().stores.update(store.id, {
        ownerName: name.trim() || null,
        ownerSince: since.trim() ? Number(since) : null,
        ownerMotto: Object.keys(motto).length > 0 ? motto : null,
      });
      say('Сохранено — покупатели видят это на странице точки');
      onChange();
    }, 'Не сохранилось');
  };
  const upload = (file: File) =>
    run(async () => {
      const ownerPhotoUrl = await uploadImage('store-images', file);
      await api().stores.update(store.id, { ownerPhotoUrl });
      onChange();
    }, 'Фото не загрузилось');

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
