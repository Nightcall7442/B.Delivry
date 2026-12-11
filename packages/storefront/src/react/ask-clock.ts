/**
 * The order screen's clock for the courier's questions, the same in both customer apps.
 */
import type { OrderStatus } from '@bazar/constants';
import type { SubstitutionAskDto } from '@bazar/types';
import { useEffect, useState } from 'react';

import { isAskOpen } from '../substitution-asks.js';

/** A clock reading older than this means the interval has not ticked yet: read the clock again. */
const STALE_MS = 1000;

/**
 * Ticks every second while a question is open, so the countdown moves and a question past its
 * deadline leaves the open ones for the summary at the same moment.
 */
export function useAskClock(
  asks: readonly SubstitutionAskDto[],
  status: OrderStatus | null,
): number {
  const [now, setNow] = useState(() => Date.now());
  const current = Date.now();
  // Decided on the clock as it is: `now` may be the reading from mount, minutes old.
  const ticking = status !== null && asks.some((ask) => isAskOpen(ask, status, current));
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ticking]);
  // While ticking, one reading per second keeps every question on the same second; the render that
  // starts the ticking (and any before the first tick) reads the clock itself.
  return ticking && current - now < STALE_MS ? now : current;
}
