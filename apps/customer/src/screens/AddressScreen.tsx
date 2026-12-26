/**
 * Address by pin: drag the map under the fixed marker, the text follows.
 * Geolocation through expo-location; the address from the API's map vendor for a signed-in user,
 * from the phone's own geocoder otherwise.
 */
import type { MessageKey } from '@bazar/i18n';
import { haversineMeters } from '@bazar/maps';
import type { LatLngDto } from '@bazar/types';
import * as Location from 'expo-location';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { caps, scene, sceneFont } from '@/components/bazar';
import { Shell } from '@/components/ui/Shell';
import {
  Basket,
  Home,
  Photo,
  Scooter,
  Target,
  Button,
  api,
  color,
  noOutline,
  radius,
  scale,
  useAuth,
  useLocale,
} from '@bazar/mobile';
import {
  FREE_DELIVERY_THRESHOLD,
  HALL,
  PHOTOS,
  addressLabel,
  alpha,
  fromAddressDto,
  tripsTo,
  type DeliveryAddress,
} from '@bazar/storefront';
import {
  ADDRESS_MAX,
  KEEP_TEXT_METERS,
  isPinText,
  useAddressSearch,
  useLatest,
} from '@bazar/storefront/react';

import { describe } from '@/features/address/describe';
import { DEFAULT_POINT, useAddress } from '@/features/address/store';
import { useDeliverable } from '@/features/address/zone';

const coords = (p: LatLngDto) => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
/** Past this the pin is out among the fields, and the board says so. */
const FAR_METERS = 20_000;

