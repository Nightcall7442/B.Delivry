'use client';

import { PERMISSION } from '@bazar/constants';
import type { VendorRowDto, VendorStatus } from '@bazar/types';
import { useEffect, useState } from 'react';

import { useAuth } from '@/features/auth';
import { deskDate } from '@/features/labels';
import { api, apiErrorText } from '@/lib/api';
import { formatUzPhone } from '@bazar/utils/phone';

const LEGAL: Record<VendorRowDto['legalType'], string> = {
  UNREGISTERED: 'без регистрации',
  INDIVIDUAL_ENTREPRENEUR: 'ИП',
  LLC: 'ООО',
};

/**
 * «Стать продавцом»: applications from the app and the site. Approving makes the seller someone the
 * platform pays out to; the desk then opens and runs their stall on «Прилавки» — the seller does not
 * work in the system.
 */
export default function VendorsPage() {
  const { user } = useAuth();
  // Operators read the applications (vendor:read); deciding them is vendor:write, the admins'.
  const canDecide = user?.permissions.includes(PERMISSION.VENDOR_WRITE) ?? false;
  const [pending, setPending] = useState<VendorRowDto[]>([]);
  const [active, setActive] = useState<VendorRowDto[]>([]);
  const [note, setNote] = useState<string | null>(null);

  const load = () => {
    api()
      .vendors.list({ status: 'PENDING', pageSize: 100 })
      .then((page) => setPending(page.items))
      .catch(() => undefined);
    api()
      .vendors.list({ status: 'ACTIVE', pageSize: 100 })
      .then((page) => setActive(page.items))
      .catch(() => undefined);
  };
  useEffect(load, []);

  const decide = async (row: VendorRowDto, status: VendorStatus, said: string) => {
    try {
      await api().vendors.setStatus(row.id, status);
      setNote(`${row.displayName}: ${said}`);
      load();
    } catch (cause) {
      setNote(apiErrorText(cause, 'Не сохранилось'));
    }
  };

  // Suspending shuts every stall of the seller at once: the desk says so before it happens.
  const suspend = (row: VendorRowDto) => {
    const stalls = row._count.stores;
    if (
      window.confirm(
        `Приостановить «${row.displayName}»? ${stalls > 0 ? `Все его точки (${stalls}) закроются для покупателей.` : ''}`,
      )
    ) {
      void decide(row, 'SUSPENDED', 'приостановлен');
    }
  };

  // A function, not a component made inside the page (that remounts on every render). Fixed column
  // widths: the two tables stand one above the other and their columns line up.
  const table = (rows: VendorRowDto[], pendingRows: boolean) => (
    <div className="card mt-3 overflow-x-auto">
      <table className="w-full min-w-[640px] table-fixed text-sm">
        <colgroup>
          <col className="w-[34%]" />
          <col className="w-[30%]" />
          <col className="w-[14%]" />
          <col />
        </colgroup>
        <thead className="text-left">
          <tr>
            <th className="px-4 py-3">Лавка</th>
            <th className="px-4 py-3">Продавец</th>
            <th className={`px-4 py-3 ${pendingRows ? '' : 'text-right'}`}>
              {pendingRows ? 'Подана' : 'Точек'}
            </th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.length === 0 ? (
            <tr>
              <td className="px-4 py-3 text-ink-muted" colSpan={4}>
                {pendingRows
                  ? 'Новых заявок нет. Их подают в приложении и на сайте — «Стать продавцом».'
                  : 'Пока ни одного: одобренные продавцы появятся здесь.'}
              </td>
            </tr>
          ) : null}
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="px-4 py-2">
                <div className="font-medium">{row.displayName}</div>
                <div className="text-xs text-ink-muted">
                  {LEGAL[row.legalType]}
                  {row.taxId ? ` · ИНН ${row.taxId}` : ''}
                </div>
              </td>
              <td className="px-4 py-2 tabular-nums">
                {row.legalName}
                <div className="text-xs text-ink-muted">{formatUzPhone(row.phone)}</div>
              </td>
              <td className={`px-4 py-2 tabular-nums ${pendingRows ? '' : 'text-right'}`}>
                {pendingRows ? deskDate(row.createdAt) : row._count.stores}
              </td>
              <td className="px-4 py-2 text-right">
                {!canDecide ? (
                  <span className="text-xs text-ink-muted">
                    {pendingRows ? 'решает администратор' : ''}
                  </span>
                ) : pendingRows ? (
                  <>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void decide(row, 'ACTIVE', 'одобрен, может заводить точки')}
                    >
                      Одобрить
                    </button>
                    <button
                      type="button"
                      className="btn-secondary ml-2"
                      onClick={() => void decide(row, 'REJECTED', 'отказано')}
                    >
                      Отказать
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn-secondary" onClick={() => suspend(row)}>
                    Приостановить
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div>
      <h1 className="font-display text-headline font-extrabold">Продавцы</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Заявки «Стать продавцом» из приложения и с сайта. Позвоните, договоритесь о месте и комиссии
        — и одобрите, а прилавок, цены и остатки заведите сами на «Прилавках».
      </p>
      {/* On the ground, not on paper: ochre as text, the one accent that reads there. */}
      {note ? <p className="mt-2 text-sm text-[var(--ochre-light)]">{note}</p> : null}
      <h2 className="mt-4 font-display text-lead font-bold">Заявки</h2>
      {table(pending, true)}
      <h2 className="mt-6 font-display text-lead font-bold">Работают</h2>
      {table(active, false)}
    </div>
  );
}
