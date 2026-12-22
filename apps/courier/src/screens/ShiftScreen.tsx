/**
 * The whole courier day on one screen: the map with the trip, the shift
 * switch, offer cards that count down, and the one big button for the
 * active delivery. A courier works this app with one thumb on a scooter,
 * so nothing here needs precision.
 */
import {
  Button,
  MapView,
  Receipt,
  Text,
  api,
  color,
  press,
  radius,
  scale,
  shadow,
  useAuth,
  type MapMarker,
  OrderChat,
} from '@bazar/mobile';
import { GROUND, HALL, SUBSTITUTION_TEXT, TONE, alpha, hallLight, plural } from '@bazar/storefront';
import { formatMoney } from '@bazar/utils/money';
import { formatUzPhone } from '@bazar/utils/phone';
import type { DeliveryDto, DeliveryOfferDto, OrderDto } from '@bazar/types';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text as RNText,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Paper, capital, sceneFont } from '@/components/scene';
import { StallLooks } from '@/components/StallLooks';
import { WeighingSheet } from '@/components/WeighingSheet';
import { doorLines } from '@/features/door';
import { useShift } from '@/features/shift';

const DEFAULT_CENTER = { lat: 41.3111, lng: 69.2797 };

const STEP: Record<DeliveryDto['status'], { title: string; hint: string; button: string | null }> =
  {
    PENDING: { title: 'Заказ ждёт', hint: '', button: null },
    SEARCHING: { title: 'Заказ ждёт', hint: '', button: null },
    ASSIGNED: {
      title: 'Едем к продавцу',
      hint: 'Заберите заказ у прилавка',
      button: 'Я у продавца',
    },
    AT_PICKUP: {
      title: 'У продавца',
      hint: 'Проверьте заказ и заберите пакеты',
      button: 'Забрал заказ',
    },
    PICKED_UP: {
      title: 'Везём клиенту',
      hint: 'Клиент видит вас на карте',
      button: 'Я у подъезда',
    },
    IN_TRANSIT: {
      title: 'Везём клиенту',
      hint: 'Клиент видит вас на карте',
      button: 'Я у подъезда',
    },
    AT_DROPOFF: { title: 'У клиента', hint: 'Спросите код из приложения', button: 'Доставил' },
    DELIVERED: { title: 'Доставлено', hint: '', button: null },
    FAILED: { title: 'Не доставлено', hint: '', button: null },
    CANCELLED: { title: 'Отменён', hint: '', button: null },
  };

