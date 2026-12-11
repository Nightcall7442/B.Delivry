'use client';

import { FileButton } from '@/features/file-button';
import { when } from '@/features/labels';
import { api } from '@/lib/api';
import { uploadImage } from '@/lib/upload-image';

import { useStallAction } from '../_hooks/use-stall-action';
import type { StallCardProps } from './stall-card';

/** "Прилавок сейчас": one photo a morning, dated by the server. */
export function CounterPhoto({ store, onChange, say }: StallCardProps) {
  const { busy, run } = useStallAction(say);
  const upload = (file: File) =>
    run(async () => {
      const counterPhotoUrl = await uploadImage('store-images', file);
      await api().stores.update(store.id, { counterPhotoUrl });
      say('Фото прилавка обновлено — покупатели видят его на странице точки');
      onChange();
    }, 'Фото не загрузилось');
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
