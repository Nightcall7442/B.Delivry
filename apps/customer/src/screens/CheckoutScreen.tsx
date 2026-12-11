/**
 * Checkout for one stall: address, door details, when, how to pay, the total —
 * and a single button. The total is the API's quote, not a guess; the order is
 * the API's row, so the waiting screen is real from the first second.
 */
import {
  OVERRUN_PERCENT_DEFAULT,
  PAYMENT_METHOD,
  SUBSTITUTION_POLICY,
  type OverrunPercent,
  type PaymentMethod,
  type SubstitutionPolicy,
} from '@bazar/constants';
import {
  addressLabel,
  checkoutBillLimit,
  combineQuotes,
  defaultSubstitution,
  deliverySlots,
  describeOrderError,
  ensureServerAddress,
  forgottenProducts,
  haggleFor,
  hasWeighedLines,
  isOpenAt,
  isOtherCityRefusal,
  orderLine,
  orderReasonText,
  overrunChoices,
  paymentMethodText,
  plusActive,
  substitutionText,
  TOP_UP_KG,
  tr,
} from '@bazar/storefront';
import type { HaggleDto, OrderQuoteDto } from '@bazar/types';
import { useRouter } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { caps, scene } from '@/components/bazar';
import { ui, Glyph } from '@/components/ui/Page';

import {
  Banknote,
  Button,
  Card,
  Check,
  Chip,
  Field,
  Home,
  Line,
  Panel,
  Photo,
  Row,
  Smartphone,
  Text,
  api,
  color,
  radius,
  useAuth,
  useLocale,
  Wallet,
} from '@bazar/mobile';
import { FreeDeliveryBar } from '@/components/shop/FreeDeliveryBar';
import { Shell } from '@/components/ui/Shell';

import { useAddress } from '@/features/address/store';
import {
  groupByStore,
  useCartActions,
  useCartNotes,
  useCartQuantities,
} from '@/features/cart/store';
import { useOrderList } from '@/features/orders/store';
import { getStore, listProducts, listProductsByIds } from '@/lib/catalog';
import { useData, useList } from '@/lib/use-data';

const SUBSTITUTION_OPTIONS = [
  SUBSTITUTION_POLICY.CALL,
  SUBSTITUTION_POLICY.REPLACE,
  SUBSTITUTION_POLICY.REMOVE,
] as const;

const METHODS: ReadonlyArray<{ method: PaymentMethod; icon: ReactNode }> = [
  { method: PAYMENT_METHOD.CASH, icon: <Banknote color={color.brand600} /> },
  { method: PAYMENT_METHOD.CARD, icon: <Card color={color.brand600} /> },
  { method: PAYMENT_METHOD.ONLINE, icon: <Smartphone color={color.brand600} /> },
];

