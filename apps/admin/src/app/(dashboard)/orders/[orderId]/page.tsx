'use client';

import { room } from '@bazar/api-client';
import {
  type SubstitutionAnswer,
  ORDER_STATUS,
  ORDER_STATUS_TRANSITIONS,
  PAYMENT_METHOD,
  dueAtDoor,
  isTerminalOrderStatus,
  type OrderStatus,
} from '@bazar/constants';
import {
  PAYMENT_METHOD_TEXT,
  PAYMENT_STATUS_TEXT,
  SUBSTITUTION_ANSWER_TEXT,
  UNIT_LABEL,
  askCountdown,
  isAskOpen,
  receiveOrder,
  slotLabel,
  tr,
  upsertSubstitutionAsk,
} from '@bazar/storefront';
import {
  WS_EVENT,
  type AutomationDecisionDto,
  type CourierDto,
  type OrderDto,
  type OrderTrackingDto,
  type RegularDto,
} from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import { formatUzPhone } from '@bazar/utils/phone';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  COURIER_LABEL,
  DELIVERY_LABEL,
  ORDER_ACTION,
  ORDER_LABEL,
  SUBSTITUTION_DESK,
  VEHICLE_LABEL,
  ago,
  deskDate,
  deskTime,
  when,
} from '@/features/labels';
import { HUMAN_LABEL, VERDICT_LABEL, describeReason } from '@/features/automation';
import { api, apiErrorText } from '@/lib/api';

/**
 * Moves the desk may make by hand; courier steps stay with the courier app. REFUNDED is not one of
 * them: setting the status moves no money, and a «Вернуть деньги» that only relabels the order would
 * tell the customer a refund happened when it did not. Refunds go through payments. Delivered is
 * not a status either: it is the trip's handover, which books the courier's pay and the money taken
 * at the door (`HANDED_OVER_FROM` below).
 */
const MANUAL: readonly OrderStatus[] = [ORDER_STATUS.CANCELLED, ORDER_STATUS.FAILED];

/** What each manual move does, asked before it is made: none of them can be taken back here. */
const MANUAL_CONFIRM: Partial<Record<OrderStatus, string>> = {
  CANCELLED: 'Отменить заказ? Покупатель увидит причину.',
  FAILED: 'Отметить заказ как не доставленный? Заказ закроется, покупатель увидит причину.',
};

/**
 * Where the desk may mark the handover for its courier (the app died at the door): the goods have
 * left the stall. Before that there is nothing to hand over yet.
 */
const HANDED_OVER_FROM: readonly OrderStatus[] = [
  ORDER_STATUS.PICKED_UP,
  ORDER_STATUS.IN_DELIVERY,
  ORDER_STATUS.COURIER_ARRIVED,
];

/** Asked before the desk marks the handover: what the courier should have taken at the door. */
function handoverQuestion(order: OrderDto): string {
  const due = dueAtDoor({
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    total: order.totals.total.amount,
  });
  const money =
    due === null
      ? 'Получать у двери было нечего.'
      : due.method === PAYMENT_METHOD.CARD
        ? `Курьер получил ${formatMoney(due.amount, order.totals.total.currency)} картой.`
        : `Курьер получил ${formatMoney(due.amount, order.totals.total.currency)} наличными — они запишутся на него.`;
  return `Отметить заказ доставленным за курьера? ${money} Заказ закроется, курьеру начислится оплата.`;
}

/**
 * Why the courier was taken off: the API wants at least three letters, so a shorter note (or none)
 * goes out as the desk's plain default rather than as a refusal.
 */
const RELEASE_REASON_MIN = 3;
const RELEASE_REASON_DEFAULT = 'Снят диспетчером';
const releaseReasonOf = (typed: string) =>
  typed.trim().length >= RELEASE_REASON_MIN ? typed.trim() : RELEASE_REASON_DEFAULT;

