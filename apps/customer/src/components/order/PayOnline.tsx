/**
 * The pay card on the order screen: the amount and a button per configured provider. A payment that
 * could not be opened says so and leaves the buttons there, rather than a tap that does nothing.
 */
import { Button, Text, api, color, radius, useT } from '@bazar/mobile';
import { payDueKey, startOnlinePayment, type OnlineProvider } from '@bazar/storefront';
import { useOnlineProviders } from '@bazar/storefront/react';
import type { OrderDto } from '@bazar/types';
import { useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';

import { usePaymentTrip } from '@/lib/pay';

import { PaymentWait } from './PaymentWait';

export function PayOnline({ order, onCheck }: { order: OrderDto; onCheck: () => void }) {
  const t = useT();
  const providers = useOnlineProviders(api);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const trip = usePaymentTrip(onCheck);

  const fail = () => {
    setFailed(true);
    AccessibilityInfo.announceForAccessibility(t('order.payFailed'));
  };

  const pay = async (provider: OnlineProvider) => {
    setBusy(true);
    setFailed(false);
    try {
      const url = await startOnlinePayment(
        api(),
        order.id,
        provider,
        `bazar-customer://order/${order.id}`,
      );
      if (url === null) throw new Error('No payment link');
      await trip.open(url);
    } catch {
      fail();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.card}>
      <Text role="body" style={{ fontWeight: '500' }}>
        {t(payDueKey(order), { amount: t.money(order.totals.total.amount) })}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        {providers.map((option) => (
          <Button
            key={option.id}
            label={option.title}
            disabled={busy || trip.stage === 'checking'}
            style={{ flex: 1, height: 44 }}
            onPress={() => void pay(option.id)}
          />
        ))}
      </View>
      <PaymentWait trip={trip} onFailed={fail} />
      {failed ? (
        <Text role="caption" style={{ marginTop: 8 }}>
          {t('order.payFailed')}
        </Text>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    marginTop: 12,
    backgroundColor: color.saffron100,
    borderRadius: radius.paper,
    padding: 12,
  },
});
