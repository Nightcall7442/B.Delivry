/**
 * Orders as the API knows them. The list is a query; a single order is a query
 * plus a websocket room, so status and courier position move without polling.
 */
'use client';

import { isTerminalOrderStatus } from '@bazar/constants';
import { createLiveOrderHook } from '@bazar/storefront/react';
import type { OrderDto } from '@bazar/types';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { useAuth } from '@/features/auth';
import { api } from '@/lib/api';

export function useOrderList(): { orders: OrderDto[]; ready: boolean; reload: () => void } {
  const { user, ready: authReady } = useAuth();
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [ready, setReady] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setOrders([]);
      setReady(true);
      return;
    }
    let alive = true;
    api()
      .orders.list({ pageSize: 50 })
      .then((page) => alive && setOrders(page.items))
      .catch(() => alive && setOrders([]))
      .finally(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, [user, authReady, tick]);

  return { orders, ready, reload: useCallback(() => setTick((t) => t + 1), []) };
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
 * One order, live. A tab that comes back into focus reads it again: the socket may have missed a
 * transition while it was in the background.
 */
export const useLiveOrder = createLiveOrderHook({
  api,
  useAuth,
  onForeground: (listener) => {
    window.addEventListener('focus', listener);
    return () => window.removeEventListener('focus', listener);
  },
});
