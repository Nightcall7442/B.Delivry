'use client';

import { Demand } from '@/features/demand';

export default function DemandPage() {
  return (
    <div>
      <h1 className="font-display text-headline font-extrabold">Спрос</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Что покупатели ищут и диктуют в списках — и чего у нас нет. Второй источник выручки для
        прилавков: эта же сводка по всему базару есть во вкладке «Спрос» на странице прилавка.
      </p>
      <Demand />
    </div>
  );
}
