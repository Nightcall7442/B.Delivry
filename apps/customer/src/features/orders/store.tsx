/**
 * Orders as the API knows them. The list is a query; a single order is a query
 * plus a websocket room, so status and courier position move without polling.
 */
import { room } from '@bazar/api-client';
import {
  CUSTOMER_CANCELLABLE_STATUSES,
  SUBSTITUTION_POLICY,
  WEIGHING_STATUSES,
  isTerminalOrderStatus,
} from '@bazar/constants';
import {
  isAskOpen,
  isSettledAskError,
  mergeAsks,
  receiveOrder,
  upsertSubstitutionAsk,
} from '@bazar/storefront';
import { api, useAuth } from '@bazar/mobile';
import type {
  CourierPublicDto,
  LatLngDto,
  OrderDto,
  OrderTrackingDto,
  SubstitutionAskDto,
} from '@bazar/types';
import { WS_EVENT } from '@bazar/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

/** The history view reads up to this many pages of 100; the home banner only needs the newest 50. */
const HISTORY_PAGES = 3;

/** How often an order whose courier may be asking is read again, in case the socket missed it. */
const ASK_POLL_MS = 15_000;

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

export interface LiveOrder {
  order: OrderDto | null;
  courier: LatLngDto | null;
  courierInfo: CourierPublicDto | null;
  etaMinutes: number | null;
  cancellable: boolean;
  ready: boolean;
  cancel: (reason: string) => Promise<void>;
  /**
   * The customer's answer to the courier's question. A question the clock or the desk settled
   * first (409) is not an error here: the order is read again and shows how it was settled. It
   * throws when the answer did not count and the question is still open after that read.
   */
  answerSubstitution: (
    askId: string,
    answer: NonNullable<SubstitutionAskDto['answer']>,
  ) => Promise<void>;
}

