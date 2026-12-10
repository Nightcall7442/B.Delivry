/**
 * Operational wording. The customer apps say "Принимаем заказ"; the desk says
 * what the row is waiting for.
 */
import { DEFAULT_TIMEZONE, type OrderStatus } from '@bazar/constants';
import type { CourierStatus, DeliveryStatus } from '@bazar/constants';

// Ochre does not read as text on paper (2.8:1): its stamps keep the ochre rim and ink letters.
export const ORDER_LABEL: Record<OrderStatus, { text: string; tone: string }> = {
  PENDING: { text: 'Новый', tone: 'border-saffron-500 text-ink' },
  CONFIRMED: { text: 'Подтверждён', tone: 'bg-brand-50 text-brand-700' },
  SEARCHING_COURIER: { text: 'Ищем курьера', tone: 'border-saffron-500 text-ink' },
  COURIER_ASSIGNED: { text: 'Курьер назначен', tone: 'bg-brand-50 text-brand-700' },
  COURIER_ARRIVED_PICKUP: { text: 'Курьер у продавца', tone: 'bg-brand-50 text-brand-700' },
  PICKING_UP: { text: 'Сборка', tone: 'bg-brand-50 text-brand-700' },
  PICKED_UP: { text: 'Забрал', tone: 'bg-brand-100 text-brand-800' },
  IN_DELIVERY: { text: 'В пути', tone: 'bg-brand-100 text-brand-800' },
  COURIER_ARRIVED: { text: 'У двери', tone: 'bg-brand-100 text-brand-800' },
  DELIVERED: { text: 'Доставлен', tone: 'bg-sand-100 text-ink-muted' },
  CANCELLED: { text: 'Отменён', tone: 'bg-sand-100 text-ink-muted' },
  FAILED: { text: 'Не доставлен', tone: 'bg-danger/10 text-danger' },
  REFUNDED: { text: 'Возврат', tone: 'bg-sand-100 text-ink-muted' },
};

/**
 * The desk's buttons say what they do, not the status they leave behind. No «Вернуть деньги»: a
 * status change moves no money, so the panel does not offer one dressed up as a refund.
 */
export const ORDER_ACTION: Partial<Record<OrderStatus, string>> = {
  CANCELLED: 'Отменить заказ',
  FAILED: 'Не доставлен',
  DELIVERED: 'Отметить доставленным',
};

/** The desk's reading of the customer's «если чего-то нет». */
export const SUBSTITUTION_DESK: Record<string, string> = {
  CALL: 'Позвонить клиенту',
  REPLACE: 'Заменить похожим, не дороже',
  REMOVE: 'Убрать позицию',
};

export const COURIER_LABEL: Record<CourierStatus, { text: string; tone: string }> = {
  ONLINE: { text: 'На смене', tone: 'bg-brand-50 text-brand-700' },
  BUSY: { text: 'Везёт', tone: 'bg-brand-100 text-brand-800' },
  OFFLINE: { text: 'Не на смене', tone: 'bg-sand-100 text-ink-muted' },
  SUSPENDED: { text: 'Отстранён', tone: 'bg-danger/10 text-danger' },
};

export const DELIVERY_LABEL: Record<DeliveryStatus, string> = {
  PENDING: 'ждёт',
  SEARCHING: 'поиск курьера',
  ASSIGNED: 'назначен',
  AT_PICKUP: 'у продавца',
  PICKED_UP: 'забрал',
  IN_TRANSIT: 'в пути',
  AT_DROPOFF: 'у двери',
  DELIVERED: 'доставлен',
  FAILED: 'не доставлен',
  CANCELLED: 'отменён',
};

export const VEHICLE_LABEL: Record<string, string> = {
  FOOT: 'пешком',
  BICYCLE: 'велосипед',
  SCOOTER: 'скутер',
  MOTORBIKE: 'мотоцикл',
  CAR: 'авто',
  VAN: 'фургон',
};

/** The bazaar's clock, not the browser's: a desk abroad or a laptop on UTC still reads Tashkent. */
const ZONE = DEFAULT_TIMEZONE;

export const when = (iso: string): string =>
  new Date(iso).toLocaleString('ru-RU', {
    timeZone: ZONE,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** «12 декабря 2026 г.» in Tashkent: a day, without the hour. */
export const deskDate = (iso: string): string =>
  new Date(iso).toLocaleDateString('ru-RU', {
    timeZone: ZONE,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

/** «2026-12-10» in Tashkent: which local day an instant falls on. */
const localDay = (date: Date): string => date.toLocaleDateString('en-CA', { timeZone: ZONE });

const DAY_MS = 86_400_000;

/**
 * A moment the desk acts by — a deadline, «снято до» — in Tashkent time: «09:00» today, «завтра,
 * 09:00» / «вчера, 09:00», else «12 дек., 09:00». A 24-hour hide «до 09:00» alone would not say
 * which morning. Tashkent keeps no summer time, so a day is always 24 hours there.
 */
export function deskTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('ru-RU', {
    timeZone: ZONE,
    hour: '2-digit',
    minute: '2-digit',
  });
  const day = localDay(at);
  if (day === localDay(now)) return time;
  if (day === localDay(new Date(now.getTime() + DAY_MS))) return `завтра, ${time}`;
  if (day === localDay(new Date(now.getTime() - DAY_MS))) return `вчера, ${time}`;
  const date = at.toLocaleDateString('ru-RU', { timeZone: ZONE, day: 'numeric', month: 'short' });
  return `${date}, ${time}`;
}

export const ago = (iso: string | null): string => {
  // Never reported is not «long ago».
  if (!iso) return 'нет сигнала';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds} с назад`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} мин назад`;
  return `${Math.round(seconds / 3600)} ч назад`;
};
