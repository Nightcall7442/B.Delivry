'use client';

import {
  AUTOMATION,
  AUTOMATION_MODE,
  PAYMENT_METHOD,
  PERMISSION,
  REVIEW_FALLBACK,
  SENSORS,
  type AutomationMode,
  type PaymentMethod,
} from '@bazar/constants';
import type {
  AutomationDecisionDto,
  AutomationPolicyDto,
  AutomationStatsDto,
  OrderConfirmPolicy,
  SensorsPolicy,
} from '@bazar/types';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { useAuth } from '@/features/auth';
import {
  HUMAN_LABEL,
  MODE_LABEL,
  VERDICT_LABEL,
  describeReason,
  reasonTitle,
} from '@/features/automation';
import { api } from '@/lib/api';

const METHOD_LABEL: Record<PaymentMethod, string> = {
  CASH: 'Наличные',
  CARD: 'Карта',
  ONLINE: 'Онлайн',
  BALANCE: 'Баланс',
  INVOICE: 'Счёт (B2B)',
};

const percent = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);
const minutes = (seconds: number | null) =>
  seconds === null ? '—' : seconds < 60 ? `${seconds} с` : `${Math.round(seconds / 60)} мин`;
/** Sum on screen, tiyin on the wire. */
const toSum = (minor: number | null) => (minor === null ? '' : String(Math.round(minor / 100)));
const fromSum = (text: string) => (text.trim() === '' ? null : Math.round(Number(text) * 100));

/**
 * The desk's autopilot. The rules for which orders confirm themselves, the record of how often the
 * machine agreed with the people who confirmed by hand, and the latest decisions with their reasons.
 * The way in is shadow: watch the agreement grow, then switch to live.
 */