export function AddressScreen() {
  const router = useRouter();
  const { t, locale } = useLocale();
  const fmt = (p: LatLngDto) => t('address.pin', { coords: coords(p) });
  // `locate`: sent from the home screen's «you are far from the address» — find the phone at once.
  // `back`: asked for before the first goods (useAskAddress), so it returns to those goods.
  const {
    next,
    locate: locateNow,
    back,
  } = useLocalSearchParams<{ next?: string; locate?: string; back?: string }>();
  const { address, setAddress } = useAddress();

  const [point, setPoint] = useState<LatLngDto>(address?.point ?? DEFAULT_POINT);
  const [text, setText] = useState(address?.text ?? '');
  // Saved text belongs to the spot it was saved at; geocoded text is replaced when the pin moves
  // away from there. What was typed in this session stays wherever the pin goes.
  const [anchor, setAnchor] = useState<LatLngDto | null>(null);
  const latest = useLatest();
  const [edited, setEdited] = useState(false);
  const [locating, setLocating] = useState(false);
  // Why the target could not find the phone, and whether the settings can fix it.
  const [locateError, setLocateError] = useState<{ text: string; settings: boolean } | null>(null);
  const { user } = useAuth();
  const [saved, setSaved] = useState<DeliveryAddress[]>([]);

  // Second order in two taps: the addresses the API already knows.
  useEffect(() => {
    if (!user) return;
    api()
      .addresses.list()
      .then((rows) =>
        setSaved(rows.map(fromAddressDto).filter((row): row is DeliveryAddress => row !== null)),
      )
      .catch(() => setSaved([]));
  }, [user]);

  useEffect(() => {
    if (address) {
      setPoint(address.point);
      setText(address.text);
      setAnchor(isPinText(address.text) ? null : address.point);
    }
  }, [address]);

  const rename = useCallback(
    async (center: LatLngDto) => {
      const current = latest();
      setAnchor(null);
      const name = await describe(center, user !== null);
      if (current()) setText(name ?? t('address.pin', { coords: coords(center) }));
    },
    [latest, t, user],
  );

  // An address kept as bare coordinates gets its name as soon as there is someone to ask for.
  useEffect(() => {
    if (user && address && isPinText(address.text)) void rename(address.point);
  }, [address, rename, user]);

  const onMoveEnd = useCallback(
    async (center: LatLngDto) => {
      setPoint(center);
      if (edited || (anchor && haversineMeters(center, anchor) < KEEP_TEXT_METERS)) return;
      await rename(center);
    },
    [anchor, edited, rename],
  );

  // A located pin always describes itself anew: the text the customer typed was for another spot.
  const land = useCallback(
    async (position: { latitude: number; longitude: number }) => {
      const center = { lat: position.latitude, lng: position.longitude };
      setPoint(center);
      setEdited(false);
      await rename(center);
    },
    [rename],
  );

  /**
   * Finds the phone. `auto` is the first visit without an address: a refusal there stays quiet;
   * from the target it explains itself. The last known fix lands the pin at once, then GPS at high
   * accuracy refines it — «balanced» let Android answer with a cell-tower guess kilometres off.
   */
  const locate = useCallback(
    async (auto = false) => {
      setLocating(true);
      setLocateError(null);
      const fail = (key: MessageKey, settings = false) => {
        if (!auto) setLocateError({ text: t(key), settings });
      };
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') return fail('address.locateDenied', true);
        if (!(await Location.hasServicesEnabledAsync())) {
          // Android offers its own «turn on location» dialog; elsewhere the settings do it.
          if (Platform.OS !== 'android') return fail('address.locateOff', true);
          try {
            await Location.enableNetworkProviderAsync();
          } catch {
            return fail('address.locateOff');
          }
        }
        const last = await Location.getLastKnownPositionAsync({
          maxAge: 5 * 60_000,
          requiredAccuracy: 300,
        });
        if (last) await land(last.coords);
        const fresh = await Promise.race([
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000)),
        ]);
        if (fresh) await land(fresh.coords);
        else if (!last) fail('address.locateTimeout');
      } catch {
        fail('address.locateTimeout');
      } finally {
        setLocating(false);
      }
    },
    [land, t],
  );

  // First visit, nothing saved yet, or sent here to move the address: find the phone.
  useEffect(() => {
    // From the nudge a refusal explains itself; on a first visit it stays quiet.
    if (locateNow) void locate();
    else if (!address) void locate(true);
    // Once, on arrival — a later address change is the customer's own doing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hits = useAddressSearch(api, user && edited ? text : null, point);

  const leave = () => {
    if (back && router.canGoBack()) router.back();
    else router.replace((next as Href | undefined) ?? '/');
  };

  const save = () => {
    setAddress({ ...address, text: text.trim() || fmt(point), point });
    leave();
  };

  const pick = (chosen: DeliveryAddress) => {
    setAddress(chosen);
    leave();
  };

  // The tariff board: every bazaar's ride to this pin, nearest first — it
  // re-prices as the map moves, so the sheet is never a blank slip.
  const trips = tripsTo(point);
  const far = (trips[0]?.trip.distanceMeters ?? 0) > FAR_METERS;
  const outOfZone = useDeliverable(point) === false;

  return (
    <Shell
      back="history"
      peek={0.34}
      map={{ center: point, zoom: 16, pin: true, onMoveEnd }}
      header={<Text style={s.head}>{t('address.title').toUpperCase()}</Text>}
      footer={<Button label={`${t('common.done')} →`} onPress={save} />}
    >
      {back ? <Text style={s.hint}>{t('address.first')}</Text> : null}
      {/* The address is written on the slip; the target finds the phone's own spot. */}
      <View style={s.line}>
        <TextInput
          style={s.field}
          value={text}
          onChangeText={(value) => {
            latest(); // an address still on its way must not land over what is typed
            setText(value);
            setEdited(true);
          }}
          maxLength={ADDRESS_MAX}
          placeholder={t('address.street')}
          placeholderTextColor={scene.inkSoft}
          autoComplete="street-address"
        />
        <Pressable
          onPress={() => void locate()}
          disabled={locating}
          hitSlop={4}
          style={[s.locate, locating && { opacity: 0.5 }]}
          accessibilityLabel={t('address.myLocation')}
        >
          <Target size={20} color={scene.pomegranate} />
        </Pressable>
      </View>
      {locateError ? (
        <Text
          style={s.locateError}
          onPress={locateError.settings ? () => void Linking.openSettings() : undefined}
        >
          {locateError.text}
        </Text>
      ) : null}
      {hits.map((hit) => (
        <Pressable
          key={hit.text}
          onPress={() => {
            setPoint(hit.point);
            setText(hit.text);
            setAnchor(hit.point);
            setEdited(false);
          }}
          style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}
        >
          <View style={s.rowIcon}>
            <Target size={18} color={scene.pomegranate} />
          </View>
          <Text style={[s.rowName, { flex: 1 }]} numberOfLines={2}>
            {hit.text}
          </Text>
        </Pressable>
      ))}
      {(hits.length > 0 ? [] : saved).map((row) => (
        <Pressable
          key={row.serverId}
          onPress={() => pick(row)}
          style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}
        >
          <View style={s.rowIcon}>
            <Home size={18} color={scene.pomegranate} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={s.rowName} numberOfLines={1}>
              {addressLabel(row.text)}
            </Text>
            <Text style={s.rowMeta} numberOfLines={1}>
              {[
                row.apartment ? t('address.apt', { value: row.apartment }) : '',
                row.entrance ? t('address.entrance', { value: row.entrance }) : '',
              ]
                .filter(Boolean)
                .join(' · ') || t('address.saved')}
            </Text>
          </View>
          <Text style={s.arrow}>→</Text>
        </Pressable>
      ))}
      <Text style={s.hint}>{t('address.hint')}</Text>

      <Text style={s.section}>{t('address.from')}</Text>
      {trips.map(({ bazaar, trip }, i) => (
        <View key={bazaar.key} style={s.row}>
          <Photo uri={PHOTOS[bazaar.photo]} style={s.thumb} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={s.rowName} numberOfLines={1}>
                {locale === 'uz' ? bazaar.name.uz : bazaar.name.ru}
              </Text>
              {i === 0 && !far ? <Text style={s.nearest}>{t('address.nearest')}</Text> : null}
            </View>
            <Text style={s.rowMeta} numberOfLines={1}>
              {t('address.trip', {
                km: t.qty(Math.round(trip.distanceMeters / 100) / 10),
                min: trip.etaMinutes,
              })}
            </Text>
          </View>
          <Text style={s.fee}>{t.money(trip.fee.amount)}</Text>
        </View>
      ))}
      {outOfZone ? (
        <Text style={s.far}>{t('address.outOfZone')}</Text>
      ) : far ? (
        <Text style={s.far}>{t('address.far')}</Text>
      ) : null}
      <Text style={s.hint}>
        {t('address.fromHint', { threshold: t.money(FREE_DELIVERY_THRESHOLD.amount) })}
      </Text>

      {/* The three majolica tiles the map draws, explained once. */}
      <Text style={s.section}>{t('address.legend')}</Text>
      <View style={s.legend}>
        <View style={s.legendItem}>
          <View style={[s.tile, { backgroundColor: color.saffron500 }]}>
            <View style={s.tileGlyph}>
              <Home size={18} color={color.ink} strokeWidth={2.2} />
            </View>
          </View>
          <Text style={s.rowMeta}>{t('address.legendHome')}</Text>
        </View>
        <View style={s.legendItem}>
          <View style={[s.tile, { backgroundColor: color.brand500 }]}>
            <View style={s.tileGlyph}>
              <Basket size={18} color={color.white} strokeWidth={2.2} />
            </View>
          </View>
          <Text style={s.rowMeta}>{t('address.legendStore')}</Text>
        </View>
        <View style={s.legendItem}>
          <View style={s.courier}>
            <Scooter size={22} color={color.brand600} strokeWidth={2.2} />
          </View>
          <Text style={s.rowMeta}>{t('address.legendCourier')}</Text>
        </View>
      </View>
    </Shell>
  );
}