export function ShiftScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [sheetHeight, setSheetHeight] = useState(0);
  const { user, signOut } = useAuth();
  const {
    courier,
    online,
    offers,
    active,
    siblings,
    position,
    background,
    busy,
    error,
    setOnline,
    accept,
    decline,
    advance,
    fail,
    reload,
  } = useShift();
  // Why the weighing sheet closed on its own (the order was cancelled or moved under it): the card
  // it lived on may be gone after the reload, so the reason is kept here, until tapped away or the
  // next delivery takes the card.
  const [notice, setNotice] = useState<{ text: string; deliveryId: string } | null>(null);
  useEffect(() => {
    if (active && notice && active.id !== notice.deliveryId) setNotice(null);
  }, [active, notice]);

  const markers: MapMarker[] = [
    ...(position ? [{ id: 'me', point: position, kind: 'courier' as const }] : []),
    ...(active?.pickupPoint
      ? [{ id: 'pickup', point: active.pickupPoint, kind: 'store' as const, label: 'Продавец' }]
      : []),
    ...(active?.dropoffPoint
      ? [{ id: 'dropoff', point: active.dropoffPoint, kind: 'home' as const }]
      : []),
  ];
  const center = position ?? active?.pickupPoint ?? courier?.lastLocation ?? DEFAULT_CENTER;

  return (
    <View style={s.root}>
      {/* The map ends under the sheet, whatever its height: a fixed 45 % left a dark band over a
          short sheet. */}
      <MapView
        center={center}
        zoom={13}
        markers={markers}
        inset={sheetHeight > 0 ? Math.min(0.6, sheetHeight / height) : 0.45}
      />

      <View style={[s.top, { paddingTop: insets.top + 8 }]}>
        <View style={s.shiftCard}>
          <View style={{ flex: 1 }}>
            <RNText style={s.name}>
              {courier ? `${courier.firstName}` : (user?.firstName ?? 'Курьер')}
            </RNText>
            <RNText style={s.meta}>
              {courier ? courierMeta(courier, online) : 'Аккаунт ждёт подтверждения оператором'}
            </RNText>
          </View>
          {/* The screen's main control: named, and big enough for a thumb on a moving scooter. */}
          <View style={s.shiftSwitch}>
            <RNText style={s.shiftLabel}>Смена</RNText>
            <Switch
              value={online}
              disabled={busy || !courier}
              onValueChange={(next) => void setOnline(next)}
              trackColor={{ false: TONE.inkSoft, true: HALL.pomegranate }}
              thumbColor={TONE.creamLight}
              accessibilityLabel={online ? 'Закончить смену' : 'Начать смену'}
              style={s.switch}
              {...WEB_THUMB}
            />
          </View>
        </View>
        {/* Under the shift card, over the map: clear of the sheet with the offers and the big button. */}
        {courier ? (
          <Pressable
            onPress={() => router.push('/history')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="История доставок и заработок"
            style={({ pressed }) => [s.historyLink, press.base, pressed && press.down]}
          >
            <Receipt size={18} color={HALL.ink} />
            <RNText style={s.historyText}>История</RNText>
          </Pressable>
        ) : null}
      </View>

      <View
        style={[s.sheet, { paddingBottom: insets.bottom + 16 }]}
        onLayout={(event) => setSheetHeight(event.nativeEvent.layout.height)}
      >
        <View style={s.grip} />
        <ScrollView contentContainerStyle={s.sheetContent} keyboardShouldPersistTaps="handled">
          {error ? <Text style={s.error}>{error}</Text> : null}
          {notice ? (
            <Pressable
              onPress={() => setNotice(null)}
              accessibilityRole="alert"
              accessibilityHint="Нажмите, чтобы скрыть"
            >
              <Text style={s.error}>{notice.text}</Text>
            </Pressable>
          ) : null}

          {active ? (
            <ActiveCard
              delivery={active}
              siblings={siblings}
              busy={busy}
              onAdvance={advance}
              onFail={fail}
              onGone={(text) => {
                setNotice({ text, deliveryId: active.id });
                reload().catch(() => undefined);
              }}
            />
          ) : offers.length > 0 ? (
            offers.map((offer) => (
              <OfferCard
                key={offer.deliveryId}
                offer={offer}
                busy={busy}
                onAccept={accept}
                onDecline={decline}
              />
            ))
          ) : (
            <Paper style={s.idle} flat>
              <RNText style={s.slipTitle}>{online ? 'Ждём заказы' : 'Смена не начата'}</RNText>
              <RNText style={s.aside}>
                {online
                  ? background
                    ? 'Заказы рядом с вами появятся здесь. Телефон можно убрать: о заказе придёт уведомление.'
                    : 'Заказы рядом с вами появятся здесь. Держите приложение открытым.'
                  : 'Включите переключатель наверху, чтобы получать заказы.'}
              </RNText>
            </Paper>
          )}

          <Pressable
            onPress={() => {
              void signOut().then(() => router.replace('/login'));
            }}
            style={s.signOut}
          >
            <RNText style={s.signOutText}>
              {user?.phone ? `${formatUzPhone(user.phone)} · ` : ''}
              <RNText style={s.signOutAction}>Выйти</RNText>
            </RNText>
          </Pressable>
          {/* Which build is installed: the first thing to check when a screen looks out of date. */}
          <RNText style={s.version}>v{Constants.expoConfig?.version ?? '?'}</RNText>
        </ScrollView>
      </View>
    </View>
  );
}