export default function AutomationPage() {
  const { user } = useAuth();
  const canEdit = user?.permissions.includes(PERMISSION.SETTINGS_WRITE) ?? false;
  const [policy, setPolicy] = useState<AutomationPolicyDto | null>(null);
  const [draft, setDraft] = useState<OrderConfirmPolicy | null>(null);
  const [stats, setStats] = useState<AutomationStatsDto | null>(null);
  const [decisions, setDecisions] = useState<AutomationDecisionDto[]>([]);
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [current, record, latest] = await Promise.all([
      api().automation.policy(),
      api().automation.stats(days),
      api().automation.decisions({ limit: 50 }),
    ]);
    setPolicy(current);
    setDraft((before) => before ?? current.orderConfirm);
    setStats(record);
    setDecisions(latest);
  }, [days]);

  useEffect(() => {
    load().catch(() => setNote('Не удалось загрузить автопилот'));
  }, [load]);

  const change = <K extends keyof OrderConfirmPolicy>(key: K, value: OrderConfirmPolicy[K]) =>
    setDraft((before) => (before === null ? before : { ...before, [key]: value }));

  const save = async (next: OrderConfirmPolicy) => {
    setBusy(true);
    setNote(null);
    try {
      const saved = await api().automation.updatePolicy({ orderConfirm: next });
      setPolicy(saved);
      setDraft(saved.orderConfirm);
      setNote(
        `Сохранено, версия ${saved.version}. Действует на новые заказы в течение пяти минут.`,
      );
    } catch {
      setNote('Не сохранилось — проверьте значения и права');
    } finally {
      setBusy(false);
    }
  };

  const goLive = (mode: AutomationMode) => {
    if (!draft) return;
    if (
      mode === AUTOMATION_MODE.LIVE &&
      stats?.readyForLive !== true &&
      !window.confirm(
        'Автопилот ещё не набрал достаточно проверенных решений. Всё равно включить боевой режим?',
      )
    ) {
      return;
    }
    const next = { ...draft, mode };
    setDraft(next);
    void save(next);
  };

  const dirty =
    policy !== null &&
    draft !== null &&
    JSON.stringify(policy.orderConfirm) !== JSON.stringify(draft);

  return (
    <div>
      <h1 className="font-display text-headline font-extrabold">Автопилот</h1>
      <p className="mt-2 text-lead">
        Обычные заказы подтверждаются сами — человек видит только исключения, с причинами.
      </p>
      {note ? <p className="mt-2 text-sm text-[var(--ochre-light)]">{note}</p> : null}

      {/* Mode first: it is the one decision that changes what happens to the next order. */}
      <div className="mt-4 grid gap-3 md:grid-cols-3">
        {Object.values(AUTOMATION_MODE).map((mode) => {
          const active = draft?.mode === mode;
          return (
            <button
              key={mode}
              type="button"
              className={`card p-4 text-left ${active ? 'ring-2 ring-brand-500' : ''}`}
              disabled={!canEdit || busy || !draft || active}
              onClick={() => goLive(mode)}
            >
              <span className="block font-bold">
                {MODE_LABEL[mode].title}
                {active ? <span className="badge badge-ok ml-2">сейчас</span> : null}
              </span>
              <span className="mt-1 block text-sm text-ink-muted">{MODE_LABEL[mode].text}</span>
            </button>
          );
        })}
      </div>

      <Record stats={stats} days={days} setDays={setDays} />

      <h2 className="font-display mt-6 text-title font-bold text-[var(--cream)]">Правила</h2>
      {draft ? (
        <div className="card mt-3 grid gap-4 p-4 sm:grid-cols-2">
          <label className="block">
            <span className="eyebrow">Лимит суммы заказа, сум</span>
            <input
              className="field mt-1"
              inputMode="numeric"
              placeholder="без лимита"
              disabled={!canEdit}
              value={toSum(draft.maxTotal)}
              onChange={(e) => change('maxTotal', fromSum(e.target.value.replace(/\D/g, '')))}
            />
          </label>
          <label className="block">
            <span className="eyebrow">Больше позиций — к человеку</span>
            <input
              className="field mt-1"
              inputMode="numeric"
              placeholder="без лимита"
              disabled={!canEdit}
              value={draft.maxItems ?? ''}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '');
                change('maxItems', digits === '' ? null : Number(digits));
              }}
            />
          </label>
          <label className="block">
            <span className="eyebrow">Доверять после доставленных заказов</span>
            <input
              className="field mt-1"
              type="number"
              min={0}
              max={100}
              disabled={!canEdit}
              value={draft.minDeliveredOrders}
              onChange={(e) => change('minDeliveredOrders', Math.max(0, Number(e.target.value)))}
            />
          </label>
          <label className="block">
            <span className="eyebrow">
              Допустимо проблем за {AUTOMATION.PROBLEM_WINDOW_DAYS} дней
            </span>
            <input
              className="field mt-1"
              type="number"
              min={0}
              max={100}
              disabled={!canEdit}
              value={draft.maxRecentProblems}
              onChange={(e) => change('maxRecentProblems', Math.max(0, Number(e.target.value)))}
            />
            <span className="mt-1 block text-xs text-ink-muted">
              Проблема — заказ не доставлен или отменён уже после подтверждения.
            </span>
          </label>
          <fieldset className="sm:col-span-2">
            <legend className="eyebrow">Способы оплаты, которые автопилот может подтвердить</legend>
            <div className="mt-2 flex flex-wrap gap-4">
              {Object.values(PAYMENT_METHOD).map((method) => (
                <label key={method} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={draft.methods.includes(method)}
                    onChange={(e) =>
                      change(
                        'methods',
                        e.target.checked
                          ? [...draft.methods, method]
                          : draft.methods.filter((m) => m !== method),
                      )
                    }
                  />
                  {METHOD_LABEL[method]}
                </label>
              ))}
            </div>
            <span className="mt-1 block text-xs text-ink-muted">
              Онлайн-заказ в любом случае ждёт, пока деньги поступят.
            </span>
          </fieldset>
          <label className="block">
            <span className="eyebrow">Срок ответа диспетчера, минут</span>
            <input
              className="field mt-1"
              inputMode="numeric"
              placeholder="без срока"
              disabled={!canEdit}
              value={draft.reviewMinutes ?? ''}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '');
                change(
                  'reviewMinutes',
                  digits === ''
                    ? null
                    : Math.min(AUTOMATION.REVIEW_MINUTES_MAX, Math.max(1, Number(digits))),
                );
              }}
            />
          </label>
          <label className="block">
            <span className="eyebrow">Если никто не ответил вовремя</span>
            <select
              className="field mt-1"
              disabled={!canEdit}
              value={draft.fallback}
              onChange={(e) => change('fallback', e.target.value as OrderConfirmPolicy['fallback'])}
            >
              <option value={REVIEW_FALLBACK.ESCALATE}>Поднять тревогу у всех диспетчеров</option>
              <option value={REVIEW_FALLBACK.CANCEL}>
                Отменить и честно сказать покупателю (деньги вернутся)
              </option>
            </select>
          </label>
          {canEdit ? (
            <div className="flex items-center gap-3 sm:col-span-2">
              <button
                type="button"
                className="btn-primary"
                disabled={!dirty || busy}
                onClick={() => draft && void save(draft)}
              >
                Сохранить правила
              </button>
              {dirty ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => policy && setDraft(policy.orderConfirm)}
                >
                  Отменить изменения
                </button>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-ink-muted sm:col-span-2">
              Правила меняет администратор; вы видите, по каким правилам работает автопилот.
            </p>
          )}
        </div>
      ) : (
        <p className="mt-3 text-sm text-ink-muted">Загружаем…</p>
      )}

      {policy ? (
        <Sensors
          key={policy.version}
          policy={policy.sensors}
          stats={stats}
          canEdit={canEdit}
          onSaved={(saved, text) => {
            setPolicy(saved);
            setNote(text);
          }}
        />
      ) : null}

      <h2 className="font-display mt-6 text-title font-bold text-[var(--cream)]">
        Последние решения
      </h2>
      <div className="card mt-3 divide-y divide-line">
        {decisions.length === 0 ? (
          <p className="p-4 text-sm text-ink-muted">Пока нет решений.</p>
        ) : (
          decisions.map((decision) => <DecisionRow key={decision.id} decision={decision} />)
        )}
      </div>
    </div>
  );
}

