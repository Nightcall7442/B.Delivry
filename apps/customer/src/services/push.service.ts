/**
 * Push notifications (expo-notifications) → API. Once someone is signed in, the app asks for
 * permission, registers this device's Expo push token with the API (and again when the token
 * changes), takes it back on sign-out, shows order news while the app is open, and turns a tap on
 * a notification into the screen it is about. Every failure here is logged and swallowed: no push
 * is never a crash.
 */
import { createT } from '@bazar/i18n';
import { api, readJson, useAuth, useLocale, writeJson } from '@bazar/mobile';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { type Href, router, useRootNavigationState } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';

/** The web build has no Expo push: the browser is the web app's business. */
const SUPPORTED = Platform.OS === 'ios' || Platform.OS === 'android';

/** The API sends no channel id, so Android posts to this one; we give it a name and priority. */
const ANDROID_CHANNEL = 'default';

/** The install id the sign-in stored (`deviceId` in @bazar/mobile's auth), when there is one. */
const DEVICE_KEY = 'bazar.device';

/** Set once the app has shown the permission prompt: it is shown once per install, not per launch. */
const ASKED_KEY = 'bazar.push.asked';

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
 * The Android channel, named in the app's language. Android 13+ shows the permission prompt only
 * once a channel exists, so the prompt waits for this.
 */
let channel: Promise<void> = Promise.resolve();
function nameChannel(locale: string): void {
  if (Platform.OS !== 'android') return;
  channel = Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
    name: createT(locale)('push.channel'),
    importance: Notifications.AndroidImportance.HIGH,
  }).then(
    () => undefined,
    (error: unknown) => warn('channel not set', error),
  );
}

/**
 * Permission and the Expo token. The prompt is shown once per install: on Android 13+
 * `canAskAgain` stays true after the first «no», so the OS alone would have the app ask on every
 * launch. Null when permission is not given or the device cannot have a token (a simulator, no
 * project id).
 */
async function pushToken(): Promise<string | null> {
  await channel;
  const current = await Notifications.getPermissionsAsync();
  let granted = current.granted;
  if (!granted && current.canAskAgain) {
    const asked = await readJson(ASKED_KEY, (value): value is true => value === true);
    if (!asked) {
      // Noted before the prompt: an app closed over it has still asked.
      writeJson(ASKED_KEY, true);
      granted = (await Notifications.requestPermissionsAsync()).granted;
    }
  }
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
 * The token the API holds for whoever is signed in here, and who that is: a re-render does not
 * post it again, and sign-out knows what to take back. One per app, as the root layout is.
 */
let registered: { userId: string; token: string } | null = null;

/**
 * Registers the token for whoever is signed in, from the root layout. Also follows taps: on a
 * notification while the app runs, and the one that opened it from cold.
 */
export function usePushNotifications(): void {
  const { user, ready } = useAuth();
  const { locale } = useLocale();
  const userId = user?.id ?? null;

  // Declared before the registration below, so its prompt waits for this channel.
  useEffect(() => {
    if (SUPPORTED) nameChannel(locale);
  }, [locale]);

  useEffect(() => {
    // Asked after sign-in, never on the first screen of a stranger.
    if (!SUPPORTED || !ready || userId === null) return;
    let alive = true;
    const register = async () => {
      const token = await pushToken();
      if (!alive || token === null) return;
      if (registered?.userId === userId && registered.token === token) return;
      const deviceId = await readJson(DEVICE_KEY, (value): value is string => {
        return typeof value === 'string';
      });
      await api().notifications.registerPushToken({
        token,
        platform: Platform.OS === 'ios' ? 'ios' : 'android',
        ...(deviceId ? { deviceId } : {}),
      });
      registered = { userId, token };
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
  }, [ready, userId]);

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

/**
 * Sign-out that also takes this phone's token back first, while the session can still say whose
 * it is: a shared phone must not keep getting the last person's order news. Best effort — a
 * failure here never keeps anyone signed in.
 */
export function useSignOut(): () => Promise<void> {
  const { signOut } = useAuth();
  return useCallback(async () => {
    const held = registered;
    registered = null;
    if (held !== null) {
      await api()
        .notifications.unregisterPushToken(held.token)
        .catch((error: unknown) => warn('unregistration failed', error));
    }
    await signOut();
  }, [signOut]);
}
