'use client';

import {
  AUTOMATION,
  AUTOMATION_MODE,
  PAYMENT_METHOD,
  PERMISSION,
  REVIEW_FALLBACK,
  SENSORS,
  SUBSTITUTIONS,
  SUBSTITUTION_ANSWER,
  type AutomationMode,
  type PaymentMethod,
  type ReviewFallback,
  type SubstitutionAnswer,
} from '@bazar/constants';
import { isApiError } from '@bazar/api-client';
import { priceInputText, type InputResult } from '@bazar/storefront';
import type {
  AutomationDecisionDto,
  AutomationPolicyDto,
  AutomationStatsDto,
  OrderConfirmPolicy,
  SensorsPolicy,
  SubstitutionsPolicy,
} from '@bazar/types';
import type { ApiClient } from '@bazar/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useAuth } from '@/features/auth';
import {
  HUMAN_LABEL,
  MODE_LABEL,
  VERDICT_LABEL,
  describeReason,
  reasonTitle,
} from '@/features/automation';
import { when } from '@/features/labels';
import { PageNote } from '@/features/page-note';
import { api, apiErrorText } from '@/lib/api';
import { parseOptionalSum } from '@/lib/parse-optional-sum';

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

/** Lines above this the API refuses to set as a limit. */
const MAX_ITEMS_LIMIT = 500;

/**
 * A whole number as typed. The text is kept as it is while the desk types (no clamping under the
 * cursor); this runs on blur and on save. Empty is `null` — «без ограничения» — where the rule
 * allows it.
 */
function parseWhole(
  text: string,
  min: number,
  max: number,
  optional: boolean,
): InputResult<number | null> {
  const cleaned = text.replace(/[\s  ]/g, '');
  if (cleaned === '') {
    return optional ? { ok: true, value: null } : { ok: false, error: 'Впишите число' };
  }
  if (!/^\d+$/.test(cleaned)) return { ok: false, error: 'Целое число, без дробей' };
  const value = Number(cleaned);
  if (value < min || value > max) return { ok: false, error: `От ${min} до ${max}` };
  return { ok: true, value };
}

/** A sum in soum as typed («1 000 000», «12500,5») → tiyin; empty — no limit. */
const parseLimitSum = (text: string): InputResult<number | null> =>
  parseOptionalSum(text, {
    invalid: 'Сумма больше нуля, например 1 000 000 — или пусто: без лимита',
  });

/** The rules as the fields hold them: numbers stay text until they are checked. */
interface RulesForm {
  maxTotal: string;
  maxItems: string;
  minDeliveredOrders: string;
  maxRecentProblems: string;
  reviewMinutes: string;
  methods: PaymentMethod[];
  fallback: ReviewFallback;
}
type RulesField =
  'maxTotal' | 'maxItems' | 'minDeliveredOrders' | 'maxRecentProblems' | 'reviewMinutes';
type Errors<F extends string> = Partial<Record<F, string>>;

const RULE_CHECK: Record<RulesField, (text: string) => InputResult<number | null>> = {
  maxTotal: parseLimitSum,
  maxItems: (text) => parseWhole(text, 1, MAX_ITEMS_LIMIT, true),
  minDeliveredOrders: (text) => parseWhole(text, 0, 100, false),
  maxRecentProblems: (text) => parseWhole(text, 0, 100, false),
  reviewMinutes: (text) => parseWhole(text, 1, AUTOMATION.REVIEW_MINUTES_MAX, true),
};

const textOf = (value: number | null) => (value === null ? '' : String(value));

const rulesForm = (policy: OrderConfirmPolicy): RulesForm => ({
  maxTotal: policy.maxTotal === null ? '' : priceInputText(policy.maxTotal),
  maxItems: textOf(policy.maxItems),
  minDeliveredOrders: String(policy.minDeliveredOrders),
  maxRecentProblems: String(policy.maxRecentProblems),
  reviewMinutes: textOf(policy.reviewMinutes),
  methods: policy.methods,
  fallback: policy.fallback,
});

const sameForm = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

/** Someone else saved the policy after this screen read it: the API refused to write over it. */
const isConflict = (error: unknown) => isApiError(error) && error.status === 409;

/**
 * What the desk is told after a refused save. The newer policy is loaded and shown; edits made here
 * stay in their fields (a card follows the new policy only where it was untouched), so nothing typed
 * is lost, and saving again is a deliberate choice made with the other person's rules in view.
 */