function OfferCard({
  offer,
  busy,
  onAccept,
  onDecline,
}: {
  offer: DeliveryOfferDto;
  busy: boolean;
  onAccept: (offer: DeliveryOfferDto) => void;
  onDecline: (offer: DeliveryOfferDto) => void;
}) {
  const [left, setLeft] = useState(() => secondsLeft(offer.expiresAt));
  useEffect(() => {
    const timer = setInterval(() => setLeft(secondsLeft(offer.expiresAt)), 500);
    return () => clearInterval(timer);
  }, [offer.expiresAt]);

  return (
    <Paper style={s.offer} flat>
      <View style={s.offerHead}>
        <RNText style={s.money}>{formatMoney(offer.payout.amount)}</RNText>
        <View style={s.timer}>
          <RNText style={s.timerText}>{left} с</RNText>
        </View>
      </View>
      <RNText style={s.slipTitle}>{offer.storeName}</RNText>
      <RNText style={s.muted} numberOfLines={1}>
        {offer.pickupAddress}
      </RNText>
      <RNText style={s.muted} numberOfLines={1}>
        → {offer.dropoffAddress}
      </RNText>
      <RNText style={s.trip}>
        {(offer.distanceMeters / 1000).toFixed(1)} км · {offer.itemCount} поз. ·{' '}
        {Math.max(1, Math.round(offer.weightGrams / 1000))} кг
      </RNText>
      <View style={s.offerActions}>
        <Button
          label="Пропустить"
          variant="secondary"
          style={{ flex: 1, minWidth: 124 }}
          disabled={busy}
          onPress={() => onDecline(offer)}
        />
        <Button
          label="Принять"
          style={{ flex: 2 }}
          disabled={busy}
          onPress={() => onAccept(offer)}
        />
      </View>
    </Paper>
  );
}