export function useLiveOrder(orderId: string): LiveOrder {
  const { user, ready: authReady } = useAuth();
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [tracking, setTracking] = useState<OrderTrackingDto | null>(null);
  const [ready, setReady] = useState(false);
  // Reads are numbered: a slow one that lands after a newer one must not put an older order back.
  const loads = useRef(0);
  // False once the screen is gone: a read or an answer that lands later sets nothing.
  const alive = useRef(false);
  // A socket question that came before the first read was on screen: merged into that read, since
  // the read may have left before the question existed.
  const early = useRef<SubstitutionAskDto[]>([]);
  // Which order's read is on screen (null before the first): until then a question goes to `early`.
  const shownFor = useRef<string | null>(null);

  /** Reads the order (and tracking) again; resolves with the order as read, applied or not. */
  const load = useCallback(async (): Promise<OrderDto> => {
    const seq = ++loads.current;
    const [fetched, live] = await Promise.all([
      api().orders.get(orderId),
      api()
        .tracking.order(orderId)
        .catch(() => null),
    ]);
    if (!alive.current) return fetched;
    // An older read than one already on screen is dropped; with nothing on screen yet it is still
    // better than the loading line (the newer read replaces it when it lands).
    if (seq !== loads.current && shownFor.current === orderId) return fetched;
    const pending = early.current;
    early.current = [];
    shownFor.current = orderId;
    setOrder((current) => {
      const next = receiveOrder(current?.id === fetched.id ? current : null, fetched);
      return pending.length > 0
        ? { ...next, substitutionAsks: mergeAsks(next.substitutionAsks, pending) }
        : next;
    });
    setTracking(live);
    return fetched;
  }, [orderId]);

  // Fire-and-forget reads (a socket event, focus, a reconnect): a failure waits for the next one.
  const reload = useCallback(() => {
    load().catch(() => undefined);
  }, [load]);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setReady(true);
      return;
    }
    alive.current = true;
    if (shownFor.current !== orderId) early.current = [];
    load()
      .catch(() => {
        // A newer read may already have put the order on screen: a failed first read keeps it.
        if (alive.current && shownFor.current !== orderId) setOrder(null);
      })
      .finally(() => {
        if (alive.current) setReady(true);
      });

    const realtime = api().realtime;
    void realtime.connect();
    realtime.join(room.order(orderId));
    const offStatus = realtime.on(WS_EVENT.ORDER_STATUS_CHANGED, (event) => {
      if (event.orderId === orderId) reload();
    });
    const offPayment = realtime.on(WS_EVENT.ORDER_PAYMENT_UPDATED, (event) => {
      if (event.orderId === orderId) reload();
    });
    const offRepriced = realtime.on(WS_EVENT.ORDER_REPRICED, (event) => {
      if (event.orderId === orderId) reload();
    });
    // The courier asked about a line the stall did not have, or the question was settled.
    const offSubstitution = realtime.on(WS_EVENT.ORDER_SUBSTITUTION, (event) => {
      if (event.orderId !== orderId) return;
      if (shownFor.current !== orderId) {
        early.current = upsertSubstitutionAsk(early.current, event);
        return;
      }
      setOrder((current) =>
        current
          ? {
              ...current,
              substitutionAsks: upsertSubstitutionAsk(current.substitutionAsks, event),
            }
          : current,
      );
    });
    const offEta = realtime.on(WS_EVENT.ORDER_ETA_UPDATED, (event) => {
      if (event.orderId !== orderId) return;
      setTracking((current) =>
        current ? { ...current, etaAt: event.etaAt, etaSeconds: event.etaSeconds } : current,
      );
    });
    const offLocation = realtime.on(WS_EVENT.COURIER_LOCATION, (event) => {
      if (event.orderId !== orderId) return;
      setTracking((current) =>
        current ? { ...current, courierPoint: event.point, courierUpdatedAt: event.at } : current,
      );
    });
    // The room hears nothing before it is joined, and events sent while the socket was down are
    // not replayed: each open, the first one included, reads the order again.
    const offOpen = realtime.onOpen(reload);
    // The app was in the background: the socket may have missed a transition.
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') reload();
    });
    return () => {
      alive.current = false;
      offStatus();
      offPayment();
      offRepriced();
      offSubstitution();
      offEta();
      offLocation();
      offOpen();
      realtime.leave(room.order(orderId));
      appState.remove();
    };
  }, [orderId, user, authReady, load, reload]);

  // The courier is at the stall and may ask about a missing line in the app: a missed socket event
  // would leave the customer without the question until the clock settles it, so read every 15 s.
  const asking =
    order !== null &&
    order.substitutionPolicy === SUBSTITUTION_POLICY.CALL &&
    WEIGHING_STATUSES.includes(order.status);
  useEffect(() => {
    if (!asking) return;
    const poll = setInterval(reload, ASK_POLL_MS);
    return () => clearInterval(poll);
  }, [asking, reload]);

  const cancel = useCallback(
    async (reason: string) => {
      const updated = await api().orders.cancel(orderId, { reason });
      if (!alive.current) return;
      // Fresher than any read still out: those are dropped when they land.
      loads.current += 1;
      setOrder((current) => receiveOrder(current?.id === updated.id ? current : null, updated));
    },
    [orderId],
  );

  const answerSubstitution = useCallback(
    async (askId: string, answer: NonNullable<SubstitutionAskDto['answer']>) => {
      try {
        const ask = await api().orders.answerSubstitution(orderId, askId, answer);
        if (!alive.current) return;
        setOrder((current) =>
          current
            ? {
                ...current,
                substitutionAsks: upsertSubstitutionAsk(current.substitutionAsks, ask),
              }
            : current,
        );
      } catch (error) {
        if (!isSettledAskError(error)) throw error;
        // Usually the clock or the desk settled it first, and the fresh read shows how. But a 409
        // also comes when the courier has left the stall or the order was cancelled: if the read
        // still has the question open, the answer did not count, and the card must say so.
        const fresh = receiveOrder(null, await load());
        const still = (fresh.substitutionAsks ?? []).find((row) => row.id === askId);
        if (still && isAskOpen(still, fresh.status)) throw error;
      }
    },
    [orderId, load],
  );

  const etaMinutes = useMemo(() => {
    if (!order || isTerminalOrderStatus(order.status)) return null;
    const at = tracking?.etaAt ?? order.etaAt;
    if (!at) return null;
    return Math.max(1, Math.ceil((Date.parse(at) - Date.now()) / 60_000));
  }, [order, tracking]);

  return {
    order,
    courier: tracking?.courierPoint ?? null,
    courierInfo: tracking?.courier ?? null,
    etaMinutes,
    cancellable: order ? CUSTOMER_CANCELLABLE_STATUSES.includes(order.status) : false,
    ready,
    cancel,
    answerSubstitution,
  };
}
