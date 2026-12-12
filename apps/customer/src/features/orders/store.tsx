/**
 * Orders as the API knows them. The list is a query; a single order is a query
 * plus a websocket room, so status and courier position move without polling.
 */
import { isTerminalOrderStatus } from '@bazar/constants';
import { api, useAuth } from '@bazar/mobile';
import { createLiveOrderHook } from '@bazar/storefront/react';
import type { OrderDto } from '@bazar/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

/** The history view reads up to this many pages of 100; the home banner only needs the newest 50. */
const HISTORY_PAGES = 3;

export function useOrderList(options: { history?: boolean } = {}): {
  orders: OrderDto[];
  ready: boolean;
  /** Resolves when the fresh list is in, so a pull-to-refresh spinner lasts as long as the fetch. */
  reload: () => Promise<void>;
} {
  const history = options.history === true;
  const { user, ready: authReady } = useAuth();
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [ready, setReady] = useState(false);
  const [tick, setTick] = useState(0);
  const waiting = useRef<(() => void)[]>([]);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setOrders([]);
      setReady(true);
      return;
    }
    let alive = true;
    const pageSize = history ? 100 : 50;
    api()
      .orders.list({ pageSize })
      .then(async (first) => {
        // Newest first: the extra pages are older history, fetched together.
        const more = history
          ? await Promise.all(
              Array.from(
                { length: Math.min(first.pagination.totalPages, HISTORY_PAGES) - 1 },
                (_, index) => api().orders.list({ pageSize, page: index + 2 }),
              ),
            )
          : [];
        return [first, ...more].flatMap((page) => page.items);
      })
      .then((items) => alive && setOrders(items))
      .catch(() => alive && setOrders([]))
      .finally(() => {
        if (alive) setReady(true);
        for (const done of waiting.current.splice(0)) done();
      });
    return () => {
      alive = false;
    };
  }, [user, authReady, tick, history]);

  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiting.current.push(resolve);
        setTick((t) => t + 1);
      }),
    [],
  );

  return { orders, ready, reload };
}

/** The newest order still in flight — what the home banner shows. */
export function useActiveOrder(): OrderDto | null {
  const { orders } = useOrderList();
  return useMemo(
    () => orders.find((order) => !isTerminalOrderStatus(order.status)) ?? null,
    [orders],
  );
}

/**
 * One order, live. An app that comes back to the foreground reads it again: the socket may have
 * missed a transition while it was in the background.
 */
export const useLiveOrder = createLiveOrderHook({
  api,
  useAuth,
  onForeground: (listener) => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') listener();
    });
    return () => subscription.remove();
  },
});