const conflictNote = (what: string, version: number) =>
  `${what}: пока вы правили, правила изменил кто-то другой. На экране теперь версия ${version}; ` +
  'ваши несохранённые правки остались в полях — проверьте их и сохраните снова.';

/** The form → the policy under `mode`, or every field that is wrong. */
function parseRules(
  form: RulesForm,
  mode: AutomationMode,
): { ok: true; value: OrderConfirmPolicy } | { ok: false; errors: Errors<RulesField> } {
  const values: Partial<Record<RulesField, number | null>> = {};
  const errors: Errors<RulesField> = {};
  for (const field of Object.keys(RULE_CHECK) as RulesField[]) {
    const result = RULE_CHECK[field](form[field]);
    if (result.ok) values[field] = result.value;
    else errors[field] = result.error;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      mode,
      maxTotal: values.maxTotal ?? null,
      maxItems: values.maxItems ?? null,
      minDeliveredOrders: values.minDeliveredOrders ?? 0,
      maxRecentProblems: values.maxRecentProblems ?? 0,
      methods: form.methods,
      reviewMinutes: values.reviewMinutes ?? null,
      fallback: form.fallback,
    },
  };
}

/** One number field with its own error under it. */
function NumberField({
  label,
  value,
  placeholder,
  error,
  disabled,
  hint,
  onChange,
  onBlur,
}: {
  label: string;
  value: string;
  placeholder?: string;
  error: string | undefined;
  disabled: boolean;
  hint?: string;
  onChange: (text: string) => void;
  onBlur: () => void;
}) {
  return (
    <label className="block">
      <span className="eyebrow">{label}</span>
      <input
        className={`field mt-1 tabular-nums ${error ? 'border-danger' : ''}`}
        inputMode="numeric"
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      {error ? <span className="mt-1 block text-xs text-danger">{error}</span> : null}
      {hint ? <span className="mt-1 block text-xs text-ink-muted">{hint}</span> : null}
    </label>
  );
}

/** One number of the record: what it counts, the number, and what stands behind it. */
function StatTile({ title, value, caption }: { title: string; value: string; caption: string }) {
  return (
    <div className="card p-4">
      <span className="eyebrow">{title}</span>
      <span className="font-display block text-headline font-extrabold">{value}</span>
      <span className="block text-xs text-ink-muted">{caption}</span>
    </div>
  );
}

/** Save, and — once something was edited — the way back to what is saved. */
function SaveButtons({
  label = 'Сохранить',
  dirty,
  busy,
  onSave,
  onReset,
}: {
  label?: string;
  dirty: boolean;
  busy: boolean;
  onSave: () => void;
  onReset: () => void;
}) {
  return (
    <div className="flex items-center gap-3 sm:col-span-2">
      <button type="button" className="btn-primary" disabled={!dirty || busy} onClick={onSave}>
        {label}
      </button>
      {dirty ? (
        <button type="button" className="btn-secondary" disabled={busy} onClick={onReset}>
          Отменить изменения
        </button>
      ) : null}
    </div>
  );
}

/**
 * The desk's autopilot. The rules for which orders confirm themselves, the record of how often the
 * machine agreed with the people who confirmed by hand, and the latest decisions with their reasons.
 * The way in is shadow: watch the agreement grow, then switch to live.
 */
