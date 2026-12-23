/** Bazar Plus: one screen, one price, three promises. */
import { PLUS } from '@bazar/constants';
import { isApiError } from '@bazar/api-client';
import { Button, Panel, Text, api, color, useAuth, useLocale } from '@bazar/mobile';

import { Ornament } from '@/components/ui/Ornament';
import { plusActive } from '@bazar/storefront';
import { useOnlineProviders } from '@bazar/storefront/react';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { scene } from '@/components/bazar';
import { Shell } from '@/components/ui/Shell';
import { PaymentWait } from '@/components/order/PaymentWait';
import { usePaymentTrip } from '@/lib/pay';

const PERKS = ['plus.perk1', 'plus.perk2', 'plus.perk3'] as const;

export default function PlusRoute() {
  const router = useRouter();
  const { t } = useLocale();
  const { user, ready, refresh } = useAuth();
  const [balance, setBalance] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trip = usePaymentTrip(() => void refresh().catch(() => undefined));
  const { settle } = trip;
  const active = plusActive(user);
  const providers = useOnlineProviders(api, Boolean(user));
  const price = t.money(PLUS.PRICE_MINOR);

  useEffect(() => {
    if (!user) return;
    api()
      .payments.balance()
      .then((wallet) => setBalance(wallet.amount))
      .catch(() => setBalance(0));
  }, [user]);

  // A new end date is the payment itself: nothing left to check.
  useEffect(() => settle(), [user?.plusUntil, settle]);

  const buy = async (method: 'BALANCE' | 'ONLINE', provider?: 'payme' | 'click') => {
    if (!user?.customerId) return;
    setBusy(true);
    setError(null);
    try {
      const payment = await api().payments.buyPlus(user.customerId, {
        method,
        ...(provider ? { provider } : {}),
        returnUrl: 'bazar-customer://plus',
      });
      if (payment.confirmationUrl) {
        await trip.open(payment.confirmationUrl);
      }
      await refresh();
    } catch (cause) {
      setError(isApiError(cause) ? cause.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const until = user?.plusUntil ? t.date(user.plusUntil) : '';

  return (
    <Shell
      back="history"
      expanded
      header={
        <Text role="display" style={{ color: scene.cream }}>
          {t('plus.title')}
          <Text role="display" style={{ color: scene.ochreLight }}>
            .
          </Text>
        </Text>
      }
    >
      <Text role="muted" style={{ marginTop: 4 }}>
        {t('plus.tagline', { price })}
      </Text>
      <Panel style={{ marginTop: 16, padding: 14, gap: 8, overflow: 'hidden' }}>
        <Ornament color={color.saffron500} opacity={0.12} />
        {PERKS.map((key) => (
          <Text key={key} role="body">
            ✓ {t(key)}
          </Text>
        ))}
      </Panel>
      {active ? (
        <Text role="title" style={{ marginTop: 16, color: color.brand600 }}>
          {t('plus.activeUntil', { date: until })}
        </Text>
      ) : null}
      {!ready ? null : !user ? (
        <Button
          label={t('common.signIn')}
          style={{ marginTop: 16 }}
          onPress={() => router.push({ pathname: '/login', params: { next: '/plus' } })}
        />
      ) : (
        <View style={{ marginTop: 16, gap: 8 }}>
          <Text role="caption">
            {active ? t('plus.extend', { price }) : t('plus.buy', { price })}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {providers.map((option) => (
              <Button
                key={option.id}
                label={option.title}
                disabled={busy || trip.stage === 'checking'}
                style={{ flex: 1, height: 44 }}
                onPress={() => void buy('ONLINE', option.id)}
              />
            ))}
          </View>
          {balance !== null && balance >= PLUS.PRICE_MINOR ? (
            <Button
              label={t('plus.fromBalance', { balance: t.money(balance) })}
              disabled={busy || trip.stage === 'checking'}
              style={{ height: 44, backgroundColor: color.sand200 }}
              onPress={() => void buy('BALANCE')}
            />
          ) : balance !== null ? (
            <Text role="caption">{t('plus.notEnough', { balance: t.money(balance) })}</Text>
          ) : null}
          <PaymentWait trip={trip} onFailed={() => setError(t('common.error'))} />
          {error ? (
            <Text role="caption" style={{ color: color.danger }}>
              {error}
            </Text>
          ) : null}
        </View>
      )}
    </Shell>
  );
}