export function CheckoutScreen({
  storeId,
  extraStoreIds = [],
}: {
  storeId: string;
  /** Cross-bazaar: the other stalls of this trip; empty for an ordinary checkout. */
  extraStoreIds?: readonly string[];
}) {
  const router = useRouter();
  const { locale, t } = useLocale();
  const substitution = substitutionText(locale);
  const { user, ready: authReady } = useAuth();
  const { address, setAddress } = useAddress();
  const quantities = useCartQuantities();
  const { clear, setQuantity } = useCartActions();
  const { notes } = useCartNotes();
  const { orders: pastOrders } = useOrderList();
  // Agreed (haggled) prices: the quote already uses them; the lines should show the same.
  const [haggles, setHaggles] = useState<HaggleDto[]>([]);
  useEffect(() => {
    if (!user) return;
    api()
      .haggle.mine()
      .then(setHaggles)
      .catch(() => undefined);
  }, [user]);
  // A haggled price stands where it is below the line's own (list or quantity price), as the
  // order prices it.
  const lineTotal = (line: {
    product: { id: string };
    quantity: number;
    unitPrice: { amount: number };
    total: { amount: number };
  }) => {
    const agreed = haggleFor(haggles, line.product.id);
    return agreed?.status === 'ACCEPTED' && agreed.offeredPrice
      ? Math.round(Math.min(agreed.offeredPrice.amount, line.unitPrice.amount) * line.quantity)
      : line.total.amount;
  };

  const store = useData(() => getStore(storeId), [storeId]);
  const extraKey = extraStoreIds.join(',');
  const extraStores = useList(
    () =>
      Promise.all(extraStoreIds.map((id) => getStore(id))).then((rows) =>
        rows.filter((r) => r !== null),
      ),
    [extraKey],
  );
  const products = useList(
    () =>
      Promise.all([storeId, ...extraStoreIds].map((id) => listProducts({ storeId: id }))).then(
        (lists) => lists.flat(),
      ),
    [storeId, extraKey],
  );
  const allGroups = useMemo(() => groupByStore(products, quantities), [products, quantities]);
  const group = useMemo(
    () => allGroups.find((g) => g.storeId === storeId) ?? null,
    [allGroups, storeId],
  );
  // Followers of a cross-bazaar trip, in the order the link named them.
  const followers = useMemo(
    () =>
      extraStores.flatMap((row) => {
        const g = allGroups.find((entry) => entry.storeId === row.id);
        return g && g.lines.length > 0 ? [{ store: row, group: g }] : [];
      }),
    [extraStores, allGroups],
  );
  // Each line with its wish for the stall («без кости»), when the customer left one.
  const toItems = useCallback(
    (g: { lines: { product: { id: string }; quantity: number }[] } | null) =>
      g?.lines.map((line) => orderLine(line.product.id, line.quantity, notes)) ?? [],
    [notes],
  );
  const items = useMemo(() => toItems(group), [group, toItems]);
  const groupStores = useMemo(
    () => [
      { storeId, items },
      ...followers.map((f) => ({ storeId: f.store.id, items: toItems(f.group) })),
    ],
    [storeId, items, followers, toItems],
  );
  // B2B: pay by invoice once an operator approved the company.
  const [business, setBusiness] = useState(false);
  useEffect(() => {
    if (!user?.customerId) return;
    api()
      .customers.me()
      .then((me) => setBusiness(me.businessApprovedAt !== null && me.creditLimit > 0))
      .catch(() => undefined);
  }, [user?.customerId]);

  const [payment, setPayment] = useState<PaymentMethod>(PAYMENT_METHOD.CASH);
  const [slot, setSlot] = useState<string | null>(null);
  // A window is offered only when every store of the trip is open at its start — as the API decides.
  const tripStores = useMemo(
    () => (store ? [store, ...followers.map((f) => f.store)] : []),
    [store, followers],
  );
  // No stores yet, no windows: an unfiltered row would flash windows the stores cannot serve.
  // The windows follow the clock: every minute and when the app comes back to the front, so a screen left open
  // never keeps a window that has already started (the API refuses one anyway).
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setClock(Date.now()), 60_000);
    const wake = AppState.addEventListener('change', (state) => {
      if (state === 'active') setClock(Date.now());
    });
    return () => {
      clearInterval(tick);
      wake.remove();
    };
  }, []);
  const slots = useMemo(
    () => (tripStores.length > 0 ? deliverySlots(new Date(clock), locale, tripStores) : []),
    [clock, locale, tripStores],
  );
  const openNow =
    tripStores.length > 0 && tripStores.every((row) => isOpenAt(row, new Date(clock)));
  // «As soon as possible» exists only while the stores are open; at night the first window they
  // can serve is chosen instead, so the button is never dead when there is a way to order.
  useEffect(() => {
    if (tripStores.length === 0) return;
    if (slot === null ? openNow : slots.some((option) => option.startsAt === slot)) return;
    setSlot(openNow ? null : (slots[0]?.startsAt ?? null));
  }, [tripStores.length, openNow, slot, slots]);
  const [comment, setComment] = useState('');
  const [vendorComment, setVendorComment] = useState('');
  // "Заказ родителям": somebody else opens the door.
  const [forSomeone, setForSomeone] = useState(false);
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  // Pay from balance: cashback, refunds, referral bonuses. Charged after weighing.
  const [balance, setBalance] = useState(0);
  useEffect(() => {
    if (!user) return;
    api()
      .payments.balance()
      .then((wallet) => setBalance(wallet.amount))
      .catch(() => undefined);
  }, [user]);
  const [policy, setPolicy] = useState<SubstitutionPolicy>('CALL');
  // A shop swaps a missing item for the same thing; at a stall the seller calls first.
  useEffect(() => {
    if (store) setPolicy(defaultSubstitution(store));
  }, [store]);
  // Weighed goods come out a little heavier at the stall: how much more the customer accepts.
  const [overrun, setOverrun] = useState<OverrunPercent>(OVERRUN_PERCENT_DEFAULT);
  const [apartment, setApartment] = useState(address?.apartment ?? '');
  const [entrance, setEntrance] = useState(address?.entrance ?? '');
  const [quote, setQuote] = useState<OrderQuoteDto | null>(null);
  // A trip across stalls: each stall's own quote. The server holds each stall's order to its own
  // limit, so the limit is shown per stall, not as one number for the trip.
  const [stallQuotes, setStallQuotes] = useState<OrderQuoteDto[]>([]);
  const [quoting, setQuoting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The basket is from a stall in another city than the address: the only way on is out of it.
  const [otherCity, setOtherCity] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const here = `/checkout?store=${storeId}${extraKey ? `&stores=${extraKey}` : ''}`;

  // No account, no order: the API ties every order to a customer.
  useEffect(() => {
    if (authReady && !user) router.replace({ pathname: '/login', params: { next: here } });
  }, [authReady, user, router, here]);

  // Re-quote whenever the basket or the address changes; the API owns the numbers.
  useEffect(() => {
    if (!user || !store || !address || items.length === 0) {
      // Nothing to quote: an earlier refusal must not outlive the basket it was about.
      setQuote(null);
      setStallQuotes([]);
      setError(null);
      setOtherCity(false);
      setQuoting(false);
      return;
    }
    let alive = true;
    setQuoting(true);
    const request =
      followers.length > 0
        ? api()
            .orders.quoteGroup({
              point: address.point,
              stores: groupStores,
              ...(slot ? { scheduledFor: slot } : {}),
            })
            .then((quotes) => ({ combined: combineQuotes(quotes), parts: quotes }))
        : api()
            .orders.quote({
              storeId: store.id,
              point: address.point,
              items,
              ...(slot ? { scheduledFor: slot } : {}),
            })
            .then((single) => ({ combined: single, parts: [single] }));
    request
      .then((result) => {
        if (!alive) return;
        setQuote(result.combined);
        setStallQuotes(result.parts);
        setError(null);
        setOtherCity(false);
      })
      .catch((e) => {
        if (!alive) return;
        // A refused re-quote must not leave the last deliverable quote enabling the button.
        setQuote(null);
        setStallQuotes([]);
        setError(describeOrderError(e, locale));
        setOtherCity(isOtherCityRefusal(e));
      })
      .finally(() => alive && setQuoting(false));
    return () => {
      alive = false;
    };
  }, [user, store, address, items, followers.length, groupStores, locale, slot]);

  const orderLines = [...(group?.lines ?? []), ...followers.flatMap((f) => f.group.lines)];
  const weightKg = orderLines
    .filter((line) => line.product.unit === 'KG')
    .reduce((sum, line) => sum + line.quantity, 0);
  const totals = quote?.totals;
  // Every line of the trip, priced as the receipt shows it: what the weighed share is taken of.
  const pricedLines = orderLines.map((line) => ({
    unit: line.product.unit,
    total: lineTotal(line),
  }));
  const weighedGoods = hasWeighedLines(pricedLines);
  const stallLimits =
    followers.length > 0 && stallQuotes.length === followers.length + 1 && store
      ? [
          { store, lines: group?.lines ?? [] },
          ...followers.map((f) => ({ store: f.store, lines: f.group.lines })),
        ].flatMap((part, index) => {
          const partLines = part.lines.map((line) => ({
            unit: line.product.unit,
            total: lineTotal(line),
          }));
          const partQuote = stallQuotes[index];
          return partQuote && hasWeighedLines(partLines)
            ? [
                {
                  id: part.store.id,
                  name: tr(part.store.name, locale),
                  limit: checkoutBillLimit(partQuote.totals.total.amount, partLines, overrun),
                },
              ]
            : [];
        })
      : null;
  const deliverable = quote?.deliverable ?? false;
  // A disabled button explains nothing: it carries the reason itself.
  const blocker = quote && !deliverable ? orderReasonText(quote.reason, locale) : null;
  // Below the minimum the button says what is missing: the total beside the reason was above the
  // minimum (that is for goods; the total carries delivery) and read as a contradiction.
  const shortOf =
    quote && !deliverable && quote.reason?.includes('minimum')
      ? Math.max(0, quote.minOrder.amount - quote.totals.subtotal.amount)
      : 0;
  const subtotal = totals?.subtotal.amount ?? group?.subtotal.amount ?? 0;
  const total = totals?.total.amount ?? subtotal;
  const ready = Boolean(
    user && store && group && address && items.length > 0 && deliverable && !submitting && !quoting,
  );

  // Out of the basket and back to the counters near the address — the home screen lists only those.
  const leaveBasket = async () => {
    if (leaving) return;
    setLeaving(true);
    // The basket may hold goods of these stalls that checkout never loaded (sold out, past the
    // first page): they go too, or the stall would come back into the cart.
    const trip = new Set([storeId, ...extraStoreIds]);
    const known = orderLines.map((line) => line.product.id);
    const rest = await listProductsByIds(
      Object.keys(quantities).filter((id) => !known.includes(id)),
    )
      .then((rows) => rows.filter((row) => trip.has(row.storeId)).map((row) => row.id))
      .catch(() => []);
    clear([...known, ...rest]);
    router.replace('/');
  };

  const submit = async () => {
    if (!store || !group || !address) return;
    setSubmitting(true);
    setError(null);
    try {
      const home = { ...address, apartment: apartment.trim(), entrance: entrance.trim() };
      const addressId = await ensureServerAddress(api(), home, setAddress);
      const common = {
        addressId,
        paymentMethod: payment,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        ...(vendorComment.trim() ? { vendorComment: vendorComment.trim() } : {}),
        substitutionPolicy: policy,
        ...(weighedGoods ? { overrunPercent: overrun } : {}),
        ...(slot ? { scheduledFor: slot } : {}),
        ...(forSomeone && recipientPhone.trim()
          ? { recipientName: recipientName.trim(), recipientPhone: recipientPhone.trim() }
          : {}),
      };
      const order =
        followers.length > 0
          ? (await api().orders.createGroup({ ...common, stores: groupStores }))[0]!
          : await api().orders.create({ ...common, storeId: store.id, items });
      clear(
        [group, ...followers.map((f) => f.group)].flatMap((g) =>
          g.lines.map((line) => line.product.id),
        ),
      );
      router.replace({ pathname: '/order/[orderId]', params: { orderId: order.id } });
    } catch (e) {
      setError(describeOrderError(e, locale));
      setSubmitting(false);
    }
  };

  return (
    <Shell
      back="/cart"
      header={
        <Text role="display" style={{ color: scene.cream }}>
          {t('checkout.title')}
        </Text>
      }
      footer={
        <Button
          label={
            address
              ? quoting
                ? t('checkout.calculating')
                : shortOf > 0
                  ? t('checkout.shortOf', { amount: t.money(shortOf) })
                  : (blocker ?? (otherCity && error ? error : t('checkout.order')))
              : t('checkout.needAddress')
          }
          // A dead button carries its reason alone: a price beside it split onto a second line.
          {...(ready ? { trailing: t.money(total) } : {})}
          style={{ justifyContent: 'space-between' }}
          disabled={!ready}
          onPress={submit}
        />
      }
    >
      {error ? (
        <Text role="muted" style={{ color: color.danger, marginBottom: 8 }}>
          {error}
        </Text>
      ) : null}
      {otherCity && orderLines.length > 0 ? (
        <Button
          variant="secondary"
          label={t('checkout.otherCityAction')}
          disabled={leaving}
          onPress={() => void leaveBasket()}
          style={{ marginBottom: 12 }}
        />
      ) : null}
      {quote && !quote.deliverable ? (
        <Text role="muted" style={{ color: color.danger, marginBottom: 8 }}>
          {orderReasonText(quote.reason, locale) ?? quote.reason ?? t('checkout.undeliverable')}
          {quote.reason?.includes('minimum')
            ? t('checkout.minimum', { amount: t.money(quote.minOrder.amount) })
            : ''}
        </Text>
      ) : null}
      <Panel style={s.card}>
        <Row
          icon={<Home size={22} color={color.saffron600} />}
          tone="saffron"
          eyebrow={t('checkout.where')}
          title={address ? addressLabel(address.text) : t('home.setAddress')}
          onPress={() => router.push({ pathname: '/address', params: { next: here } })}
        />
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
          <Field
            style={{ flex: 1, height: 48 }}
            value={apartment}
            onChangeText={setApartment}
            placeholder={t('checkout.apartment')}
            keyboardType="number-pad"
          />
          <Field
            style={{ flex: 1, height: 48 }}
            value={entrance}
            onChangeText={setEntrance}
            placeholder={t('checkout.entrance')}
          />
        </View>
        <Field
          style={{ marginTop: 8, height: 72, alignItems: 'flex-start', paddingVertical: 12 }}
          value={comment}
          onChangeText={setComment}
          placeholder={t('checkout.courierComment')}
          multiline
        />
      </Panel>

      {user && balance > 0 ? (
        <Panel style={[s.card, s.balance]}>
          <Glyph icon={Wallet} size={36} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text role="body" style={{ fontWeight: '600' }}>
              {t('checkout.spendBalance')}
            </Text>
            <Text role="caption">
              {balance >= total
                ? t('checkout.balanceHave', { amount: t.money(balance) })
                : t('checkout.balanceShort', { amount: t.money(balance) })}
            </Text>
          </View>
          <Switch
            value={payment === PAYMENT_METHOD.BALANCE}
            disabled={balance < total}
            onValueChange={(on) => setPayment(on ? PAYMENT_METHOD.BALANCE : PAYMENT_METHOD.CASH)}
            trackColor={{ true: color.brand500, false: color.lineStrong }}
            thumbColor={color.white}
            accessibilityLabel={t('checkout.spendBalance')}
          />
        </Panel>
      ) : null}

      <Text role="title" style={s.head}>
        {t('checkout.when')}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ marginHorizontal: -16 }}
        contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingBottom: 4 }}
      >
        {openNow ? (
          <Chip
            label={`${t('checkout.asap')}${quote?.deliverable ? ` · ${t('common.eta', { minutes: quote.etaMinutes })}` : ''}`}
            active={slot === null}
            accessibilityRole="radio"
            onPress={() => setSlot(null)}
          />
        ) : null}
        {slots.map((option) => (
          <Chip
            key={option.id}
            label={option.label}
            active={slot === option.startsAt}
            accessibilityRole="radio"
            onPress={() => setSlot(option.startsAt)}
          />
        ))}
      </ScrollView>
      {!openNow && tripStores.length > 0 ? (
        <Text role="muted" style={{ marginTop: 8 }}>
          {t(slots.length > 0 ? 'checkout.closedPickSlot' : 'checkout.noWindows')}
        </Text>
      ) : null}
      {slot ? (
        <Text role="caption" style={{ marginTop: 8 }}>
          {t('checkout.slotHint')}
        </Text>
      ) : null}

      <Text role="title" style={s.head}>
        {t('checkout.payment')}
      </Text>
      <Panel style={{ paddingVertical: 4 }}>
        {[
          ...METHODS,
          ...(balance > 0
            ? [{ method: PAYMENT_METHOD.BALANCE, icon: <Card color={color.brand600} /> }]
            : []),
          ...(business
            ? [{ method: PAYMENT_METHOD.INVOICE, icon: <Banknote color={color.brand600} /> }]
            : []),
        ].map(({ method, icon }) => {
          const text = paymentMethodText(locale)[method];
          const active = payment === method;
          return (
            <Row
              key={method}
              icon={icon}
              tone="brand"
              title={
                method === PAYMENT_METHOD.BALANCE
                  ? t('payment.BALANCE.withAmount', { amount: t.money(balance) })
                  : text.title
              }
              subtitle={text.hint}
              chevron={false}
              trailing={
                <View
                  style={[
                    s.radio,
                    active && { backgroundColor: color.brand500, borderColor: color.brand500 },
                  ]}
                >
                  {active ? <Check size={14} color={color.white} strokeWidth={3} /> : null}
                </View>
              }
              onPress={() => setPayment(method)}
            />
          );
        })}
        {payment === PAYMENT_METHOD.ONLINE ? (
          <Text role="muted" style={{ marginBottom: 8, paddingHorizontal: 4 }}>
            {t('checkout.onlineHint')}
          </Text>
        ) : null}
      </Panel>

      <Text role="title" style={s.head}>
        {t('checkout.vendor')}
      </Text>
      <Panel style={s.card}>
        <Field
          style={{ height: 72, alignItems: 'flex-start', paddingVertical: 12 }}
          value={vendorComment}
          onChangeText={setVendorComment}
          placeholder={t('checkout.vendorComment')}
          multiline
        />
        <Text role="caption" style={[caps, { marginTop: 12, color: color.inkMuted }]}>
          {t('checkout.ifMissing')}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          {SUBSTITUTION_OPTIONS.map((option) => (
            <Chip
              key={option}
              label={substitution[option].title}
              active={policy === option}
              accessibilityRole="radio"
              onPress={() => setPolicy(option)}
            />
          ))}
        </View>
        <Text role="caption" style={{ marginTop: 4 }}>
          {substitution[policy].hint}
        </Text>
        {weighedGoods ? (
          <>
            <Text role="caption" style={[caps, { marginTop: 16, color: color.inkMuted }]}>
              {t('overrun.title')}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
              {overrunChoices(locale).map((option) => (
                <Chip
                  key={option.percent}
                  label={option.label}
                  active={overrun === option.percent}
                  accessibilityRole="radio"
                  onPress={() => setOverrun(option.percent)}
                />
              ))}
            </View>
            {stallLimits ? (
              <View style={{ marginTop: 4 }}>
                <Text role="caption">{t('overrun.perStall')}</Text>
                {stallLimits.map((row) => (
                  <Text key={row.id} role="caption">
                    {t('overrun.limitStall', { store: row.name, amount: t.money(row.limit) })}
                  </Text>
                ))}
              </View>
            ) : totals && followers.length === 0 ? (
              <Text role="caption" style={{ marginTop: 4 }}>
                {t('overrun.limit', {
                  amount: t.money(checkoutBillLimit(totals.total.amount, pricedLines, overrun)),
                })}
              </Text>
            ) : null}
          </>
        ) : null}

        <Pressable
          onPress={() => setForSomeone((v) => !v)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 20 }}
          accessibilityRole="switch"
          accessibilityState={{ checked: forSomeone }}
        >
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: radius.paper,
              borderWidth: 2,
              borderColor: forSomeone ? color.brand500 : color.lineStrong,
              backgroundColor: forSomeone ? color.brand500 : color.raise,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {forSomeone ? <Check size={14} color={color.white} strokeWidth={3} /> : null}
          </View>
          <Text role="title">{t('checkout.forSomeone')}</Text>
        </Pressable>
        {forSomeone ? (
          <>
            <Text role="caption" style={{ marginTop: 4 }}>
              {t('checkout.forSomeoneHint')}
            </Text>
            <Field
              style={{ marginTop: 8 }}
              value={recipientName}
              onChangeText={setRecipientName}
              placeholder={t('checkout.recipientName')}
            />
            <Field
              style={{ marginTop: 8 }}
              value={recipientPhone}
              onChangeText={setRecipientPhone}
              placeholder={t('checkout.recipientPhone')}
              keyboardType="phone-pad"
              autoComplete="tel"
            />
          </>
        ) : null}
      </Panel>

      <Text role="title" style={s.head}>
        {t('checkout.orderTitle')}
      </Text>
      <Panel style={s.card}>
        {orderLines.length > 0 ? (
          <View style={s.thumbs}>
            {orderLines.slice(0, 6).map((line) => (
              <Photo key={line.product.id} uri={line.product.images[0]?.url} style={s.thumb} />
            ))}
            {orderLines.length > 6 ? (
              <View style={[s.thumb, s.thumbMore]}>
                <Text role="caption" style={{ fontWeight: '700', color: ui.brandDeep }}>
                  +{orderLines.length - 6}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
        {followers.length > 0 && store ? (
          <Text
            role="caption"
            style={{ marginBottom: 8, color: color.brand600, fontWeight: '500' }}
          >
            {t('checkout.oneTrip', {
              stores: [store, ...followers.map((f) => f.store)]
                .map((s) => tr(s.name, locale))
                .join(' + '),
            })}
          </Text>
        ) : null}
        {followers.map((f) => (
          <View key={f.store.id}>
            <Text role="title">{tr(f.store.name, locale)}</Text>
            <View style={{ marginTop: 4 }}>
              {f.group.lines.map((line) => (
                <View key={line.product.id} style={s.item}>
                  <Text role="muted" style={{ flex: 1, color: color.ink }}>
                    {tr(line.product.name, locale)}{' '}
                    <Text role="muted">× {t.qty(line.quantity)}</Text>
                  </Text>
                  <Text role="muted" style={{ color: color.ink }}>
                    {t.money(lineTotal(line))}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ))}
        {store ? (
          <Text role="title" style={followers.length > 0 ? { marginTop: 16 } : undefined}>
            {tr(store.name, locale)}
          </Text>
        ) : null}
        <View style={{ marginTop: 4 }}>
          {group?.lines.map((line) => (
            <View key={line.product.id} style={s.item}>
              {/* The whole name and the quantity: one cut line hid «× 0,5». */}
              <Text role="muted" style={{ flex: 1, color: color.ink }}>
                {tr(line.product.name, locale)} <Text role="muted">× {t.qty(line.quantity)}</Text>
              </Text>
              {line.product.unit === 'KG' ? (
                <Pressable
                  onPress={() =>
                    setQuantity(
                      line.product.id,
                      Math.round((line.quantity + TOP_UP_KG) * 100) / 100,
                    )
                  }
                  hitSlop={12}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: radius.pill,
                    backgroundColor: ui.brandSoft,
                  }}
                >
                  <Text role="caption" style={{ color: color.brand600 }}>
                    {t('checkout.topUp')}
                  </Text>
                </Pressable>
              ) : null}
              <Text role="muted" style={{ color: color.ink }}>
                {t.money(lineTotal(line))}
              </Text>
            </View>
          ))}
        </View>
        {(() => {
          const forgot = forgottenProducts(
            pastOrders,
            storeId,
            new Set(group?.lines.map((line) => line.product.id) ?? []),
            products,
          );
          if (forgot.length === 0) return null;
          return (
            <View style={{ marginTop: 12 }}>
              <Text role="caption">
                {t('checkout.forgot')} · {t('checkout.forgotHint')}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ marginHorizontal: -16, marginTop: 6 }}
                contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
              >
                {forgot.map((product) => (
                  <Chip
                    key={product.id}
                    label={`+ ${tr(product.name, locale)}`}
                    onPress={() =>
                      setQuantity(product.id, product.minQuantity || product.quantityStep || 1)
                    }
                  />
                ))}
              </ScrollView>
            </View>
          );
        })()}
        {!group || group.lines.length === 0 ? (
          <Pressable
            onPress={() => router.replace({ pathname: '/store/[storeId]', params: { storeId } })}
          >
            <Text role="muted" style={{ marginTop: 8 }}>
              {t('checkout.emptyStore')}{' '}
              <Text role="muted" style={{ textDecorationLine: 'underline' }}>
                {t('checkout.addItems')}
              </Text>
            </Text>
          </Pressable>
        ) : null}

        {plusActive(user) ? (
          <Text role="caption" style={{ marginTop: 12, color: color.brand600, fontWeight: '500' }}>
            ✓ {t('checkout.plusDelivery')}
          </Text>
        ) : quote ? (
          <FreeDeliveryBar
            subtotal={quote.totals.subtotal.amount}
            threshold={quote.freeDeliveryThreshold}
            style={{ marginTop: 12, backgroundColor: ui.brandSoft }}
          />
        ) : null}

        <View style={s.totals}>
          <Line
            label={
              group
                ? weightKg > 0
                  ? t('checkout.weightLine', {
                      items: t.n('cart.items', orderLines.length),
                      weight: t.qty(weightKg),
                    })
                  : t.n('cart.items', orderLines.length)
                : t('cart.goods')
            }
            value={t.money(subtotal)}
          />
          <Line
            label={`${t('cart.delivery')}${quote ? ` · ${t('common.km', { km: t.qty(Math.round(quote.distanceMeters / 100) / 10) })}` : ''}`}
            value={totals ? t.money(totals.deliveryFee.amount) : '—'}
          />
          {totals && totals.serviceFee.amount > 0 ? (
            <Line label={t('checkout.serviceFee')} value={t.money(totals.serviceFee.amount)} />
          ) : null}
          {quote?.heavy ? (
            <Text role="caption" style={{ color: color.brand600 }}>
              {t('shop.heavy', { sum: t.money(quote.heavySurcharge.amount) })}
            </Text>
          ) : null}
          <Line label={t('cart.total')} value={t.money(total)} strong />
        </View>
      </Panel>
      <Text role="caption" style={{ marginTop: 12, paddingBottom: 8 }}>
        {t('checkout.weighNote')}{' '}
        <Text
          role="caption"
          style={{ textDecorationLine: 'underline' }}
          onPress={() => router.push('/rules')}
        >
          {t('checkout.rulesLink')}
        </Text>
      </Text>
    </Shell>
  );
}

const s = StyleSheet.create({
  card: { padding: ui.pad },
  balance: { marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumbs: { flexDirection: 'row', gap: 6, marginBottom: 12 },
  thumb: { width: 44, height: 44, borderRadius: radius.photo, backgroundColor: color.field },
  thumbMore: { backgroundColor: ui.brandSoft, alignItems: 'center', justifyContent: 'center' },
  head: { marginTop: 20, marginBottom: 10 },
  radio: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: color.lineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  item: {
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  totals: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    gap: 2,
  },
});
