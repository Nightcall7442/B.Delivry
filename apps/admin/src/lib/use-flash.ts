'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** How long a passing note stays: long enough to read a sentence, short enough not to go stale. */
export const FLASH_MS = 2500;

/**
 * The line under a page's title that says what just happened. `say` shows a passing note, gone
 * after `ms`; `pin` shows one that stays until the next — a load that failed is still true in three
 * seconds. Each note replaces the last and restarts the clock, so an earlier timer never cuts a
 * later note short.
 */
export function useFlash(ms: number = FLASH_MS): {
  note: string | null;
  say: (text: string) => void;
  pin: (text: string) => void;
} {
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const pin = useCallback((text: string) => {
    clearTimeout(timer.current);
    setNote(text);
  }, []);
  const say = useCallback(
    (text: string) => {
      clearTimeout(timer.current);
      setNote(text);
      timer.current = setTimeout(() => setNote(null), ms);
    },
    [ms],
  );
  return { note, say, pin };
}
