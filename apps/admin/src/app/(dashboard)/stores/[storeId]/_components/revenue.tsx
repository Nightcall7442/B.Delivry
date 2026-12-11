'use client';

import { CASHBACK } from '@bazar/constants';
import type { SalesReportDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { useEffect, useState } from 'react';

import { api, apiErrorText } from '@/lib/api';
import { deskMonthStart } from '@/lib/desk-day';

import { dailyBars } from './daily-bars';

/** The days the chart and the totals cover. */
const DAYS = 30;

/** A file made here, handed to the browser to save. */
function saveFile(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  URL.revokeObjectURL(url);
}

/** The stall's month: orders, takings, a bar a day, and the act for the accountant. */
export function Revenue({ storeId }: { storeId: string }) {
  const [report, setReport] = useState<SalesReportDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api()
      .analytics.sales({ storeId, granularity: 'day' })
      .then(setReport)
      .catch(() => setReport(null));
  }, [storeId]);

  // The month's act for the accountant: delivered orders as CSV, downloaded straight from here.
  // The month is the bazaar's (see `deskMonthStart`).
  const download = async () => {
    setError(null);
    let act: { filename: string; csv: string };
    try {
      act = await api().stores.report(storeId, { from: deskMonthStart(new Date()) });
    } catch (cause) {
      setError(apiErrorText(cause, 'Отчёт не скачался — попробуйте ещё раз'));
      return;
    }
    saveFile(act.filename, act.csv, 'text/csv;charset=utf-8');
  };

  if (!report) return <p className="mt-3 text-sm text-ink-muted">Считаем…</p>;
  const max = Math.max(1, ...report.series.map((point) => point.value));
  const days = dailyBars(report.series, DAYS);
  const delivered = report.byStatus.DELIVERED ?? 0;
  return (
    <div className="mt-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          [`Заказов за ${DAYS} дней`, String(report.orders)],
          ['Доставлено', String(delivered)],
          ['Выручка', formatMoney(report.revenue.amount)],
          ['Скидки', formatMoney(report.discounts.amount)],
        ].map(([label, value]) => (
          <div key={label} className="card p-4">
            <div className="eyebrow">{label}</div>
            <div className="mt-1 text-title font-extrabold tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      <div className="card mt-3 p-4">
        <div className="flex items-baseline justify-between gap-3">
          <div className="eyebrow">По дням, {DAYS} дней</div>
          <div className="text-xs tabular-nums text-ink-muted">
            лучший день — {formatMoney(max === 1 ? 0 : max)}
          </div>
        </div>
        {/* Every day of the month, the quiet ones too: two sales are two thin bars, not two walls. */}
        <div className="mt-3 flex h-32 items-end gap-[3px] border-b border-line">
          {days.map((day) => (
            <div
              key={day.key}
              className={`flex-1 rounded-t ${day.value > 0 ? 'bg-saffron-500' : 'bg-line'}`}
              style={{ height: day.value > 0 ? `${Math.max(4, (day.value / max) * 100)}%` : '2px' }}
              title={`${day.label}: ${formatMoney(day.value)}`}
            />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs tabular-nums text-ink-muted">
          <span>{days[0]?.label}</span>
          <span>{days[days.length - 1]?.label}</span>
        </div>
      </div>
      <p className="mt-2 text-xs text-ink-muted">
        Кешбэк покупателям ({CASHBACK.PERCENT} %) и доставку платит платформа — выручка точки
        считается по товарам.
      </p>
      <button type="button" className="btn-secondary mt-3" onClick={() => void download()}>
        Отчёт за месяц (CSV)
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
