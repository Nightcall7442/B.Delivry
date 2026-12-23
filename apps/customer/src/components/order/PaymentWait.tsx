/**
 * What the customer reads on coming back from the provider: the payment is being checked, then, if
 * it has not come, not to pay twice — and the way to the provider's page if its app did not help.
 */
import { Button, Text, color, useT } from '@bazar/mobile';
import { View } from 'react-native';

import type { PaymentTrip } from '@/lib/pay';

export function PaymentWait({ trip, onFailed }: { trip: PaymentTrip; onFailed: () => void }) {
  const t = useT();
  if (trip.stage === 'idle') return null;
  const { openPage } = trip;
  return (
    <View style={{ marginTop: 8, gap: 8 }} accessibilityLiveRegion="polite">
      <Text role="caption">
        {t(trip.stage === 'checking' ? 'pay.checking' : 'pay.unconfirmed')}
      </Text>
      {trip.stage === 'unconfirmed' && openPage ? (
        <Button
          label={t('pay.openPage')}
          style={{ height: 44, backgroundColor: color.sand200 }}
          onPress={() => void openPage().catch(onFailed)}
        />
      ) : null}
    </View>
  );
}
