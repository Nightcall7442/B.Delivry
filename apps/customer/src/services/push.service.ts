/**
 * Push notifications (expo-notifications) → API. Once someone is signed in, the app asks for
 * permission, registers this device's Expo push token with the API (and again when the token
 * changes), shows order news while the app is open, and turns a tap on a notification into the
 * screen it is about. Every failure here is logged and swallowed: no push is never a crash.
 */
import { createT } from '@bazar/i18n';
import { api, readJson, useAuth, useLocale } from '@bazar/mobile';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { type Href, router, useRootNavigationState } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

/** The web build has no Expo push: the browser is the web app's business. */
const SUPPORTED = Platform.OS === 'ios' || Platform.OS === 'android';

/** The API sends no channel id, so Android posts to this one; we give it a name and priority. */
const ANDROID_CHANNEL = 'default';

/** The install id the sign-in stored (`deviceId` in @bazar/mobile's auth), when there is one. */
const DEVICE_KEY = 'bazar.device';

const warn = (what: string, error: unknown) => console.warn(`[push] ${what}`, error);

/**
 * Pushes carry the web path in `data.url` (`/orders/<id>`, the same link the Telegram button
 * opens); the app's screens are named differently. Only paths known to have a screen here lead
 * anywhere: an unknown one opens the app where it was.
 */
const ID = '([A-Za-z0-9_-]+)';
const WITH_ID: ReadonlyArray<readonly [RegExp, (id: string) => Href]> = [
  [new RegExp(`^/orders/${ID}$`), (id) => `/order/${id}` as Href],
  [new RegExp(`^/product/${ID}$`), (id) => `/product/${id}` as Href],
  [new RegExp(`^/stores/${ID}$`), (id) => `/store/${id}` as Href],
  // The app has one support screen, not one per ticket.
  [new RegExp(`^/support/${ID}$`), () => '/support' as Href],
];
const PLAIN: Readonly<Record<string, Href>> = {
  '/orders': '/orders' as Href,
  '/subscriptions': '/subscriptions' as Href,
  '/plus': '/plus' as Href,
  '/invite': '/invite' as Href,
  '/support': '/support' as Href,
};

export function pushRoute(url: unknown): Href | null {
  if (typeof url !== 'string') return null;
  // A path, never a whole URL: a link to anywhere else is not followed.
  const path = (url.split(/[?#]/)[0] ?? '').replace(/\/+$/, '');
  if (!path.startsWith('/')) return null;
  const plain = PLAIN[path];
  if (plain !== undefined) return plain;
  for (const [pattern, to] of WITH_ID) {
    const match = pattern.exec(path);
    if (match?.[1]) return to(match[1]);
  }
  return null;
}

/** News about an order is worth showing while the app is open, too. */
export function configurePushHandler(): void {
  if (!SUPPORTED) return;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch (error) {
    warn('handler not set', error);
  }
}

/** The EAS project the Expo token is issued for (app.json `extra.eas.projectId`). */
function projectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  const id = extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * Permission (asked once; a «no» is respected) and the Expo token. Null when the customer said no
 * or the device cannot have one (a simulator, no project id).
 */
async function pushToken(locale: string): Promise<string | null> {
  // Android 13+ shows the permission prompt only once a channel exists.
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
      name: createT(locale)('push.channel'),
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  const current = await Notifications.getPermissionsAsync();
  const granted =
    current.granted ||
    (current.canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
  if (!granted) return null;
  const project = projectId();
  if (project === null) {
    warn('no EAS projectId in the app config', null);
    return null;
  }
  const { data } = await Notifications.getExpoPushTokenAsync({ projectId: project });
  return data;
}

/**
 * Registers the token for whoever is signed in, from the root layout. Also follows taps: on a
 * notification while the app runs, and the one that opened it from cold.
 */
export function usePushNotifications(): void {
  const { user, ready } = useAuth();
  const { locale } = useLocale();
  const userId = user?.id ?? null;
  // «userId:token» the API already has: a re-render or a locale switch does not post it again.
  const registered = useRef<string | null>(null);

  useEffect(() => {
    // Asked after sign-in, never on the first screen of a stranger.
    if (!SUPPORTED || !ready || userId === null) return;
    let alive = true;
    const register = async () => {
      const token = await pushToken(locale);
      if (!alive || token === null) return;
      const key = `${userId}:${token}`;
      if (registered.current === key) return;
      const deviceId = await readJson(DEVICE_KEY, (value): value is string => {
        return typeof value === 'string';
      });
      await api().notifications.registerPushToken({
        token,
        platform: Platform.OS === 'ios' ? 'ios' : 'android',
        ...(deviceId ? { deviceId } : {}),
      });
      registered.current = key;
    };
    register().catch((error: unknown) => warn('registration failed', error));
    // The OS may hand out a new token (reinstall, restore): the API needs the new one.
    const rotated = Notifications.addPushTokenListener(() => {
      if (!alive) return;
      register().catch((error: unknown) => warn('re-registration failed', error));
    });
    return () => {
      alive = false;
      rotated.remove();
    };
  }, [ready, userId, locale]);

  // Navigating before the root navigator is mounted throws: wait for it.
  const navigationReady = Boolean(useRootNavigationState()?.key);
  const opened = useRef(new Set<string>());
  useEffect(() => {
    if (!SUPPORTED || !navigationReady) return;
    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (opened.current.has(id)) return;
      opened.current.add(id);
      const href = pushRoute(response.notification.request.content.data?.['url']);
      if (href === null) return;
      try {
        router.push(href);
      } catch (error) {
        warn('could not open the screen', error);
      }
    };
    // The tap that started the app from cold.
    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response) open(response);
      })
      .catch((error: unknown) => warn('last response unreadable', error));
    const tapped = Notifications.addNotificationResponseReceivedListener(open);
    return () => tapped.remove();
  }, [navigationReady]);
}
