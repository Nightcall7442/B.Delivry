'use client';

import { isTerminalOrderStatus, type OrderStatus } from '@bazar/constants';
import { tr } from '@bazar/storefront';
import { WS_EVENT, type OrderDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ORDER_LABEL, deskTime, when } from '@/features/labels';
import { api } from '@/lib/api';
import { formatUzPhone } from '@bazar/utils/phone';

type Filter = 'active' | 'attention' | 'all';

/** What needs a human: nobody found, nobody confirmed, nothing moving. */
const ATTENTION: readonly OrderStatus[] = ['PENDING', 'SEARCHING_COURIER', 'FAILED'];

const PAGE_SIZE = 100;

interface Overdue {
  number: string;
  waited: number;
}

/** Waiting orders whose time with the desk ran out, read off the loaded list. */
function overdueOf(orders: readonly OrderDto[], now: number): Record<string, Overdue> {
  const found: Record<string, Overdue> = {};
  for (const order of orders) {
    const review = order.review;
    if (order.status !== 'PENDING' || !review?.escalatedAt) continue;
    const since = Date.parse(review.readyAt ?? order.placedAt);
    found[order.id] = {
      number: order.number,
      waited: Math.max(0, Math.round((now - since) / 60_000)),
    };
  }
  return found;
}

/**
 * The socket's overdue entries against a fresh list: an order that is no longer waiting — or, on a
 * complete unfiltered list of active orders, no longer there at all — is not overdue any more.
 */
function reconcile(
  entries: Record<string, Overdue>,
  orders: readonly OrderDto[],
  complete: boolean,
): Record<string, Overdue> {
  const status = new Map(orders.map((order) => [order.id, order.status]));
  const kept = Object.entries(entries).filter(([orderId]) => {
    const now = status.get(orderId);
    return now === undefined ? !complete : now === 'PENDING';
  });
  return kept.length === Object.keys(entries).length ? entries : Object.fromEntries(kept);
}