/**
 * The courier as the desk's eyes: what their weighing report does by itself, and how much of
 * «Покажите товар» it already takes off the desk.
 */
function Sensors({
  policy,
  stats,
  canEdit,
  onSaved,
}: {
  policy: SensorsPolicy;
  stats: AutomationStatsDto | null;
  canEdit: boolean;
  onSaved: (saved: AutomationPolicyDto, note: string) => void;
}) {
  const [draft, setDraft] = useState(policy);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(policy);
  const digits = (text: string, min: number, max: number) => {
    const only = text.replace(/\D/g, '');
    return only === '' ? null : Math.min(max, Math.max(min, Number(only)));
  };
  const save = async () => {
    setBusy(true);
    try {
      const saved = await api().automation.updatePolicy({ sensors: draft });
      onSaved(saved, `Сохранено, версия ${saved.version}.`);
    } catch {
      onSaved(await api().automation.policy(), 'Не сохранилось — проверьте значения и права');
    } finally {
      setBusy(false);
    }
  };

  const answered = stats?.sensors.looksAnswered;
  const total = answered ? answered.desk + answered.scale + answered.courier : 0;
  const withoutDesk = answered && total > 0 ? (answered.scale + answered.courier) / total : null;

  return (
    <>
      <h2 className="font-display mt-6 text-title font-bold text-[var(--cream)]">
        Курьер — глаза на базаре
      </h2>
      <p className="mt-1 text-sm text-[var(--cream-muted)]">
        Курьер всё равно стоит у прилавка, взвешивает и фотографирует. Это работает само:
        закончилось — снимаем с продажи, есть свежее фото — отвечаем покупателю.
      </p>
      {stats ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          {(
            [
              [
                '«Покажите товар» без диспетчера',
                percent(withoutDesk),
                answered
                  ? `весы ${answered.scale}, курьер ${answered.courier}, диспетчер ${answered.desk}`
                  : '',
              ],
              ['Остались без ответа', String(stats.sensors.looksLapsed), 'запрос истёк'],
              ['Сейчас снято с продажи', String(stats.sensors.hiddenNow), 'по отчёту курьера'],
            ] as const
          ).map(([title, value, caption]) => (
            <div key={title} className="card p-4">
              <span className="eyebrow">{title}</span>
              <span className="font-display block text-headline font-extrabold">{value}</span>
              <span className="block text-xs text-ink-muted">{caption}</span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="card mt-3 grid gap-4 p-4 sm:grid-cols-2">
        <label className="block">
          <span className="eyebrow">Нет у продавца — снять с продажи на, часов</span>
          <input
            className="field mt-1"
            inputMode="numeric"
            placeholder="не снимать"
            disabled={!canEdit}
            value={draft.hideMissingHours ?? ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                hideMissingHours: digits(e.target.value, 1, SENSORS.HIDE_HOURS_MAX),
              })
            }
          />
          <span className="mt-1 block text-xs text-ink-muted">
            Потом товар вернётся сам. Включите его в прилавке раньше — останется включённым.
          </span>
        </label>
        <label className="block">
          <span className="eyebrow">
            Фото с весов отвечает на «Покажите товар», если свежее, минут
          </span>
          <input
            className="field mt-1"
            inputMode="numeric"
            placeholder="не отвечать"
            disabled={!canEdit}
            value={draft.scalePhotoMinutes ?? ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                scalePhotoMinutes: digits(e.target.value, 5, SENSORS.SCALE_PHOTO_MINUTES_MAX),
              })
            }
          />
          <span className="mt-1 block text-xs text-ink-muted">
            На странице товара фото подписано временем, когда его сняли.
          </span>
        </label>
        <label className="flex items-start gap-3 sm:col-span-2">
          <input
            type="checkbox"
            className="mt-1 h-5 w-5 shrink-0"
            disabled={!canEdit}
            checked={draft.courierLooks}
            onChange={(e) => setDraft({ ...draft, courierLooks: e.target.checked })}
          />
          <span>
            <span className="block font-bold">Курьер у прилавка отвечает на «Покажите товар»</span>
            <span className="block text-sm text-ink-muted">
              Пока курьер покупает на этом прилавке, он видит ожидающие просьбы и может
              сфотографировать товар сам.
            </span>
          </span>
        </label>
        {canEdit ? (
          <div className="flex items-center gap-3 sm:col-span-2">
            <button
              type="button"
              className="btn-primary"
              disabled={!dirty || busy}
              onClick={() => void save()}
            >
              Сохранить
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}

/** How far the machine can be trusted, in the numbers the switch to live should rest on. */
function Record({
  stats,
  days,
  setDays,
}: {
  stats: AutomationStatsDto | null;
  days: number;
  setDays: (days: number) => void;
}) {
  if (!stats) return null;
  const tiles: [string, string, string][] = [
    ['Подтвердил бы сам', percent(stats.coverage), 'из заказов, готовых к работе'],
    [
      'Согласие с диспетчером',
      percent(stats.precision),
      `проверено ${stats.checkedConfirms}, ошибок ${stats.falseConfirms}`,
    ],
    ['Лишние проверки', String(stats.needlessReviews), 'отправил человеку, а тот подтвердил'],
    ['Ответ диспетчера', minutes(stats.medianAnswerSeconds), 'медиана'],
    ['Просрочено', String(stats.escalated), 'не ответили в срок'],
  ];
  return (
    <>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <h2 className="font-display text-title font-bold text-[var(--cream)]">
          Насколько можно доверять
        </h2>
        <select
          className="field w-auto"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          {[1, 7, 30, 90].map((value) => (
            <option key={value} value={value}>
              {value === 1 ? 'за сутки' : `за ${value} дней`}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map(([title, value, caption]) => (
          <div key={title} className="card p-4">
            <span className="eyebrow">{title}</span>
            <span className="font-display block text-headline font-extrabold">{value}</span>
            <span className="block text-xs text-ink-muted">{caption}</span>
          </div>
        ))}
      </div>
      <p className="mt-3 text-sm">
        {stats.readyForLive
          ? 'Автопилот готов к боевому режиму: решения проверены и почти всегда совпадают с вашими.'
          : `К боевому режиму: нужно не меньше ${AUTOMATION.READY_MIN_CHECKED} проверенных решений «подтвердил бы» и согласие от ${Math.round(AUTOMATION.READY_MIN_PRECISION * 100)}%.`}
      </p>
      {stats.topReasons.length > 0 ? (
        <p className="mt-1 text-sm text-ink-muted">
          Чаще всего к человеку отправляет:{' '}
          {stats.topReasons
            .slice(0, 3)
            .map((reason) => `${reasonTitle(reason.code).toLowerCase()} (${reason.count})`)
            .join(', ')}
          .
        </p>
      ) : null}
    </>
  );
}

function DecisionRow({ decision }: { decision: AutomationDecisionDto }) {
  const disagreed = decision.verdict === 'confirm' && decision.humanVerdict === 'cancel';
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 p-3">
      <div>
        <Link href={`/orders/${decision.orderId}`} className="font-bold underline">
          {decision.orderNumber ?? 'Заказ'}
        </Link>{' '}
        <span className="text-sm">
          — {VERDICT_LABEL[decision.verdict]}
          {decision.mode === 'shadow' ? ' (тень)' : ''}
        </span>
        {decision.reasons.length > 0 ? (
          <ul className="mt-1 text-sm text-ink-muted">
            {decision.reasons.map((reason) => (
              <li key={reason.code}>{describeReason(reason)}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="text-right text-sm">
        {decision.humanVerdict ? (
          <span className={disagreed ? 'font-bold text-danger' : ''}>
            Диспетчер {HUMAN_LABEL[decision.humanVerdict]}
          </span>
        ) : (
          <span className="text-ink-muted">без решения человека</span>
        )}
        {decision.escalatedAt ? <span className="block text-danger">просрочен</span> : null}
        <span className="block text-ink-muted">
          {new Date(decision.createdAt).toLocaleString('ru-RU', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>
    </div>
  );
}