export default function AutomationPage() {
  const { user } = useAuth();
  const canEdit = user?.permissions.includes(PERMISSION.SETTINGS_WRITE) ?? false;
  const [policy, setPolicy] = useState<AutomationPolicyDto | null>(null);
  /** The rules being edited. The mode is not part of it: a mode card saves the mode alone. */
  const [form, setForm] = useState<RulesForm | null>(null);
  const [errors, setErrors] = useState<Errors<RulesField>>({});
  const [stats, setStats] = useState<AutomationStatsDto | null>(null);
  const [decisions, setDecisions] = useState<AutomationDecisionDto[]>([]);
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // The policy and the decisions are read once per visit (and again after a refused save): the
  // period select changes only the record, and re-reading the policy with it would replace the
  // version the editor is working against behind their back.
  useEffect(() => {
    let alive = true;
    Promise.all([api().automation.policy(), api().automation.decisions({ limit: 50 })])
      .then(([current, latest]) => {
        if (!alive) return;
        setPolicy(current);
        setForm((before) => before ?? rulesForm(current.orderConfirm));
        setDecisions(latest);
      })
      .catch(() => {
        if (alive) setNote('Не удалось загрузить автопилот — обновите страницу');
      });
    return () => {
      alive = false;
    };
  }, []);

  // The record for the chosen period. Switching 7 → 30 → 7 quickly must not leave the 30-day
  // numbers under a «за 7 дней» select: an answer for a period no longer chosen is dropped.
  useEffect(() => {
    let alive = true;
    api()
      .automation.stats(days)
      .then((record) => {
        if (alive) setStats(record);
      })
      .catch(() => {
        if (alive) setNote('Не удалось загрузить статистику автопилота');
      });
    return () => {
      alive = false;
    };
  }, [days]);

  const change = <K extends keyof RulesForm>(key: K, value: RulesForm[K]) => {
    setForm((before) => (before === null ? before : { ...before, [key]: value }));
    setErrors(({ [key as RulesField]: _gone, ...rest }) => rest);
  };
  const check = (field: RulesField) => {
    if (!form) return;
    const result = RULE_CHECK[field](form[field]);
    setErrors((before) => {
      const { [field]: _gone, ...rest } = before;
      return result.ok ? rest : { ...rest, [field]: result.error };
    });
  };

  /**
   * A saved policy came back. Rules nobody touched follow it (another admin may have changed them);
   * rules being edited stay as they are, still unsaved.
   */
  const adopt = (saved: AutomationPolicyDto) => {
    const before = policy;
    setPolicy(saved);
    setForm((current) =>
      current === null || before === null || sameForm(current, rulesForm(before.orderConfirm))
        ? rulesForm(saved.orderConfirm)
        : current,
    );
  };

  /** A save was refused as stale: read the newer policy and say so (see `conflictNote`). */
  const reloadAfterConflict = async (what: string) => {
    try {
      const fresh = await api().automation.policy();
      adopt(fresh);
      setNote(conflictNote(what, fresh.version));
    } catch {
      setNote(`${what}: правила изменил кто-то другой. Обновите страницу, чтобы увидеть новые.`);
    }
  };

  const saveRules = async () => {
    if (!form || !policy) return;
    const parsed = parseRules(form, policy.orderConfirm.mode);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      setNote('Проверьте отмеченные поля — ничего не сохранено');
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const saved = await api().automation.updatePolicy({
        orderConfirm: parsed.value,
        version: policy.version,
      });
      setPolicy(saved);
      setForm(rulesForm(saved.orderConfirm));
      setErrors({});
      setNote(
        `Сохранено, версия ${saved.version}. Действует на новые заказы в течение пяти минут.`,
      );
    } catch (cause) {
      if (isConflict(cause)) await reloadAfterConflict('Правила не сохранены');
      else setNote(apiErrorText(cause, 'Не сохранилось — проверьте связь и права'));
    } finally {
      setBusy(false);
    }
  };

  /** The mode alone, on the rules as saved: unsaved edits to the rules are not sent with it. */
  const switchMode = async (mode: AutomationMode) => {
    if (!policy) return;
    if (
      mode === AUTOMATION_MODE.LIVE &&
      stats?.readyForLive !== true &&
      !window.confirm(
        'Автопилот ещё не набрал достаточно проверенных решений. Всё равно включить боевой режим?',
      )
    ) {
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const saved = await api().automation.updatePolicy({
        orderConfirm: { ...policy.orderConfirm, mode },
        version: policy.version,
      });
      const unsaved = form !== null && !sameForm(form, rulesForm(policy.orderConfirm));
      adopt(saved);
      setNote(
        `Режим «${MODE_LABEL[saved.orderConfirm.mode].title}», версия ${saved.version}.` +
          (unsaved ? ' Изменения правил ниже ещё не сохранены.' : ''),
      );
    } catch (cause) {
      // Nothing was changed on screen before the answer, so there is nothing to put back.
      if (isConflict(cause)) await reloadAfterConflict('Режим не переключился');
      else setNote(apiErrorText(cause, 'Режим не переключился — проверьте связь и права'));
    } finally {
      setBusy(false);
    }
  };

  const dirty = policy !== null && form !== null && !sameForm(form, rulesForm(policy.orderConfirm));
  /** What the two policy cards below the rules share with the page. */
  const cardProps = (current: AutomationPolicyDto) => ({
    version: current.version,
    stats,
    canEdit,
    onSaved: (saved: AutomationPolicyDto, text: string) => {
      adopt(saved);
      setNote(text);
    },
    onConflict: reloadAfterConflict,
    onNote: setNote,
  });
  const field = (key: RulesField) => ({
    value: form?.[key] ?? '',
    error: errors[key],
    disabled: !canEdit,
    onChange: (text: string) => change(key, text),
    onBlur: () => check(key),
  });

  return (
    <div>
      <h1 className="font-display text-headline font-extrabold">Автопилот</h1>
      <p className="mt-2 text-lead">
        Обычные заказы подтверждаются сами — человек видит только исключения, с причинами.
      </p>
      <PageNote text={note} />

      {/* Mode first: it is the one decision that changes what happens to the next order. */}
      <div className="mt-4 grid gap-3 md:grid-cols-3">
        {Object.values(AUTOMATION_MODE).map((mode) => {
          // What runs now is the saved mode, never an edit in progress.
          const active = policy?.orderConfirm.mode === mode;
          return (
            <button
              key={mode}
              type="button"
              className={`card p-4 text-left ${active ? 'ring-2 ring-brand-500' : ''}`}
              disabled={!canEdit || busy || !policy || active}
              aria-pressed={active}
              onClick={() => void switchMode(mode)}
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

      <TrackRecord stats={stats} days={days} setDays={setDays} />

      <h2 className="font-display mt-6 text-title font-bold text-[var(--cream)]">Правила</h2>
      {form ? (
        <div className="card mt-3 grid gap-4 p-4 sm:grid-cols-2">
          <NumberField
            label="Лимит суммы заказа, сум"
            placeholder="без лимита"
            {...field('maxTotal')}
          />
          <NumberField
            label="Больше позиций — к человеку"
            placeholder="без лимита"
            {...field('maxItems')}
          />
          <NumberField
            label="Доверять после доставленных заказов"
            hint="От 0 до 100."
            {...field('minDeliveredOrders')}
          />
          <NumberField
            label={`Допустимо проблем за ${AUTOMATION.PROBLEM_WINDOW_DAYS} дней`}
            hint="Проблема — заказ не доставлен или отменён уже после подтверждения."
            {...field('maxRecentProblems')}
          />
          <fieldset className="sm:col-span-2">
            <legend className="eyebrow">Способы оплаты, которые автопилот может подтвердить</legend>
            <div className="mt-2 flex flex-wrap gap-4">
              {Object.values(PAYMENT_METHOD).map((method) => (
                <label key={method} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={form.methods.includes(method)}
                    onChange={(e) =>
                      change(
                        'methods',
                        e.target.checked
                          ? [...form.methods, method]
                          : form.methods.filter((m) => m !== method),
                      )
                    }
                  />
                  {METHOD_LABEL[method]}
                </label>
              ))}
            </div>
          </fieldset>
          <NumberField
            label="Срок ответа диспетчера, минут"
            placeholder="без срока"
            hint={`От 1 до ${AUTOMATION.REVIEW_MINUTES_MAX}; пусто — без срока. У заказа ко времени срок не раньше чем за ${AUTOMATION.SCHEDULED_REVIEW_LEAD_MINUTES / 60} ч до окна.`}
            {...field('reviewMinutes')}
          />
          <label className="block">
            <span className="eyebrow">Если никто не ответил вовремя</span>
            <select
              className="field mt-1"
              disabled={!canEdit}
              value={form.fallback}
              onChange={(e) => change('fallback', e.target.value as ReviewFallback)}
            >
              <option value={REVIEW_FALLBACK.ESCALATE}>Поднять тревогу у всех диспетчеров</option>
              <option value={REVIEW_FALLBACK.CANCEL}>
                Отменить и честно сказать покупателю (деньги вернутся)
              </option>
            </select>
            <span className="mt-1 block text-xs text-ink-muted">
              Действует и в режиме «Тень» — в том числе отмена заказа, на который не ответили.
            </span>
          </label>
          {canEdit ? (
            <SaveButtons
              label="Сохранить правила"
              dirty={dirty}
              busy={busy}
              onSave={() => void saveRules()}
              onReset={() => {
                if (!policy) return;
                setForm(rulesForm(policy.orderConfirm));
                setErrors({});
              }}
            />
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
        <>
          <Sensors policy={policy.sensors} {...cardProps(policy)} />
          <Substitutions policy={policy.substitutions} {...cardProps(policy)} />
        </>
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

type PolicyUpdate = Parameters<ApiClient['automation']['updatePolicy']>[0];

/** What a policy card gets from the page. */
interface PolicyCardProps<P> {
  policy: P;
  /** The policy version on screen, sent with the save so a newer one is not written over. */
  version: number;
  stats: AutomationStatsDto | null;
  canEdit: boolean;
  onSaved: (saved: AutomationPolicyDto, note: string) => void;
  /** The save was refused as stale: the page reloads the policy and tells the desk. */
  onConflict: (what: string) => Promise<void>;
  onNote: (note: string) => void;
}

/**
 * The edit-save-conflict cycle every policy card below the rules shares. The fields start from the
 * saved policy; a new saved policy (this card's own save, the rules' save, a reload) replaces them
 * only when nobody is editing them, so a save elsewhere on the page never wipes edits made here.
 * A save sends the card's part with the version on screen; a refusal as stale goes to the page,
 * and the edits stay on screen either way, to be fixed or tried again.
 */
function usePolicyCard<P, F extends object>(
  { policy, version, onSaved, onConflict, onNote }: PolicyCardProps<P>,
  formOf: (policy: P) => F,
  partOf: (saved: AutomationPolicyDto) => P,
) {
  const [form, setForm] = useState(() => formOf(policy));
  const [busy, setBusy] = useState(false);
  const [base, setBase] = useState(policy);
  if (base !== policy) {
    setBase(policy);
    if (sameForm(form, formOf(base))) setForm(formOf(policy));
  }
  const dirty = !sameForm(form, formOf(policy));

  /** Sends `update`; on success the fields take the saved part and `onDone` clears the errors. */
  const save = async (update: Omit<PolicyUpdate, 'version'>, onDone: () => void) => {
    setBusy(true);
    try {
      const saved = await api().automation.updatePolicy({ ...update, version });
      setForm(formOf(partOf(saved)));
      onDone();
      onSaved(saved, `Сохранено, версия ${saved.version}.`);
    } catch (cause) {
      if (isConflict(cause)) await onConflict('Не сохранено');
      else onNote(apiErrorText(cause, 'Не сохранилось — проверьте связь и права'));
    } finally {
      setBusy(false);
    }
  };
  const reset = () => setForm(formOf(policy));

  return { form, setForm, busy, dirty, save, reset };
}

interface SensorsForm {
  hideMissingHours: string;
  scalePhotoMinutes: string;
  courierLooks: boolean;
}
type SensorsField = 'hideMissingHours' | 'scalePhotoMinutes';

const SENSOR_CHECK: Record<SensorsField, (text: string) => InputResult<number | null>> = {
  hideMissingHours: (text) => parseWhole(text, 1, SENSORS.HIDE_HOURS_MAX, true),
  scalePhotoMinutes: (text) => parseWhole(text, 5, SENSORS.SCALE_PHOTO_MINUTES_MAX, true),
};

const sensorsForm = (policy: SensorsPolicy): SensorsForm => ({
  hideMissingHours: textOf(policy.hideMissingHours),
  scalePhotoMinutes: textOf(policy.scalePhotoMinutes),
  courierLooks: policy.courierLooks,
});

/**
 * The courier as the desk's eyes: what their weighing report does by itself, and how much of
 * «Покажите товар» it already takes off the desk.
 */
function Sensors(props: PolicyCardProps<SensorsPolicy>) {
  const { stats, canEdit, onNote } = props;
  const { form, setForm, busy, dirty, save, reset } = usePolicyCard(
    props,
    sensorsForm,
    (saved) => saved.sensors,
  );
  const [errors, setErrors] = useState<Errors<SensorsField>>({});

  const set = (key: SensorsField, text: string) => {
    setForm({ ...form, [key]: text });
    setErrors(({ [key]: _gone, ...rest }) => rest);
  };
  const check = (key: SensorsField) => {
    const result = SENSOR_CHECK[key](form[key]);
    setErrors(({ [key]: _gone, ...rest }) => (result.ok ? rest : { ...rest, [key]: result.error }));
  };

  const submit = async () => {
    const hide = SENSOR_CHECK.hideMissingHours(form.hideMissingHours);
    const photo = SENSOR_CHECK.scalePhotoMinutes(form.scalePhotoMinutes);
    if (!hide.ok || !photo.ok) {
      setErrors({
        ...(hide.ok ? {} : { hideMissingHours: hide.error }),
        ...(photo.ok ? {} : { scalePhotoMinutes: photo.error }),
      });
      onNote('Проверьте отмеченные поля — ничего не сохранено');
      return;
    }
    await save(
      {
        sensors: {
          hideMissingHours: hide.value,
          scalePhotoMinutes: photo.value,
          courierLooks: form.courierLooks,
        },
      },
      () => setErrors({}),
    );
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
          <StatTile
            title="«Покажите товар» без диспетчера"
            value={percent(withoutDesk)}
            caption={
              answered
                ? `весы ${answered.scale}, курьер ${answered.courier}, диспетчер ${answered.desk}`
                : ''
            }
          />
          <StatTile
            title="Остались без ответа"
            value={String(stats.sensors.looksLapsed)}
            caption="запрос истёк"
          />
          <StatTile
            title="Сейчас снято с продажи"
            value={String(stats.sensors.hiddenNow)}
            caption="по отчёту курьера"
          />
        </div>
      ) : null}
      <div className="card mt-3 grid gap-4 p-4 sm:grid-cols-2">
        <NumberField
          label="Нет у продавца — снять с продажи на, часов"
          placeholder="не снимать"
          value={form.hideMissingHours}
          error={errors.hideMissingHours}
          disabled={!canEdit}
          hint={`От 1 до ${SENSORS.HIDE_HOURS_MAX}. Потом товар вернётся сам. Включите его в прилавке раньше — останется включённым.`}
          onChange={(text) => set('hideMissingHours', text)}
          onBlur={() => check('hideMissingHours')}
        />
        <NumberField
          label="Фото с весов отвечает на «Покажите товар», если свежее, минут"
          placeholder="не отвечать"
          value={form.scalePhotoMinutes}
          error={errors.scalePhotoMinutes}
          disabled={!canEdit}
          hint={`От 5 до ${SENSORS.SCALE_PHOTO_MINUTES_MAX}. На странице товара фото подписано временем, когда его сняли.`}
          onChange={(text) => set('scalePhotoMinutes', text)}
          onBlur={() => check('scalePhotoMinutes')}
        />
        <label className="flex items-start gap-3 sm:col-span-2">
          <input
            type="checkbox"
            className="mt-1 h-5 w-5 shrink-0"
            disabled={!canEdit}
            checked={form.courierLooks}
            onChange={(e) => setForm({ ...form, courierLooks: e.target.checked })}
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
          <SaveButtons
            dirty={dirty}
            busy={busy}
            onSave={() => void submit()}
            onReset={() => {
              reset();
              setErrors({});
            }}
          />
        ) : null}
      </div>
    </>
  );
}

const FALLBACK_TEXT: Record<SubstitutionAnswer, string> = {
  REPLACE: 'Курьер берёт похожий товар',
  REMOVE: 'Строку убираем из заказа',
};

interface SubstitutionsForm {
  askMinutes: string;
  unanswered: SubstitutionAnswer;
}

const substitutionsForm = (policy: SubstitutionsPolicy): SubstitutionsForm => ({
  askMinutes: String(policy.askMinutes),
  unanswered: policy.unanswered,
});

const checkAskMinutes = (text: string) =>
  parseWhole(text, SUBSTITUTIONS.ASK_MINUTES_MIN, SUBSTITUTIONS.ASK_MINUTES_MAX, false);

/**
 * «Нет у продавца» on an order where the customer chose «Позвонить мне»: the courier asks in the
 * app instead of anyone phoning, and the clock settles what nobody answers.
 */
function Substitutions(props: PolicyCardProps<SubstitutionsPolicy>) {
  const { stats, canEdit, onNote } = props;
  const { form, setForm, busy, dirty, save, reset } = usePolicyCard(
    props,
    substitutionsForm,
    (saved) => saved.substitutions,
  );
  const [error, setError] = useState<string | undefined>();

  const submit = async () => {
    const minutesResult = checkAskMinutes(form.askMinutes);
    if (!minutesResult.ok || minutesResult.value === null) {
      setError(minutesResult.ok ? 'Впишите число' : minutesResult.error);
      onNote('Проверьте отмеченные поля — ничего не сохранено');
      return;
    }
    await save(
      { substitutions: { askMinutes: minutesResult.value, unanswered: form.unanswered } },
      () => setError(undefined),
    );
  };

  const counts = stats?.substitutions;
  const settled = counts
    ? counts.answeredBy.customer + counts.answeredBy.desk + counts.answeredBy.timeout
    : 0;
  const byCustomer = counts && settled > 0 ? counts.answeredBy.customer / settled : null;

  return (
    <>
      <h2 className="font-display mt-6 text-title font-bold text-[var(--cream)]">
        Вопросы о замене
      </h2>
      <p className="mt-1 text-sm text-[var(--cream-muted)]">
        Если покупатель выбрал «Позвонить мне», а товара нет, курьер спрашивает в приложении:
        заменить похожим или убрать. Звонить никому не нужно; диспетчер может ответить за покупателя
        на странице заказа.
      </p>
      {counts ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <StatTile title="Спросили" value={String(counts.asked)} caption="за период" />
          <StatTile
            title="Ответил покупатель"
            value={percent(byCustomer)}
            caption={`покупатель ${counts.answeredBy.customer}, диспетчер ${counts.answeredBy.desk}`}
          />
          <StatTile
            title="Решило время"
            value={String(counts.answeredBy.timeout)}
            caption="никто не ответил в срок"
          />
        </div>
      ) : null}
      <div className="card mt-3 grid gap-4 p-4 sm:grid-cols-2">
        <NumberField
          label="Время на ответ, минут"
          value={form.askMinutes}
          error={error}
          disabled={!canEdit}
          hint={`От ${SUBSTITUTIONS.ASK_MINUTES_MIN} до ${SUBSTITUTIONS.ASK_MINUTES_MAX}. Курьер всё это время стоит у прилавка — держите коротким.`}
          onChange={(text) => {
            setForm({ ...form, askMinutes: text });
            setError(undefined);
          }}
          onBlur={() => {
            const result = checkAskMinutes(form.askMinutes);
            setError(result.ok ? undefined : result.error);
          }}
        />
        <fieldset>
          <legend className="eyebrow">Если не ответили</legend>
          <div className="mt-1 grid gap-2">
            {Object.values(SUBSTITUTION_ANSWER).map((answer) => (
              <label key={answer} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="substitution-unanswered"
                  disabled={!canEdit}
                  checked={form.unanswered === answer}
                  onChange={() => setForm({ ...form, unanswered: answer })}
                />
                <span>{FALLBACK_TEXT[answer]}</span>
              </label>
            ))}
          </div>
          <span className="mt-1 block text-xs text-ink-muted">
            Покупатель видит это под вопросом заранее. Похожий товар — по той же цене или дешевле.
          </span>
        </fieldset>
        {canEdit ? (
          <SaveButtons
            dirty={dirty}
            busy={busy}
            onSave={() => void submit()}
            onReset={() => {
              reset();
              setError(undefined);
            }}
          />
        ) : null}
      </div>
    </>
  );
}

/** How far the machine can be trusted, in the numbers the switch to live should rest on. */
function TrackRecord({
  stats,
  days,
  setDays,
}: {
  stats: AutomationStatsDto | null;
  days: number;
  setDays: (days: number) => void;
}) {
  if (!stats) return null;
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
        <StatTile
          title="Подтвердил бы сам"
          value={percent(stats.coverage)}
          caption="из заказов, готовых к работе"
        />
        <StatTile
          title="Согласие с диспетчером"
          value={percent(stats.precision)}
          caption={`проверено ${stats.checkedConfirms}, ошибок ${stats.falseConfirms}`}
        />
        <StatTile
          title="Лишние проверки"
          value={String(stats.needlessReviews)}
          caption="отправил человеку, а тот подтвердил"
        />
        <StatTile
          title="Ответ диспетчера"
          value={minutes(stats.medianAnswerSeconds)}
          caption="медиана"
        />
        <StatTile title="Просрочено" value={String(stats.escalated)} caption="не ответили в срок" />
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
        <span className="block text-ink-muted">{when(decision.createdAt)}</span>
      </div>
    </div>
  );
}
