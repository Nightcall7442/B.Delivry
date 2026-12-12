'use client';

import { isTerminalOrderStatus, type OrderStatus } from '@bazar/constants';
import { tr } from '@bazar/storefront';
import { WS_EVENT, type OrderDto, type OrderListQuery } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { formatUzPhone } from '@bazar/utils/phone';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ORDER_LABEL, deskTime, when } from '@/features/labels';
import { api } from '@/lib/api';
import { coalesce } from '@/lib/coalesce';
import { collectPages } from '@/lib/collect-pages';
import { daysBefore } from '@/lib/desk-day';
import { joinOperatorRooms } from '@/lib/operator-rooms';

type Filter = 'active' | 'attention' | 'all';

/**
 * What needs a human: nobody confirmed, nobody found — and deliveries that failed. The first two are
 * live orders; FAILED is final and never leaves, so the board shows the recent failures only.
 */
const ATTENTION_LIVE: OrderStatus[] = ['PENDING', 'SEARCHING_COURIER'];
const FAILED_WINDOW_DAYS = 3;
/** An order the search gave up on stays on the «no courier» banner while it is still in these. */
const WAITING_FOR_COURIER: readonly OrderStatus[] = ['CONFIRMED', 'SEARCHING_COURIER'];

/** The API's largest page. */
const PAGE_SIZE = 100;
/** A live board longer than this is an incident, not a list: the rest is reached by number. */
const MAX_PAGES = 10;
/** The search box asks the API once typing pauses, not on every key. */
const SEARCH_DEBOUNCE_MS = 300;
/** Socket events within this long of the first one cost one reload between them. */
const EVENT_GATHER_MS = 500;

/**
 * Every order matching `query`, page after page. The API sorts newest first, so one page of a long
 * board would drop the oldest waiting orders — the ones that need the desk most.
 */
const listAll = (query: OrderListQuery) =>
  collectPages((page) => api().orders.list({ ...query, page, pageSize: PAGE_SIZE }), MAX_PAGES);

const failedSince = () => daysBefore(FAILED_WINDOW_DAYS).toISOString();