// The sheet is a slip of paper: a capitals head over a dashed rule, a kraft field, dashed lines.
const s = StyleSheet.create({
  head: {
    ...caps,
    color: scene.pomegranate,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderStyle: 'dashed',
    borderColor: scene.paperEdge,
  },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 10 },
  field: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopLeftRadius: radius.paper,
    borderTopRightRadius: radius.paper,
    borderBottomWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: scene.paperEdge,
    backgroundColor: alpha(scene.kraft, 0.35),
    fontFamily: sceneFont.uiText,
    ...scale.lead,
    color: scene.ink,
    ...(noOutline as object),
  },
  locate: {
    width: 40,
    height: 40,
    marginBottom: 3,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: scene.paperEdge,
    backgroundColor: scene.kraft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderStyle: 'dashed',
    borderColor: scene.paperEdge,
  },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: scene.kraft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowName: { fontFamily: sceneFont.display, ...scale.lead, color: scene.ink },
  rowMeta: { fontFamily: sceneFont.uiText, ...scale.caption, color: scene.inkSoft },
  arrow: { fontFamily: sceneFont.display, ...scale.title, color: scene.pomegranate },
  hint: { marginTop: 10, fontFamily: sceneFont.uiText, ...scale.body, color: scene.inkSoft },
  locateError: {
    marginTop: 8,
    fontFamily: sceneFont.uiText,
    ...scale.body,
    color: scene.pomegranate,
  },
  section: {
    marginTop: 18,
    paddingTop: 12,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: scene.paperEdge,
    fontFamily: sceneFont.display,
    ...scale.lead,
    color: scene.ink,
  },
  thumb: { width: 48, height: 48, backgroundColor: scene.kraft },
  // Rubber stamps on the slip: capitals in pomegranate ink.
  nearest: {
    color: scene.pomegranate,
    borderWidth: 1.5,
    borderColor: scene.pomegranate,
    borderRadius: radius.paper,
    paddingHorizontal: 6,
    paddingVertical: 1,
    ...caps,
    transform: [{ rotate: '-3deg' }],
    opacity: 0.85,
  },
  fee: {
    fontFamily: sceneFont.uiHeavy,
    ...scale.lead,
    color: scene.pomegranate,
    fontVariant: ['tabular-nums'],
  },
  far: {
    alignSelf: 'flex-start',
    marginTop: 12,
    color: scene.pomegranate,
    borderWidth: 2,
    borderColor: scene.pomegranate,
    borderRadius: radius.paper,
    paddingHorizontal: 12,
    paddingVertical: 5,
    ...caps,
    transform: [{ rotate: '-3deg' }],
    opacity: 0.8,
  },
  legend: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginTop: 14,
    marginBottom: 4,
  },
  legendItem: { alignItems: 'center', gap: 10 },
  // The map's own markers, drawn small (MapView's tile and courier disc — keep them in step).
  tile: {
    width: 34,
    height: 34,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ rotate: '45deg' }],
    marginVertical: 5,
  },
  tileGlyph: { transform: [{ rotate: '-45deg' }] },
  courier: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: color.white,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 4,
    borderColor: alpha(HALL.pomegranate, 0.3),
  },
});
