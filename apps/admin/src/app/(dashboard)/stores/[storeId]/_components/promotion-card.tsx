'use client';

import { PROMOTION } from '@bazar/constants';
import { PAYMENT_STATUS_TEXT } from '@bazar/storefront';
import { useOnlineProviders } from '@bazar/storefront/react';
import { formatMoney } from '@bazar/utils/money';

import { deskDate } from '@/features/labels';
import { api } from '@/lib/api';

import { useStallAction } from '../_hooks/use-stall-action';
import type { StallCardProps } from './stall-card';

/**
 * Paid placement: a week on top of the home list, paid like Plus through Payme or Click. Not from
 * the wallet: a balance is spent only by its owner, and the desk only runs the stall, it does not
 * own its money.
 */
export function PromotionCard({ store, onChange, say }: StallCardProps) {
  const { busy, run } = useStallAction(say);
  const providers = useOnlineProviders(api);
  const live = store.promotedUntil !== null && Date.parse(store.promotedUntil) > Date.now();
  const buy = (provider: 'payme' | 'click') =>
    run(async () => {
      const payment = await api().payments.promote(store.id, {
        method: 'ONLINE',
        provider,
        returnUrl: window.location.href,
      });
      if (payment.confirmationUrl) window.location.href = payment.confirmationUrl;
      else if (payment.status === 'CAPTURED') {
        say('Оплачено — точка поднята');
        onChange();
      } else say(`Платёж: ${PAYMENT_STATUS_TEXT[payment.status].toLowerCase()}`);
    }, 'Оплата не прошла — попробуйте позже');
  return (
    <div className="card mt-3 flex flex-wrap items-center gap-3 p-4">
      {/* The title takes the whole row on a phone; the buttons wrap under it. */}
      <div className="min-w-[16rem] flex-1">
        <div className="font-display text-lead font-bold">Реклама: первое место на главной</div>
        <div className="text-xs tabular-nums text-ink-muted">
          {live
            ? `Поднята до ${deskDate(store.promotedUntil!)} · пометка «Реклама» у покупателя`
            : `${PROMOTION.DAYS} дней первым в списке точек за ${formatMoney(PROMOTION.PRICE_MINOR)}`}
        </div>
      </div>
      {providers.map((option) => (
        <button
          key={option.id}
          type="button"
          className="btn-primary"
          disabled={busy}
          onClick={() => void buy(option.id)}
        >
          {option.title}
        </button>
      ))}
    </div>
  );
}
