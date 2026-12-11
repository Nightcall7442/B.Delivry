'use client';

import type { DemandReportDto } from '@bazar/types';
import { useEffect, useState } from 'react';

import { api } from '@/lib/api';

/** What people searched for, and the queries the catalogue could not answer — bazaar-wide. */
export function Demand() {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<DemandReportDto | null>(null);
  useEffect(() => {
    api()
      .analytics.demand({ days })
      .then(setReport)
      .catch(() => setReport(null));
  }, [days]);

  return (
    <div className="mt-3">
      <div className="flex gap-2">
        {[7, 30, 90].map((n) => (
          <button
            key={n}
            type="button"
            className={days === n ? 'btn-primary' : 'btn-secondary'}
            onClick={() => setDays(n)}
          >
            {n} дней
          </button>
        ))}
      </div>
      {report ? (
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <QueryList
            title="Чего просят, а нет"
            rows={report.unmet}
            hint="Поиск и списки покупателей, на которые каталог ничего не ответил — что привезти завтра."
          />
          <QueryList title="Что ищут чаще всего" rows={report.top} hint="Все запросы за период." />
        </div>
      ) : (
        <p className="mt-3 text-sm text-ink-muted">Считаем…</p>
      )}
    </div>
  );
}

/** One list of queries with how often each was asked, and whether the catalogue had anything. */
function QueryList({
  title,
  rows,
  hint,
}: {
  title: string;
  rows: DemandReportDto['top'];
  hint: string;
}) {
  return (
    <div className="card p-4">
      <div className="eyebrow">{title}</div>
      <p className="mt-1 text-xs text-ink-muted">{hint}</p>
      <ul className="mt-3 divide-y divide-line text-sm">
        {rows.length === 0 ? <li className="py-2 text-ink-muted">Пока пусто</li> : null}
        {rows.map((row) => (
          <li key={row.query} className="flex items-center justify-between py-2">
            <span>{row.query}</span>
            <span className="tabular-nums text-ink-muted">
              {queries(row.count)}
              {row.results === 0 ? ' · нет в каталоге' : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** «1 запрос», «3 запроса», «12 запросов». */
function queries(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  const word =
    mod100 >= 11 && mod100 <= 14
      ? 'запросов'
      : mod10 === 1
        ? 'запрос'
        : mod10 >= 2 && mod10 <= 4
          ? 'запроса'
          : 'запросов';
  return `${count} ${word}`;
}
