/** Endpoint functions for /notifications — the bits the storefront needs. */
import type { Http } from '../client.js';

export const notificationsApi = (http: Http) => ({
  /** One-shot t.me link that binds the caller's account to a Telegram chat. */
  telegramLink: () => http.request<{ url: string }>('POST', '/notifications/telegram-link'),
  /** This device's push token (Expo), so order news reaches the phone with the app closed. */
  registerPushToken: (body: {
    token: string;
    platform: 'ios' | 'android' | 'web';
    deviceId?: string;
  }) => http.request<void>('POST', '/notifications/push-tokens', { body }),
  /** Sign-out on this device: the next person to use the phone gets none of the caller's news. */
  unregisterPushToken: (token: string) =>
    http.request<void>('DELETE', '/notifications/push-tokens', { body: { token } }),
});