export default function OrdersPage() {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [filter, setFilter] = useState<Filter>('active');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  /** Orders whose time with the desk ran out, as the socket reported them; reconciled on each load. */
  const [overdue, setOverdue] = useState<Record<string, Overdue>>({});
  /** Goods a courier found missing, off sale for now: the desk may want to call the stall. */
  const [hidden, setHidden] = useState<
    Record<string, { name: string; storeId: string; until: string }>
  >({});

  const load = useCallback(async () => {
    const term = search.trim();
    const page = await api().orders.list({
      pageSize: PAGE_SIZE,
      ...(filter === 'all' ? {} : { activeOnly: true }),
      ...(term ? { search: term } : {}),
    });
    setOrders(page.items);
    // Every pending order is active: a whole, unsearched active list that lacks one means it moved.
    const complete = filter !== 'all' && term === '' && page.items.length < PAGE_SIZE;
    setOverdue((before) => reconcile(before, page.items, complete));
    setLoading(false);
  }, [filter, search]);

  useEffect(() => {
    load().catch(() => setLoading(false));
  }, [load]);

  // The socket and the poll always run the latest `load` (filter, search) through a ref, so typing
  // in the search box does not tear down the listeners and fetch the cities and join their rooms
  // again: that happens once per visit.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // The operator room carries every status change in the city; one event is
  // one reload, which at this scale is cheaper than merging rows by hand.
  useEffect(() => {
    let cancelled = false;
    const reload = () => void loadRef.current().catch(() => undefined);
    const realtime = api().realtime;
    const off = realtime.on(WS_EVENT.OPERATOR_ORDER_UPSERT, (event) => {
      if (event.status !== 'PENDING') {
        setOverdue(({ [event.orderId]: _gone, ...rest }) => rest);
      }
      reload();
    });
    const offOverdue = realtime.on(WS_EVENT.OPERATOR_ATTENTION, (event) => {
      if (event.kind === 'order.overdue') {
        setOverdue((before) => ({
          ...before,
          [event.orderId]: { number: event.number, waited: event.waitedMinutes },
        }));
      } else {
        setHidden((before) => ({
          ...before,
          [event.productId]: { name: event.name, storeId: event.storeId, until: event.until },
        }));
      }
    });
    void realtime.connect();
    api()
      .geo.cities()
      .then((cities) => {
        if (cancelled) return;
        for (const city of cities) realtime.join(`operator:${city.id}`);
      })
      .catch(() => undefined);
    // Sockets miss things across restarts; a slow poll keeps the board honest.
    const timer = setInterval(reload, 30_000);
    return () => {
      cancelled = true;
      off();
      offOverdue();
      clearInterval(timer);
    };
  }, []);

  // What the loaded orders say themselves (`review` survives a reload), then what the socket said
  // since.
  const banner = { ...overdueOf(orders, Date.now()), ...overdue };

  const rows = orders.filter((order) =>
    filter === 'attention' ? ATTENTION.includes(order.status) : true,
  );
  const attention = orders.filter((order) => ATTENTION.includes(order.status)).length;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-headline font-extrabold">Заказы</h1>
        {/* The filter and the search float over the ground: glass, not paper. */}
        <div className="glass ml-auto flex gap-1 rounded-full p-1">
          {(
            [
              ['active', 'Активные'],
              // The count is always there: the control keeps its width while the board changes.
              ['attention', `Внимание · ${attention}`],
              ['all', 'Все'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`h-9 whitespace-nowrap rounded-full px-4 text-sm font-semibold tabular-nums ${filter === key ? 'bg-[var(--cream)] text-[var(--ink-paper)]' : 'text-[var(--cream-muted)]'}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          className="glass h-11 w-full rounded-full px-4 sm:w-56 text-lead text-[var(--cream)] placeholder:text-[var(--cream-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-saffron-400"
          placeholder="Номер заказа"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      {Object.keys(banner).length > 0 ? (
        <div className="card mt-4 border-2 border-danger p-3 text-sm">
          <span className="font-bold text-danger">Ждут ответа дольше срока:</span>{' '}
          {Object.entries(banner).map(([orderId, item], index) => (
            <span key={orderId}>
              {index > 0 ? ', ' : ''}
              <Link href={`/orders/${orderId}`} className="font-bold underline">
                {item.number}
              </Link>{' '}
              ({item.waited} мин)
            </span>
          ))}
        </div>
      ) : null}

      {Object.keys(hidden).length > 0 ? (
        <div className="card mt-4 p-3 text-sm">
          <span className="font-bold">Курьер не нашёл на прилавке — сняли с продажи:</span>{' '}
          {Object.entries(hidden).map(([productId, item], index) => (
            <span key={productId}>
              {index > 0 ? ', ' : ''}
              <Link href={`/stores/${item.storeId}`} className="underline">
                {item.name}
              </Link>{' '}
              (до {deskTime(item.until)})
            </span>
          ))}
          <button type="button" className="ml-2 text-xs underline" onClick={() => setHidden({})}>
            скрыть список
          </button>
        </div>
      ) : null}

      <div className="card mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left">
            <tr>
              <th className="px-4 py-3">Заказ</th>
              <th className="px-4 py-3">Статус</th>
              <th className="px-4 py-3">Точка</th>
              {/* On a phone the board keeps what tells orders apart; the rest is one tap away. */}
              <th className="hidden px-4 py-3 md:table-cell">Клиент</th>
              <th className="hidden px-4 py-3 md:table-cell">Курьер</th>
              <th className="px-4 py-3 text-right">Сумма</th>
              <th className="px-4 py-3">Когда</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((order) => {
              const label = ORDER_LABEL[order.status];
              return (
                <tr key={order.id} className="hover:bg-sand-50">
                  <td className="whitespace-nowrap px-4 py-3">
                    <Link
                      href={`/orders/${order.id}`}
                      className="font-medium text-brand-700 underline-offset-2 hover:underline"
                    >
                      {order.number}
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`badge whitespace-nowrap ${label.tone}`}>{label.text}</span>
                  </td>
                  <td className="px-4 py-3">{tr(order.store.name, 'ru')}</td>
                  <td className="hidden whitespace-nowrap px-4 py-3 tabular-nums md:table-cell">
                    {order.customer?.phone ? formatUzPhone(order.customer.phone) : '—'}
                  </td>
                  <td className="hidden px-4 py-3 md:table-cell">
                    {order.delivery?.courierId ? (
                      <span className="text-ink">назначен</span>
                    ) : isTerminalOrderStatus(order.status) ? (
                      '—'
                    ) : (
                      <span className="text-ink-muted">нет</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">
                    {formatMoney(order.totals.total.amount)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-ink-muted">
                    {when(order.placedAt)}
                  </td>
                </tr>
              );
            })}
            {!loading && rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-ink-muted">
                  {search.trim()
                    ? `По «${search.trim()}» ничего не нашли — проверьте номер заказа.`
                    : filter === 'active'
                      ? 'Активных заказов нет — новые появятся здесь сами.'
                      : filter === 'attention'
                        ? 'Всё идёт своим ходом: заказов, которым нужен человек, нет.'
                        : 'Заказов пока нет.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