export default function OrderPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [tracking, setTracking] = useState<OrderTrackingDto | null>(null);
  const [decision, setDecision] = useState<AutomationDecisionDto | null>(null);
  const [couriers, setCouriers] = useState<CourierDto[]>([]);
  const [courierId, setCourierId] = useState('');
  const [reason, setReason] = useState('');
  /** Why the courier is taken off: for the courier and the log, not the customer's cancel reason. */
  const [releaseReason, setReleaseReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A status event, a payment event and the desk's own action may each start a read; only the
  // newest may write, or an older answer landing late would show a status the order has left.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    const [fetched, live, decided] = await Promise.all([
      api().orders.get(orderId),
      api()
        .tracking.order(orderId)
        .catch(() => null),
      // The autopilot's view of this order, when it had one (off writes nothing).
      api()
        .automation.decisions({ orderId, limit: 1 })
        .then((rows) => rows[0] ?? null)
        .catch(() => null),
    ]);
    if (ticket !== latest.current) return;
    // Questions arrive on this browser's clock, and an answer the socket brought meanwhile stays.
    setOrder((current) => receiveOrder(current?.id === fetched.id ? current : null, fetched));
    setTracking(live);
    setDecision(decided);
  }, [orderId]);

  useEffect(() => {
    load().catch((cause: unknown) => setError(describe(cause)));
    api()
      .couriers.list({ pageSize: 100 })
      .then((page) => setCouriers(page.items))
      .catch(() => undefined);
  }, [load]);

  useEffect(() => {
    const realtime = api().realtime;
    // A reload the socket asked for: a failure says so instead of becoming an unhandled rejection.
    const reload = () => {
      load().catch((cause: unknown) => setError(describe(cause)));
    };
    void realtime.connect();
    realtime.join(room.order(orderId));
    const offStatus = realtime.on(WS_EVENT.ORDER_STATUS_CHANGED, (event) => {
      if (event.orderId === orderId) reload();
    });
    const offPayment = realtime.on(WS_EVENT.ORDER_PAYMENT_UPDATED, (event) => {
      if (event.orderId === orderId) reload();
    });
    // A courier's question about a missing line, or its answer: shown at once (on this browser's
    // clock), then the order is read again for the lines and the bill the answer changed.
    const offSubstitution = realtime.on(WS_EVENT.ORDER_SUBSTITUTION, (event) => {
      if (event.orderId !== orderId) return;
      setOrder((current) =>
        current
          ? { ...current, substitutionAsks: upsertSubstitutionAsk(current.substitutionAsks, event) }
          : current,
      );
      reload();
    });
    // Whatever happened while the socket was down was not replayed.
    const offReconnect = realtime.onReconnect(reload);
    const offLocation = realtime.on(WS_EVENT.COURIER_LOCATION, (event) => {
      if (event.orderId !== orderId) return;
      setTracking((current) =>
        current ? { ...current, courierPoint: event.point, courierUpdatedAt: event.at } : current,
      );
    });
    return () => {
      offStatus();
      offPayment();
      offSubstitution();
      offReconnect();
      offLocation();
      realtime.leave(room.order(orderId));
    };
  }, [orderId, load]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  if (!order) {
    return <p className="text-ink-muted">{error ?? 'Загружаем…'}</p>;
  }

  const label = ORDER_LABEL[order.status];
  const terminal = isTerminalOrderStatus(order.status);
  const delivery = order.delivery;
  const legal = ORDER_STATUS_TRANSITIONS[order.status].filter((status) => MANUAL.includes(status));
  const courier = tracking?.courier ?? null;
  const online = couriers.filter((c) => c.status === 'ONLINE' || c.status === 'BUSY');

  return (
    <div className="max-w-5xl">
      <Link href="/orders" className="text-sm text-ink-muted hover:text-ink">
        ← Все заказы
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {/* Read out over the phone: lining figures, «01» never «o1». */}
        <h1 className="font-display text-headline font-extrabold lining-nums tabular-nums">
          {order.number}
        </h1>
        {/* On the ground the paper tones vanish: the stamp is pressed in ochre as text. */}
        <span className="badge text-[var(--ochre-light)]">{label.text}</span>
        <span className="text-sm text-ink-muted">{when(order.placedAt)}</span>
      </div>

      {error ? (
        <p className="mt-3 rounded-control bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_360px]">
        <div className="flex flex-col gap-4">
          <section className="card p-4">
            <h2 className="font-display text-lead font-bold">Кто и куда</h2>
            <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[10rem_1fr] sm:gap-y-2">
              <dt className="text-ink-muted">Клиент</dt>
              <dd className="tabular-nums">
                {order.customer?.firstName ? `${order.customer.firstName} · ` : ''}
                {order.customer?.phone ? (
                  <a
                    href={`tel:${order.customer.phone}`}
                    className="underline-offset-2 hover:underline"
                  >
                    {formatUzPhone(order.customer.phone)}
                  </a>
                ) : (
                  '—'
                )}
              </dd>
              <dt className="text-ink-muted">Адрес</dt>
              <dd>
                {order.address.formatted}
                {order.address.point ? (
                  <span className="ml-2 tabular-nums text-ink-faint">
                    {order.address.point.lat.toFixed(4)}, {order.address.point.lng.toFixed(4)}
                  </span>
                ) : null}
              </dd>
              <dt className="text-ink-muted">Точка</dt>
              <dd>{tr(order.store.name, 'ru')}</dd>
              {order.scheduledFor ? (
                <>
                  <dt className="text-ink-muted">Окно доставки</dt>
                  <dd className="font-medium">{slotLabel(order.scheduledFor)}</dd>
                </>
              ) : null}
              <dt className="text-ink-muted">Оплата</dt>
              <dd>
                {PAYMENT_METHOD_TEXT[order.paymentMethod].title} ·{' '}
                {PAYMENT_STATUS_TEXT[order.paymentStatus].toLowerCase()}
              </dd>
              {order.comment ? (
                <>
                  <dt className="text-ink-muted">Курьеру</dt>
                  <dd className="whitespace-pre-line">{order.comment}</dd>
                </>
              ) : null}
              {order.vendorComment ? (
                <>
                  <dt className="text-ink-muted">Продавцу</dt>
                  <dd className="whitespace-pre-line">{order.vendorComment}</dd>
                </>
              ) : null}
              <dt className="text-ink-muted">Если нет товара</dt>
              <dd>{SUBSTITUTION_DESK[order.substitutionPolicy] ?? order.substitutionPolicy}</dd>
            </dl>
          </section>

          <Regular orderId={order.id} />

          <section className="card p-4">
            <h2 className="font-display text-lead font-bold">Состав</h2>
            <ul className="mt-2 divide-y divide-line text-sm">
              {order.items.map((item) => (
                <li key={item.id} className="flex justify-between gap-3 py-2">
                  <span>
                    {tr(item.name, 'ru')}{' '}
                    <span className="tabular-nums text-ink-muted">
                      {item.actualQuantity === 0
                        ? `нет у продавца (заказано ${item.quantity} ${UNIT_LABEL[item.unit]})`
                        : `× ${item.actualQuantity ?? item.quantity} ${UNIT_LABEL[item.unit]}`}
                    </span>
                    {/* The customer's wish for the line: what the stall was asked to do. */}
                    {item.comment ? (
                      <span className="mt-0.5 block text-xs font-semibold text-brand-700">
                        «{item.comment}»
                      </span>
                    ) : null}
                  </span>
                  <span className="whitespace-nowrap tabular-nums">
                    {formatMoney((item.actualTotal ?? item.total).amount)}
                  </span>
                </li>
              ))}
            </ul>
            <dl className="mt-2 grid grid-cols-[1fr_auto] gap-y-1 border-t border-line pt-2 text-sm">
              <dt className="text-ink-muted">Товары</dt>
              <dd className="tabular-nums">{formatMoney(order.totals.subtotal.amount)}</dd>
              <dt className="text-ink-muted">Доставка</dt>
              <dd className="tabular-nums">{formatMoney(order.totals.deliveryFee.amount)}</dd>
              <dt className="text-ink-muted">Сервисный сбор</dt>
              <dd className="tabular-nums">{formatMoney(order.totals.serviceFee.amount)}</dd>
              <dt className="font-bold">Итого</dt>
              <dd className="font-bold tabular-nums">{formatMoney(order.totals.total.amount)}</dd>
              {order.billLimit !== null ? (
                // What the customer agreed the bill may come to once weighed goods come out heavier.
                <>
                  <dt className="text-ink-muted">Покупатель согласен до</dt>
                  <dd className="tabular-nums text-ink-muted">
                    {formatMoney(order.billLimit.amount)}
                  </dd>
                </>
              ) : null}
            </dl>
          </section>

          {order.substitutionAsks.length > 0 ? (
            <Substitutions
              order={order}
              busy={busy}
              onAnswer={(askId, answer) =>
                void run(async () => {
                  const ask = await api().orders.answerSubstitution(order.id, askId, answer);
                  setOrder((current) =>
                    current
                      ? {
                          ...current,
                          substitutionAsks: upsertSubstitutionAsk(current.substitutionAsks, ask),
                        }
                      : current,
                  );
                })
              }
            />
          ) : null}

          <section className="card p-4">
            <h2 className="font-display text-lead font-bold">История</h2>
            <ol className="mt-2 text-sm">
              {order.statusHistory.length === 0 ? (
                // An order placed before the journal kept its steps: at least when it came in.
                <li className="flex gap-3 py-1">
                  <span className="w-32 shrink-0 tabular-nums text-ink-muted">
                    {when(order.placedAt)}
                  </span>
                  <span>
                    Оформлен
                    <span className="text-ink-muted">
                      {' '}
                      — шаги до журнала статусов не сохранились
                    </span>
                  </span>
                </li>
              ) : null}
              {order.statusHistory.map((entry, index) => (
                <li key={`${entry.status}-${index}`} className="flex gap-3 py-1">
                  <span className="w-32 shrink-0 tabular-nums text-ink-muted">
                    {when(entry.at)}
                  </span>
                  <span>
                    {ORDER_LABEL[entry.status].text}
                    {entry.comment ? (
                      <span className="text-ink-muted"> — {entry.comment}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        {/* On a phone the desk's actions come first: they are what the page is opened for. */}
        <aside className="order-first flex flex-col gap-4 lg:order-none">
          <section className="card p-4">
            <h2 className="font-display text-lead font-bold">Курьер</h2>
            {courier ? (
              <div className="mt-2 text-sm">
                <div className="font-medium">
                  {courier.firstName} · ★ {courier.rating.toFixed(1)} ·{' '}
                  {VEHICLE_LABEL[courier.vehicleType] ?? courier.vehicleType}
                </div>
                <div className="text-ink-muted">
                  {delivery ? DELIVERY_LABEL[delivery.status] : ''}
                  {tracking?.courierPoint
                    ? ` · ${tracking.courierPoint.lat.toFixed(4)}, ${tracking.courierPoint.lng.toFixed(4)} · ${ago(tracking.courierUpdatedAt)}`
                    : ' · позиции нет'}
                </div>
                {tracking?.etaAt ? (
                  <div className="text-ink-muted">ETA {when(tracking.etaAt)}</div>
                ) : null}
                {delivery && !terminal ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <input
                      className="field"
                      placeholder="Почему снимаем (для курьера и журнала)"
                      aria-label="Почему снимаем курьера"
                      maxLength={200}
                      value={releaseReason}
                      onChange={(event) => setReleaseReason(event.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-danger w-full"
                      disabled={busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Снять курьера ${courier.firstName} с заказа? Заказ вернётся в поиск курьера.`,
                          )
                        ) {
                          return;
                        }
                        void run(async () => {
                          await api().delivery.release(delivery.id, releaseReasonOf(releaseReason));
                          setReleaseReason('');
                        });
                      }}
                    >
                      Снять курьера
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="mt-2 text-sm text-ink-muted">
                {terminal
                  ? 'Курьер больше не нужен.'
                  : delivery
                    ? 'Не назначен.'
                    : 'Доставка ещё не открыта.'}
              </p>
            )}

            {delivery && !delivery.courierId && !terminal ? (
              <div className="mt-3 flex flex-col gap-2">
                <select
                  className="field"
                  value={courierId}
                  onChange={(event) => setCourierId(event.target.value)}
                >
                  <option value="">Выбрать курьера…</option>
                  {online.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.firstName} · {COURIER_LABEL[c.status].text} · {ago(c.lastLocationAt)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !courierId}
                  onClick={() => void run(() => api().delivery.assign(delivery.id, courierId))}
                >
                  Назначить
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => void run(() => api().delivery.restartSearch(delivery.id))}
                >
                  Искать заново
                </button>
              </div>
            ) : null}
          </section>

          <section className="card p-4">
            <h2 className="font-display text-lead font-bold">Статус</h2>
            {decision ? (
              <Autopilot decision={decision} pending={order.status === ORDER_STATUS.PENDING} />
            ) : null}
            <div className="mt-2 flex flex-col gap-2">
              {order.status === ORDER_STATUS.PENDING ? (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => void run(() => api().orders.confirm(order.id))}
                >
                  Подтвердить
                </button>
              ) : null}
              {/* The handover is the trip's: only with its courier on it, once the goods left. */}
              {delivery?.courierId && HANDED_OVER_FROM.includes(order.status) ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm(handoverQuestion(order))) return;
                    void run(() => api().delivery.completeByDesk(delivery.id));
                  }}
                >
                  {ORDER_ACTION[ORDER_STATUS.DELIVERED] ?? 'Отметить доставленным'}
                </button>
              ) : null}
              {legal.length > 0 ? (
                <>
                  <input
                    className="field"
                    placeholder="Причина (видна клиенту)"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                  {reason.trim().length < 3 ? (
                    <p className="text-xs text-ink-muted">
                      Отмена и «не доставлен» — с причиной: её увидит клиент.
                    </p>
                  ) : null}
                  {legal.map((status) => (
                    <button
                      key={status}
                      type="button"
                      className="btn-danger"
                      disabled={busy || reason.trim().length < 3}
                      onClick={() => {
                        const question = MANUAL_CONFIRM[status];
                        if (question && !window.confirm(question)) return;
                        void run(() =>
                          status === ORDER_STATUS.CANCELLED
                            ? api().orders.cancel(order.id, { reason: reason.trim() })
                            : api().orders.changeStatus(order.id, {
                                status,
                                ...(reason.trim() ? { comment: reason.trim() } : {}),
                              }),
                        );
                      }}
                    >
                      {ORDER_ACTION[status] ?? ORDER_LABEL[status].text}
                    </button>
                  ))}
                </>
              ) : null}
              {terminal && legal.length === 0 ? (
                <p className="text-sm text-ink-muted">Заказ закрыт.</p>
              ) : null}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

/** Who settled it. */
const ANSWERED_BY: Record<string, string> = {
  customer: 'покупатель',
  desk: 'оператор',
  timeout: 'время вышло',
};

/**
 * The courier's questions about lines the stall did not have («Позвонить мне» without the call).
 * While one is open, the desk may answer for a customer who phoned in instead.
 */
function Substitutions({
  order,
  busy,
  onAnswer,
}: {
  order: OrderDto;
  busy: boolean;
  onAnswer: (askId: string, answer: SubstitutionAnswer) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  // Deadlines are already on this browser's clock (receiveAsk where they came in), and a question
  // is open only while the courier is still at the stall: the server takes no answer after that.
  const open = order.substitutionAsks.some((ask) => isAskOpen(ask, order.status, now));
  useEffect(() => {
    if (!open) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [open]);

  return (
    <section className="card p-4">
      <h2 className="font-display text-lead font-bold">Вопросы о замене</h2>
      <ul className="mt-2 divide-y divide-line text-sm">
        {order.substitutionAsks.map((ask) => {
          const item = order.items.find((line) => line.id === ask.orderItemId);
          const settled = ask.answer ?? (isAskOpen(ask, order.status, now) ? null : ask.fallback);
          return (
            <li key={ask.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-semibold">{item ? tr(item.name, 'ru') : 'Позиция'}</span>{' '}
                <span className="text-ink-muted">
                  {settled === null
                    ? `ждём ответ · ${askCountdown(ask.dueAt, now)} · иначе: ${SUBSTITUTION_ANSWER_TEXT[ask.fallback]}`
                    : `${SUBSTITUTION_ANSWER_TEXT[settled]} · ${ANSWERED_BY[ask.answeredBy ?? 'timeout'] ?? ask.answeredBy}${ask.answeredAt ? `, ${deskTime(ask.answeredAt)}` : ''}`}
                </span>
              </span>
              {settled === null ? (
                <span className="flex gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => onAnswer(ask.id, 'REPLACE')}
                  >
                    Заменить похожим
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => onAnswer(ask.id, 'REMOVE')}
                  >
                    Убрать
                  </button>
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Why the order confirmed itself, or why it is waiting for a person — before they decide. The
 * deadline only means something while the order still waits: once the customer or the clock
 * cancelled it, or anyone moved it on, «срок прошёл» would be noise.
 */
function Autopilot({ decision, pending }: { decision: AutomationDecisionDto; pending: boolean }) {
  return (
    <div className="mt-2 rounded-control bg-[var(--kraft)] px-3 py-2 text-sm">
      <span className="font-bold">
        Автопилот{decision.mode === 'shadow' ? ' (тень)' : ''}: {VERDICT_LABEL[decision.verdict]}
      </span>
      {decision.reasons.length > 0 ? (
        <ul className="mt-1 list-inside list-disc">
          {decision.reasons.map((reason) => (
            <li key={reason.code}>{describeReason(reason)}</li>
          ))}
        </ul>
      ) : null}
      {pending && decision.dueAt && !decision.humanVerdict ? (
        <span className={`mt-1 block ${decision.escalatedAt ? 'text-danger' : 'text-ink-muted'}`}>
          Ответить до {deskTime(decision.dueAt)}
          {decision.escalatedAt ? ' — срок прошёл' : ''}
        </span>
      ) : null}
      {decision.humanVerdict ? (
        <span className="mt-1 block text-ink-muted">
          Диспетчер {HUMAN_LABEL[decision.humanVerdict]}
        </span>
      ) : null}
    </div>
  );
}

const describe = (error: unknown): string => apiErrorText(error, 'Что-то пошло не так');

/**
 * «Свой покупатель»: the stall's memory of this customer, kept by the desk — how often they came
 * back to this stall, what they take, what they asked for, and the stall's own note about them
 * («кость отдельно»). The customer never sees the note.
 */
function Regular({ orderId }: { orderId: string }) {
  const [regular, setRegular] = useState<RegularDto | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api()
      .regulars.ofOrder(orderId)
      .then((value) => {
        if (alive) setRegular(value);
      })
      // The memory is a help, not the order: without it the card stays away.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [orderId]);

  if (regular === null) return null;
  const back = regular.previousOrders > 0;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      setRegular(await api().regulars.setNote(orderId, { note: draft.trim() }));
      setEditing(false);
    } catch (cause) {
      setError(apiErrorText(cause, 'Заметка не сохранилась — попробуйте ещё раз'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`card p-4 ${back ? 'border-2 border-saffron-500' : ''}`}>
      <h2 className="font-display text-lead font-bold">
        {back
          ? `Свой покупатель · ${regular.previousOrders + 1}-й заказ у этого прилавка`
          : 'Новый покупатель у этого прилавка'}
      </h2>
      <div className="mt-1 text-sm">
        {back && regular.since ? <p>Покупает здесь с {deskDate(regular.since)}</p> : null}
        {regular.usual.length > 0 ? (
          <p>Обычно берёт: {regular.usual.map((item) => tr(item.name, 'ru')).join(', ')}</p>
        ) : null}
        {regular.wishes.length > 0 ? (
          <p>Пожелания в прошлых заказах: {regular.wishes.map((wish) => `«${wish}»`).join(', ')}</p>
        ) : null}
      </div>
      {editing ? (
        <div className="mt-2 flex flex-col gap-2">
          <label className="block text-sm">
            <span className="eyebrow">Заметка прилавка о покупателе</span>
            <textarea
              className="field mt-1"
              rows={2}
              maxLength={200}
              placeholder="Кость отдельно, любит постное"
              value={draft}
              disabled={saving}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <p className="text-xs text-ink-muted">
            Покупатель её не видит. Пустая заметка — забыть. До 200 знаков.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-primary"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? 'Сохраняем…' : 'Запомнить'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={saving}
              onClick={() => setEditing(false)}
            >
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex items-center gap-3 text-sm">
          <p className={`flex-1 ${regular.note ? 'italic' : 'text-ink-muted'}`}>
            {regular.note
              ? `Заметка: «${regular.note}»`
              : 'Запомните, что он любит, — заметка появится в его следующих заказах здесь'}
          </p>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setDraft(regular.note ?? '');
              setError(null);
              setEditing(true);
            }}
          >
            {regular.note ? 'Изменить' : 'Заметка'}
          </button>
        </div>
      )}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
