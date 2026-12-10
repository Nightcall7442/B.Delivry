/**
 * «Покупатели просят фото»: while the courier is buying at a stall, the customers' waiting
 * «Покажите товар» for that stall. One shot of the good as it lies on the counter answers it; the
 * customer gets the photo at once, and the desk has one less thing to chase.
 *
 * Only the camera: the customer is told the photo is live, so a picture from the gallery — taken
 * who knows when — never goes out as one.
 */
import { WS_EVENT, type ProductLookDto } from '@bazar/types';
import { Text, api, color, radius } from '@bazar/mobile';
import { tr } from '@bazar/storefront';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

export function StallLooks({ severalStalls = false }: { severalStalls?: boolean }) {
  const [asks, setAsks] = useState<ProductLookDto[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** The camera was refused: nothing is sent until it is allowed. */
  const [denied, setDenied] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());

  const load = useCallback(async () => {
    setAsks(await api().looks.atStall());
  }, []);

  // A new ask at this counter arrives over the socket; a slow poll covers a dropped one.
  useEffect(() => {
    void load().catch(() => undefined);
    const off = api().realtime.on(WS_EVENT.COURIER_LOOK_REQUEST, () => {
      void load().catch(() => undefined);
    });
    const timer = setInterval(() => void load().catch(() => undefined), 30_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [load]);

  // Buying at several stalls, each ask says whose counter it is about. The trip's deliveries carry
  // the stalls' names but not their ids, so the name is looked up by the ask's store, once.
  const labelled = severalStalls || new Set(asks.map((ask) => ask.storeId)).size > 1;
  useEffect(() => {
    if (!labelled) return;
    for (const storeId of new Set(asks.map((ask) => ask.storeId))) {
      if (asked.current.has(storeId)) continue;
      asked.current.add(storeId);
      api()
        .stores.get(storeId)
        .then((store) => setNames((before) => ({ ...before, [storeId]: tr(store.name, 'ru') })))
        // Without the name the ask still works; it just is not labelled.
        .catch(() => asked.current.delete(storeId));
    }
  }, [asks, labelled]);

  const shoot = async (ask: ProductLookDto) => {
    setBusy(ask.id);
    setNote(null);
    let stage: 'camera' | 'send' = 'camera';
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setDenied(true);
        return;
      }
      setDenied(false);
      const picked = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
      const asset = picked.assets?.[0];
      if (picked.canceled || !asset) return;

      stage = 'send';
      const blob = await fetch(asset.uri).then((response) => response.blob());
      const uploaded = await api().uploads.image(
        'weighing',
        blob,
        asset.mimeType ?? blob.type ?? 'image/jpeg',
      );
      await api().looks.answer(ask.id, { photoUrl: uploaded.url });
      setNote('Отправили покупателю');
    } catch {
      setNote(
        stage === 'camera'
          ? 'Камера не открылась — попробуйте ещё раз'
          : // Answered meanwhile (the scale, the desk) or the upload failed: the list tells which.
            'Не получилось — возможно, уже ответили',
      );
    } finally {
      setBusy(null);
      void load().catch(() => undefined);
    }
  };

  if (asks.length === 0 && note === null) return null;

  return (
    <View style={s.root}>
      <Text role="section">Покупатели просят фото</Text>
      {asks.map((ask) => {
        const product = tr(ask.productName, 'ru');
        const stall = labelled ? (names[ask.storeId] ?? null) : null;
        const sending = busy === ask.id;
        return (
          <Pressable
            key={ask.id}
            onPress={() => void shoot(ask)}
            disabled={busy !== null}
            style={[s.row, sending && { opacity: 0.5 }]}
            accessibilityRole="button"
            accessibilityState={{ disabled: busy !== null, busy: sending }}
            accessibilityLabel={`Сфотографировать: ${product}${stall ? `, ${stall}` : ''}`}
          >
            <View style={{ flex: 1 }}>
              <Text>{product}</Text>
              {stall ? <Text role="caption">{stall}</Text> : null}
            </View>
            <Text role="caption" style={{ color: color.brand600 }}>
              {sending ? 'Отправляем…' : 'Сфотографировать'}
            </Text>
          </Pressable>
        );
      })}
      {denied ? (
        <View style={s.denied} accessibilityRole="alert">
          <Text role="body">
            Нужна камера: покупатель ждёт живое фото, снятое сейчас у прилавка, — из галереи не
            отправляем. Разрешите приложению камеру в настройках телефона.
          </Text>
          <Pressable
            onPress={() => void Linking.openSettings().catch(() => undefined)}
            accessibilityRole="button"
            hitSlop={8}
          >
            <Text role="caption" style={{ color: color.brand600 }}>
              Открыть настройки
            </Text>
          </Pressable>
        </View>
      ) : null}
      {note ? <Text role="muted">{note}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  root: { gap: 6, marginTop: 10 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: color.sand50,
    borderRadius: radius.paper,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  denied: {
    gap: 6,
    borderColor: color.brand500,
    borderWidth: 1,
    borderRadius: radius.paper,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
});