function ActiveCard({
  delivery,
  siblings,
  busy,
  onAdvance,
  onFail,
  onGone,
}: {
  delivery: DeliveryDto;
  siblings: DeliveryDto[];
  busy: boolean;
  onAdvance: (handoverCode?: string) => void;
  onFail: (reason: string) => void;
  /** The order left the stall while the scale sheet was open: the shift is read again. */
  onGone: (reason: string) => void;
}) {
  const step = STEP[delivery.status];
  const atDoor = delivery.status === 'AT_DROPOFF';
  const needsCode = atDoor && delivery.proofType === 'CODE';
  const [code, setCode] = useState('');
  const [weighing, setWeighing] = useState(false);
  const [chat, setChat] = useState(false);
  const [failing, setFailing] = useState(false);
  const toPickup = delivery.status === 'ASSIGNED' || delivery.status === 'AT_PICKUP';

  // At the stall the button first opens the scale sheet; "picked up" follows the save.
  if (weighing) {
    return (
      <Paper style={s.active} flat>
        {/* Keyed by order: another order on this card starts a fresh sheet, never one with the
            last order's lines, questions or a late response still landing. */}
        <WeighingSheet
          key={delivery.orderId}
          orderId={delivery.orderId}
          busy={busy}
          onDone={() => {
            setWeighing(false);
            onAdvance();
          }}
          onGone={(reason) => {
            setWeighing(false);
            onGone(reason);
          }}
        />
        <Pressable onPress={() => setWeighing(false)} style={{ alignSelf: 'center', padding: 8 }}>
          <RNText style={s.link}>Назад</RNText>
        </Pressable>
      </Paper>
    );
  }

  return (
    <Paper style={s.active} flat>
      <RNText style={s.payout}>Заказ · {formatMoney(delivery.payout.amount)} за доставку</RNText>
      <RNText style={s.stepTitle}>{step.title}</RNText>
      <RNText style={s.muted}>{step.hint}</RNText>

      <View style={s.addressBlock}>
        <RNText style={s.label}>{toPickup ? 'Куда ехать' : 'Адрес клиента'}</RNText>
        <RNText style={s.address}>
          {toPickup ? delivery.pickupAddress : delivery.dropoffAddress}
        </RNText>
        {siblings.length > 0 && toPickup ? (
          <Text role="muted" style={{ color: HALL.ink, marginTop: 4 }}>
            Одной поездкой · ещё {siblings.length}:{' '}
            {siblings.map((row) => row.pickupAddress).join('; ')}
          </Text>
        ) : null}
      </View>
      {/* Before the handover: what to take at the door, as the server books it. */}
      {doorLines([delivery, ...siblings]).map((line) => (
        <RNText key={line} style={s.due}>
          {line}
        </RNText>
      ))}
      {toPickup ? <PickupNotes orderId={delivery.orderId} /> : null}
      {toPickup ? siblings.map((row) => <PickupNotes key={row.id} orderId={row.orderId} />) : null}
      {/* At the counter: customers' «Покажите товар» for this stall, one shot each. */}
      {delivery.status === 'AT_PICKUP' ? <StallLooks trip={[delivery, ...siblings]} /> : null}

      <Pressable onPress={() => setChat((v) => !v)} style={{ marginTop: 8 }} hitSlop={6}>
        <RNText style={s.link}>{chat ? 'Скрыть чат' : 'Чат с клиентом'}</RNText>
      </Pressable>
      {chat ? (
        <View style={{ marginTop: 8 }}>
          <OrderChat orderId={delivery.orderId} me="COURIER" onClose={() => setChat(false)} />
        </View>
      ) : null}

      {needsCode ? (
        <TextInput
          value={code}
          onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 8))}
          placeholder="Код от клиента"
          placeholderTextColor={color.inkFaint}
          keyboardType="number-pad"
          style={s.codeInput}
        />
      ) : null}

      {/* Nothing to collect: the order fails here with the reason, the customer is refunded. */}
      {toPickup ? (
        <Pressable onPress={() => setFailing((v) => !v)} style={{ marginTop: 8 }} hitSlop={6}>
          <RNText style={s.link}>{failing ? 'Всё-таки собрать' : 'Не собрать'}</RNText>
        </Pressable>
      ) : null}
      {failing && toPickup ? (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
          <Button
            label="Ничего нет"
            variant="secondary"
            disabled={busy}
            onPress={() => onFail('Нет товара')}
            style={{ flex: 1 }}
          />
          <Button
            label="Магазин закрыт"
            variant="secondary"
            disabled={busy}
            onPress={() => onFail('Магазин закрыт')}
            style={{ flex: 1 }}
          />
        </View>
      ) : null}
      {failing && toPickup ? (
        <Text role="muted" style={{ color: HALL.ink, marginTop: 6 }}>
          Нет одной-двух позиций? Не отменяйте: «Забрал заказ» → отметьте «Нет у продавца»,
          остальное довезите.
        </Text>
      ) : null}

      {step.button ? (
        <Button
          label={busy ? 'Секунду…' : step.button}
          disabled={busy || (needsCode && code.length < 4)}
          onPress={() =>
            delivery.status === 'AT_PICKUP'
              ? setWeighing(true)
              : onAdvance(needsCode ? code : undefined)
          }
          style={{ marginTop: 12 }}
        />
      ) : null}
    </Paper>
  );
}

