/**
 * The courier's questions on the order under the sheet («Спросить покупателя»), kept live: the
 * customer's answer comes over the socket, each deadline is counted on this phone's clock, and the
 * order is read again in case the socket dropped an answer.
 */
import { api } from '@bazar/mobile';
import { mergeAsks, receiveAsk, receiveAsks, upsertSubstitutionAsk } from '@bazar/storefront';
import { WS_EVENT, type SubstitutionAskDto } from '@bazar/types';
import { useCallback, useEffect, useState } from 'react';

/** While a question waits: the order is read this often, faster once its deadline has passed. */
const POLL_WAITING_MS = 15_000;
const POLL_SETTLING_MS = 3_000;

export interface OrderAsks {
  asks: SubstitutionAskDto[];
  /** This phone's clock, read every second while a question waits. */
  now: number;
  /** Some question is not answered yet. */
  waiting: boolean;
  /** Past its deadline here, not settled by the server yet: «Проверяем ответ…». */
  settling: boolean;
  /** The nearest deadline still ahead, if any. */
  nextDue: number | null;
  /** The questions a read of the order brought, merged in: an answer already here is final. */
  receive: (incoming: readonly SubstitutionAskDto[] | undefined, receivedAt: number) => void;
  /** The question the courier has just asked. */
  add: (ask: SubstitutionAskDto) => void;
  /** Reads the clock again. */
  tick: () => void;
}

export function useOrderAsks(orderId: string): OrderAsks {
  const [asks, setAsks] = useState<SubstitutionAskDto[]>([]);
  const [now, setNow] = useState(() => Date.now());

  // A sheet reused for another order starts with none.
  useEffect(() => setAsks([]), [orderId]);

  const receive = useCallback(
    (incoming: readonly SubstitutionAskDto[] | undefined, receivedAt: number) => {
      setAsks((before) => mergeAsks(before, receiveAsks(incoming, receivedAt)));
      setNow(receivedAt);
    },
    [],
  );
  const add = useCallback((ask: SubstitutionAskDto) => {
    setAsks((before) => mergeAsks(before, [receiveAsk(ask)]));
    setNow(Date.now());
  }, []);
  const tick = useCallback(() => setNow(Date.now()), []);

  // The customer's answer arrives over the socket, moved onto this phone's clock as it comes in.
  useEffect(
    () =>
      api().realtime.on(WS_EVENT.ORDER_SUBSTITUTION, (event) => {
        if (event.orderId !== orderId) return;
        setAsks((before) => upsertSubstitutionAsk(before, event));
        setNow(Date.now());
      }),
    [orderId],
  );

  const unanswered = asks.filter((ask) => ask.answer === null);
  const waiting = unanswered.length > 0;
  const settling = unanswered.some((ask) => Date.parse(ask.dueAt) <= now);
  const nextDue =
    unanswered
      .map((ask) => Date.parse(ask.dueAt))
      .filter((due) => due > now)
      .sort((a, b) => a - b)[0] ?? null;

  useEffect(() => {
    if (!waiting) return;
    const ticker = setInterval(tick, 1000);
    return () => clearInterval(ticker);
  }, [waiting, tick]);

  return { asks, now, waiting, settling, nextDue, receive, add, tick };
}

/**
 * While a question waits, `refresh` (a read of the whole order) runs on a slow poll in case the
 * socket dropped the answer; the moment a deadline passes, the server is asked what stands (its
 * clock settles the question), and asked again often until it says.
 */
export function useAskPolls(
  { waiting, settling, nextDue, tick }: OrderAsks,
  refresh: () => void,
): void {
  useEffect(() => {
    if (!waiting) return;
    const poll = setInterval(refresh, settling ? POLL_SETTLING_MS : POLL_WAITING_MS);
    const atDeadline =
      nextDue === null
        ? null
        : setTimeout(
            () => {
              tick();
              refresh();
            },
            Math.max(0, nextDue - Date.now()) + 250,
          );
    return () => {
      clearInterval(poll);
      if (atDeadline !== null) clearTimeout(atDeadline);
    };
  }, [waiting, settling, nextDue, refresh, tick]);
}
