/**
 * The shift with the app off the screen: a locked phone, a navigator in front.
 *
 * Android stops the app's own position stream, its timers and, sooner or later, its socket. What
 * goes on is a foreground service (its notification is always in sight) that wakes this file with
 * every fix. So everything here runs off a fix and speaks HTTP: it sends the position, and asks for
 * open offers, because an offer lives thirty seconds and nothing else would tell the courier.
 *
 * Android only: the iOS app is not released, and there this needs the "Always" permission.
 */
import { isApiError } from '@bazar/api-client';
import { api, tokenStore } from '@bazar/mobile';
import type { DeliveryOfferDto, LatLngDto } from '@bazar/types';
import { formatMoney } from '@bazar/utils/money';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

const TASK = 'courier-shift-location';
const OFFERS_CHANNEL = 'offers';
const FIX_SECONDS = 10;
/** How often the server is asked whether the shift is still on and which order is in hand. */
const DUTY_CHECK_MS = 5 * 60_000;

const android = Platform.OS === 'android';

/** The order in hand. Null until known: a bundle started for one fix has no screen to tell it. */
let duty: { orderId: string | null; checkedAt: number } | null = null;
const announced = new Set<string>();

export function toFix({ coords }: Location.LocationObject): LatLngDto & { heading?: number } {
  return {
    lat: coords.latitude,
    lng: coords.longitude,
    ...(coords.heading !== null && coords.heading >= 0 ? { heading: coords.heading } : {}),
  };
}

export function setDuty(orderId: string | null): void {
  duty = { orderId, checkedAt: Date.now() };
}

/** Reads the shift from the server; one that has ended (the desk closed it) ends the tracking too. */
async function refreshDuty(): Promise<void> {
  const me = await api().couriers.me();
  if (me.status !== 'ONLINE' && me.status !== 'BUSY') {
    duty = null;
    await stopBackground();
    return;
  }
  setDuty((await api().delivery.active())[0]?.orderId ?? null);
}

/** Rings once per offer, and only while the app is off the screen: on it, the card is enough. */
export async function announceOffers(offers: DeliveryOfferDto[]): Promise<void> {
  if (!android || AppState.currentState === 'active') return;
  for (const offer of offers) {
    if (announced.has(offer.deliveryId)) continue;
    announced.add(offer.deliveryId);
    await Notifications.scheduleNotificationAsync({
      identifier: `offer-${offer.deliveryId}`,
      content: {
        title: `Новый заказ · ${formatMoney(offer.payout.amount)}`,
        body: `${offer.storeName}, ${(offer.distanceMeters / 1000).toFixed(1)} км. Откройте, чтобы принять`,
      },
      trigger: { channelId: OFFERS_CHANNEL },
    });
  }
}

export async function onBackgroundFix(location: Location.LocationObject): Promise<void> {
  // On the screen the shift's own stream reports, over the socket.
  if (AppState.currentState === 'active') return;
  try {
    let recheck: Promise<void> | undefined;
    if (duty === null) {
      await refreshDuty();
      if (duty === null) return;
    } else if (Date.now() - duty.checkedAt > DUTY_CHECK_MS) {
      // Beside the fix, not before it: with timers stopped a stalled request never times out.
      duty.checkedAt = Date.now();
      recheck = refreshDuty();
    }
    const { orderId } = duty;
    await Promise.all([
      recheck,
      api().tracking.push({
        ...toFix(location),
        recordedAt: new Date(location.timestamp).toISOString(),
        ...(orderId ? { orderId } : {}),
      }),
      orderId ? undefined : api().delivery.offers().then(announceOffers),
    ]);
  } catch (cause) {
    // Signed out for good: nobody's position to report. Anything else, the next fix tries again.
    if (isApiError(cause) && cause.status === 401 && (await tokenStore.get()) === null) {
      duty = null;
      await stopBackground();
    }
  }
}

if (android) {
  TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(TASK, async ({ data }) => {
    const latest = data?.locations?.at(-1);
    if (latest) await onBackgroundFix(latest);
  });
}

/** One at a time: a start still in flight must not outlive the stop that followed it. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(step: () => Promise<T>): Promise<T> {
  const next = queue.then(step);
  queue = next.catch(() => undefined);
  return next;
}

/** True when the phone may be pocketed: positions keep going and an offer will ring. */
export const startBackground = (): Promise<boolean> =>
  inTurn(async () => {
    if (!android) return false;
    await Location.startLocationUpdatesAsync(TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: FIX_SECONDS * 1000,
      // Standing still is still a fix: a courier silent for two minutes gets no offers.
      distanceInterval: 0,
      foregroundService: {
        notificationTitle: 'Вы на смене',
        notificationBody: 'Передаём ваше место, чтобы приходили заказы. Закончить: в приложении',
        killServiceOnDestroy: false,
      },
    });
    return (await Notifications.getPermissionsAsync()).granted;
  });

export const stopBackground = (): Promise<void> =>
  inTurn(async () => {
    if (!android || !(await Location.hasStartedLocationUpdatesAsync(TASK))) return;
    await Location.stopLocationUpdatesAsync(TASK);
  });

/** Asked when the shift starts. A refusal does not stop the shift: offers then need the screen on. */
export async function askToRing(): Promise<void> {
  if (!android) return;
  // The channel first: Android 13 shows no prompt to an app that has none.
  await Notifications.setNotificationChannelAsync(OFFERS_CHANNEL, {
    name: 'Новые заказы',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 400, 200, 400],
  });
  await Notifications.requestPermissionsAsync();
}

/**
 * Keeps the service in step with the shift. `onShift` is null while not known yet, and then nothing
 * is touched: a restarted app must not end the tracking it is about to find still needed.
 */
export function useBackground(onShift: boolean | null, orderId: string | null): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (onShift) setDuty(orderId);
  }, [onShift, orderId]);

  useEffect(() => {
    if (!android || onShift === null) return;
    if (!onShift) {
      setReady(false);
      stopBackground().catch(() => undefined);
      return;
    }
    let alive = true;
    const start = () =>
      startBackground()
        .then((ok) => alive && setReady(ok))
        .catch(() => undefined);
    void start();
    // Back on the screen: the cards show what the notifications said, and a service the phone
    // killed meanwhile can only be started from here.
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      Notifications.dismissAllNotificationsAsync().catch(() => undefined);
      void start();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, [onShift]);

  return ready;
}
