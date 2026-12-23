/**
 * Paying on the provider's side and coming back. Click's own app comes first: the customer is signed
 * in there and the card is linked. Without the app its page opens in a tab over ours, so Android
 * never asks which browser to use. Other providers' links go to the system as they are.
 */
import { clickAppUrl } from '@bazar/storefront';
import { openBrowserAsync } from 'expo-web-browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';

/** The provider confirms a few seconds after the customer is back: when to look again, in ms. */
const CHECKS_MS = [0, 3_000, 8_000, 15_000];

/** `checking` right after the return, `unconfirmed` once every look found nothing. */
export type PaymentStage = 'idle' | 'checking' | 'unconfirmed';

export interface PaymentTrip {
  stage: PaymentStage;
  open: (url: string) => Promise<void>;
  /** Opens the provider's page when its app was tried and did not help; null when it was not. */
  openPage: (() => Promise<void>) | null;
  /** The money is in: nothing to wait for any more. */
  settle: () => void;
}

/** True when the tab is already closed again (iOS waits for that; Android answers at once). */
async function openTab(url: string): Promise<boolean> {
  try {
    return (await openBrowserAsync(url)).type !== 'opened';
  } catch {
    // No browser with tabs on the phone: the plain link still works.
    await Linking.openURL(url);
    return false;
  }
}

/** `check` reads again whatever the payment changes; it runs a few times after each return. */
export function usePaymentTrip(check: () => void): PaymentTrip {
  const [stage, setStage] = useState<PaymentStage>('idle');
  const [page, setPage] = useState<string | null>(null);
  const away = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const latest = useRef(check);
  useEffect(() => {
    latest.current = check;
  }, [check]);

  const stop = useCallback(() => {
    for (const timer of timers.current.splice(0)) clearTimeout(timer);
  }, []);

  const back = useCallback(() => {
    if (!away.current) return;
    away.current = false;
    stop();
    setStage('checking');
    timers.current = CHECKS_MS.map((delay, index) =>
      setTimeout(() => {
        latest.current();
        if (index === CHECKS_MS.length - 1) setStage('unconfirmed');
      }, delay),
    );
  }, [stop]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') back();
    });
    return () => {
      subscription.remove();
      stop();
    };
  }, [back, stop]);

  const leave = useCallback(
    async (go: () => Promise<boolean>) => {
      stop();
      setStage('idle');
      away.current = true;
      try {
        if (await go()) back();
      } catch (error) {
        away.current = false;
        throw error;
      }
    },
    [back, stop],
  );

  const open = useCallback(
    (url: string) =>
      leave(async () => {
        setPage(null);
        const app = clickAppUrl(url);
        if (app === null) {
          await Linking.openURL(url);
          return false;
        }
        try {
          // Rejects when nothing on the phone answers to click://: the app is not installed.
          await Linking.openURL(app);
        } catch {
          return openTab(url);
        }
        setPage(url);
        return false;
      }),
    [leave],
  );

  const settle = useCallback(() => {
    away.current = false;
    stop();
    setStage('idle');
    setPage(null);
  }, [stop]);

  return {
    stage,
    open,
    openPage: page === null ? null : () => leave(() => openTab(page)),
    settle,
  };
}