/** How many orders the «Внимание» tab holds, whatever tab is open: two counts, no rows. */
async function attentionCount(): Promise<number> {
  const [live, failed] = await Promise.all([
    api().orders.list({ status: ATTENTION_LIVE, pageSize: 1 }),
    api().orders.list({ status: 'FAILED', from: failedSince(), pageSize: 1 }),
  ]);
  return live.pagination.total + failed.pagination.total;
}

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
  /** What was last asked of the API: the search box as it stood once typing paused. */
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  /** The board is longer than what was loaded (see MAX_PAGES, and «Все» shows one page). */
  const [truncated, setTruncated] = useState(false);
  const [attention, setAttention] = useState<number | null>(null);
  /** Orders whose time with the desk ran out, as the socket reported them; reconciled on each load. */
  const [overdue, setOverdue] = useState<Record<string, Overdue>>({});
  /** Goods a courier found missing, off sale for now: the desk may want to call the stall. */
  const [hidden, setHidden] = useState<
    Record<string, { name: string; storeId: string; until: string }>
  >({});
  /** Orders the automatic search gave up on: a person assigns them. Gone once they move on. */
  const [noCourier, setNoCourier] = useState<Record<string, { number: string }>>({});

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  // The filter and the search start a load at once, and the socket and the poll start one when none
  // is running; only the newest may write, or a slow «Все» answer landing after a switch to
  // «Активные» would fill the wrong board.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    const term = query.trim();
    const searched = term ? { search: term } : {};
    try {
      const [board, count] = await Promise.all([
        filter === 'attention'
          ? Promise.all([
              listAll({ status: ATTENTION_LIVE, ...searched }),
              listAll({ status: 'FAILED', from: failedSince(), ...searched }),
            ]).then(([live, failures]) => ({
              items: [...live.items, ...failures.items].sort((a, b) =>
                b.placedAt.localeCompare(a.placedAt),
              ),
              complete: live.complete && failures.complete,
            }))
          : filter === 'active'
            ? listAll({ activeOnly: true, ...searched })
            : // History: the latest page; an older order is found by its number.
              api()
                .orders.list({ pageSize: PAGE_SIZE, ...searched })
                .then((page) => ({ items: page.items, complete: !page.pagination.hasNext })),
        attentionCount().catch(() => null),
      ]);
      if (ticket !== latest.current) return;
      setOrders(board.items);
      setTruncated(!board.complete);
      if (count !== null) setAttention(count);
      setFailed(false);
      // Every pending order is on the active and the attention boards: a whole, unsearched one
      // that lacks an order means it moved on.
      const complete = filter !== 'all' && term === '' && board.complete;
      setOverdue((before) => reconcile(before, board.items, complete));
    } catch {
      if (ticket === latest.current) setFailed(true);
    } finally {
      if (ticket === latest.current) setLoading(false);
    }
  }, [filter, query]);

  useEffect(() => {
    void load();
  }, [load]);

  // The socket and the poll always run the latest `load` (filter, search) through a ref, so typing
  // in the search box does not tear down the listeners and fetch the cities and join their rooms
  // again: that happens once per visit.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // The operator room carries every status change in the city, and a change means a reload, which
  // at this scale is cheaper than merging rows by hand. A busy city sends them faster than a whole
  // board loads, so reloads never pile up: one at a time, one more queued behind it, and the
  // socket's events gathered for a moment first.
  useEffect(() => {
    const reload = coalesce(() => loadRef.current());
    let gathering: ReturnType<typeof setTimeout> | undefined;
    const reloadSoon = () => {
      gathering ??= setTimeout(() => {
        gathering = undefined;
        reload();
      }, EVENT_GATHER_MS);
    };
    const realtime = api().realtime;
    const off = realtime.on(WS_EVENT.OPERATOR_ORDER_UPSERT, (event) => {
      if (event.status !== 'PENDING') {
        setOverdue(({ [event.orderId]: _gone, ...rest }) => rest);
      }
      if (!WAITING_FOR_COURIER.includes(event.status)) {
        setNoCourier(({ [event.orderId]: _gone, ...rest }) => rest);
      }
      reloadSoon();
    });
    const offOverdue = realtime.on(WS_EVENT.OPERATOR_ATTENTION, (event) => {
      if (event.kind === 'order.overdue') {
        setOverdue((before) => ({
          ...before,
          [event.orderId]: { number: event.number, waited: event.waitedMinutes },
        }));
      } else if (event.kind === 'courier.not_found') {
        setNoCourier((before) => ({ ...before, [event.orderId]: { number: event.number } }));
      } else if (event.kind === 'product.hidden') {
        setHidden((before) => ({
          ...before,
          [event.productId]: { name: event.name, storeId: event.storeId, until: event.until },
        }));
      }
    });
    // Moves made while the socket was down are not replayed.
    const offReconnect = realtime.onReconnect(reload);
    const stopJoining = joinOperatorRooms();
    // Sockets miss things across restarts; a slow poll keeps the board honest.
    const timer = setInterval(reload, 30_000);
    return () => {
      stopJoining();
      off();
      offOverdue();
      offReconnect();
      clearInterval(timer);
      clearTimeout(gathering);
    };
  }, []);

  // What the loaded orders say themselves (`review` survives a reload), then what the socket said
  // since.
  const banner = { ...overdueOf(orders, Date.now()), ...overdue };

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
              ['attention', `Внимание · ${attention ?? '…'}`],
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

      {failed ? (
        <p
          role="alert"
          className="card mt-4 flex flex-wrap items-center gap-3 p-3 text-sm text-danger"
        >
          {orders.length > 0
            ? 'Список не обновился — проверьте связь. На экране может быть устаревшее.'
            : 'Не удалось загрузить заказы — проверьте связь.'}
          <button type="button" className="btn-secondary" onClick={() => void load()}>
            Повторить
          </button>
        </p>
      ) : null}

      {truncated ? (
        <p className="mt-4 text-sm text-[var(--cream-muted)]">
          {filter === 'all'
            ? `Показаны последние ${PAGE_SIZE} заказов — более старый найдите по номеру.`
            : `Показаны первые ${PAGE_SIZE * MAX_PAGES} заказов — уточните поиск по номеру.`}
        </p>
      ) : null}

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

      {Object.keys(noCourier).length > 0 ? (
        <div className="card mt-4 border-2 border-danger p-3 text-sm">
          <span className="font-bold text-danger">Курьер не найден — назначьте вручную:</span>{' '}
          {Object.entries(noCourier).map(([orderId, item], index) => (
            <span key={orderId}>
              {index > 0 ? ', ' : ''}
              <Link href={`/orders/${orderId}`} className="font-bold underline">
                {item.number}
              </Link>
            </span>
          ))}
          <button type="button" className="ml-2 text-xs underline" onClick={() => setNoCourier({})}>
            скрыть список
          </button>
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
            {orders.map((order) => {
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
            {!loading && !failed && orders.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-ink-muted">
                  {query.trim()
                    ? `По «${query.trim()}» ничего не нашли — проверьте номер заказа.`
                    : filter === 'active'
                      ? 'Активных заказов нет — новые появятся здесь сами.'
                      : filter === 'attention'
                        ? `Всё идёт своим ходом: заказов, которым нужен человек, нет (не доставленные — за ${FAILED_WINDOW_DAYS} дня).`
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
