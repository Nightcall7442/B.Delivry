'use client';

import { useState } from 'react';

import { apiErrorText } from '@/lib/api';

/**
 * One request at a time from a card of the stall page: `busy` while it runs (the card's buttons
 * wait), and a refusal said in the desk's words, `failed` naming what did not happen.
 */
export function useStallAction(say: (text: string) => void): {
  busy: boolean;
  run: (action: () => Promise<void>, failed: string) => Promise<void>;
} {
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>, failed: string) => {
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      say(apiErrorText(cause, failed));
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}