/** What the customer told the stall, and what to do if something is out. */
function PickupNotes({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<OrderDto | null>(null);
  useEffect(() => {
    api()
      .orders.get(orderId)
      .then(setOrder)
      .catch(() => undefined);
  }, [orderId]);
  if (!order) return null;
  return (
    <View style={[s.addressBlock, s.asks]}>
      <RNText style={s.label}>Клиент просит</RNText>
      {order.vendorComment ? (
        <Text role="body" style={{ color: HALL.ink }}>
          {order.vendorComment}
        </Text>
      ) : null}
      <Text role="muted" style={{ color: HALL.ink }}>
        {SUBSTITUTION_TEXT[order.substitutionPolicy].courier}
      </Text>
      {order.recipientPhone ? (
        <Text
          role="caption"
          style={s.call}
          onPress={() => Linking.openURL(`tel:${order.recipientPhone}`)}
        >
          Получатель{order.recipientName ? ` ${order.recipientName}` : ''} · позвонить ·{' '}
          {order.recipientPhone}
        </Text>
      ) : null}
      {order.customer?.phone ? (
        <Text
          role="caption"
          style={s.call}
          onPress={() => Linking.openURL(`tel:${order.customer?.phone}`)}
        >
          Позвонить {order.recipientPhone ? 'заказчику' : 'клиенту'} · {order.customer.phone}
        </Text>
      ) : null}
    </View>
  );
}

const secondsLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 1000));

// The sheet is paper in either theme: these colours are HALL/TONE, not the themed `color`.
const s = StyleSheet.create({
  // Under the map while its tiles load: the hall's own dark.
  root: { flex: 1, backgroundColor: GROUND[hallLight()].deep },
  // Box-none: the strip beside the history pill is still the map's to pan.
  top: { position: 'absolute', left: 12, right: 12, top: 0, pointerEvents: 'box-none' },
  // Kraft lifted over the map: the courier's name in serif, the day's numbers in Manrope.
  shiftCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: TONE.kraft,
    borderRadius: radius.paper,
    paddingHorizontal: 16,
    paddingVertical: 12,
    ...shadow.paper,
  },
  shiftSwitch: { alignItems: 'center', gap: 4 },
  shiftLabel: { ...capital, color: TONE.inkSoft },
  // Larger than the platform's default switch: it starts and ends the working day.
  switch: { transform: [{ scale: 1.25 }] },
  name: { fontFamily: sceneFont.display, ...scale.title, color: HALL.ink },
  meta: {
    fontFamily: sceneFont.ui,
    ...scale.body,
    color: TONE.inkSoft,
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  // A paper pill lifted over the map, a full thumb tall, at the right edge under the shift card.
  historyLink: {
    alignSelf: 'flex-end',
    marginTop: 8,
    height: 44,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: radius.pill,
    backgroundColor: HALL.cream,
    borderWidth: 1,
    borderColor: TONE.paperEdge,
    ...shadow.paper,
  },
  historyText: { fontFamily: sceneFont.uiHeavy, ...scale.body, color: HALL.ink },
  // A sheet of paper over the map, with a plain edge: the perforated one belongs to receipts.
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '58%',
    backgroundColor: HALL.cream,
    borderTopLeftRadius: radius.paper,
    borderTopRightRadius: radius.paper,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: TONE.paperEdge,
    ...shadow.paper,
  },
  grip: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: TONE.paperEdge,
    marginTop: 8,
  },
  sheetContent: { padding: 16, gap: 12 },
  // Slips on the sheet: the same paper one step lit, lying flat.
  idle: { gap: 4, backgroundColor: TONE.creamLight },
  error: { color: HALL.pomegranate, fontFamily: sceneFont.ui, ...scale.body },
  slipTitle: { fontFamily: sceneFont.display, ...scale.title, color: HALL.ink },
  stepTitle: { fontFamily: sceneFont.display, ...scale.headline, color: HALL.ink, marginTop: 2 },
  // An aside from the bazaar, said aloud: Alegreya italic.
  aside: { fontFamily: sceneFont.italic, ...scale.lead, color: TONE.inkSoft },
  muted: { fontFamily: sceneFont.ui, ...scale.body, color: TONE.inkSoft },
  trip: {
    fontFamily: sceneFont.ui,
    ...scale.body,
    color: TONE.inkSoft,
    fontVariant: ['tabular-nums'],
  },
  label: { ...capital, color: TONE.inkSoft },
  payout: { ...capital, color: TONE.inkSoft, fontVariant: ['tabular-nums'] },
  address: { fontFamily: sceneFont.ui, ...scale.lead, color: HALL.ink, marginTop: 2 },
  // The money to take at the door: read at a glance with the bag in one hand.
  due: {
    fontFamily: sceneFont.heavy,
    ...scale.lead,
    color: HALL.ink,
    fontVariant: ['tabular-nums'],
    marginTop: 8,
  },
  // Lead, not body: one thumb on a scooter — the link keeps the height it had in Caveat.
  link: {
    fontFamily: sceneFont.uiHeavy,
    ...scale.lead,
    color: HALL.pomegranate,
    textDecorationLine: 'underline',
  },
  // The offer is the chosen slip: an ochre edge. Pomegranate stays on its button.
  offer: { gap: 4, backgroundColor: TONE.creamLight, borderColor: HALL.ochre, borderWidth: 1.5 },
  offerHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  money: {
    fontFamily: sceneFont.heavy,
    ...scale.headline,
    color: HALL.ink,
    fontVariant: ['tabular-nums'],
  },
  // The countdown as a rubber stamp in ink.
  timer: {
    borderWidth: 2,
    borderColor: HALL.ink,
    borderRadius: radius.paper,
    paddingHorizontal: 10,
    paddingVertical: 3,
    transform: [{ rotate: '-4deg' }],
  },
  timerText: {
    fontFamily: sceneFont.heavy,
    ...scale.body,
    color: HALL.ink,
    fontVariant: ['tabular-nums'],
  },
  offerActions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  active: { gap: 4, backgroundColor: TONE.creamLight },
  addressBlock: {
    marginTop: 8,
    backgroundColor: TONE.kraft,
    borderRadius: radius.paper,
    padding: 12,
    gap: 2,
  },
  // What the customer asked for: an ochre wash instead of kraft.
  asks: { backgroundColor: alpha(HALL.ochre, 0.16) },
  call: { color: TONE.inkSoft, fontVariant: ['tabular-nums'] },
  // A line to write on: kraft wash, dashed rule underneath; the code in big tabular figures.
  codeInput: {
    marginTop: 8,
    height: 56,
    borderRadius: radius.paper,
    borderBottomWidth: 2,
    borderStyle: 'dashed',
    borderColor: TONE.paperEdge,
    backgroundColor: alpha(TONE.kraft, 0.45),
    paddingHorizontal: 16,
    fontSize: scale.headline.fontSize,
    letterSpacing: 6,
    color: HALL.ink,
    fontFamily: sceneFont.heavy,
    fontVariant: ['tabular-nums'],
  },
  signOut: { alignSelf: 'center', paddingVertical: 8 },
  version: {
    fontFamily: sceneFont.ui,
    fontSize: 12,
    color: TONE.inkSoft,
    alignSelf: 'center',
    paddingBottom: 8,
  },
  signOutAction: {
    fontFamily: sceneFont.uiHeavy,
    color: HALL.pomegranate,
    textDecorationLine: 'underline',
  },
  signOutText: {
    fontFamily: sceneFont.ui,
    ...scale.body,
    color: TONE.inkSoft,
    fontVariant: ['tabular-nums'],
  },
});

const WEB_THUMB = { activeThumbColor: TONE.creamLight } as object;

/** «★ 4.9 · 12 доставок · на смене»; a newcomer has no rating to show yet. */
export function courierMeta(
  courier: { rating: number; completedOrders: number },
  online: boolean,
): string {
  const state = online ? 'на смене' : 'не на смене';
  if (courier.completedOrders === 0) return `первая смена впереди · ${state}`;
  return `★ ${courier.rating.toFixed(1)} · ${courier.completedOrders} ${plural(courier.completedOrders, 'доставка', 'доставки', 'доставок')} · ${state}`;
}
