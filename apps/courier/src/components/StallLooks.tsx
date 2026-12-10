/**
 * «Покупатели просят фото»: while the courier is buying at a stall, the customers' waiting
 * «Покажите товар» for that stall. One shot of the good as it lies on the counter answers it; the
 * customer gets the photo at once, and the desk has one less thing to chase.
 */
import { WS_EVENT, type ProductLookDto } from '@bazar/types';
import { Text, api, color, radius } from '@bazar/mobile';
import { tr } from '@bazar/storefront';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

export function StallLooks() {
  const [asks, setAsks] = useState<ProductLookDto[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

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

  const shoot = async (ask: ProductLookDto) => {
    const permission = await ImagePicker.requestCameraPermissionsAsync().catch(() => null);
    const picked =
      permission?.granted === false
        ? await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6 })
        : await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
    const asset = picked.assets?.[0];
    if (picked.canceled || !asset) return;

    setBusy(ask.id);
    setNote(null);
    try {
      const blob = await fetch(asset.uri).then((response) => response.blob());
      const uploaded = await api().uploads.image(
        'weighing',
        blob,
        asset.mimeType ?? blob.type ?? 'image/jpeg',
      );
      await api().looks.answer(ask.id, { photoUrl: uploaded.url });
      setNote('Отправили покупателю');
    } catch {
      // Answered meanwhile (the scale, the desk) or the upload failed: the list tells which.
      setNote('Не получилось — возможно, уже ответили');
    } finally {
      setBusy(null);
      void load().catch(() => undefined);
    }
  };

  if (asks.length === 0 && note === null) return null;

  return (
    <View style={s.root}>
      <Text role="section">Покупатели просят фото</Text>
      {asks.map((ask) => (
        <Pressable
          key={ask.id}
          onPress={() => void shoot(ask)}
          disabled={busy !== null}
          style={[s.row, busy === ask.id && { opacity: 0.5 }]}
          accessibilityRole="button"
          accessibilityLabel={`Сфотографировать: ${tr(ask.productName, 'ru')}`}
        >
          <Text style={{ flex: 1 }}>{tr(ask.productName, 'ru')}</Text>
          <Text role="caption" style={{ color: color.brand600 }}>
            {busy === ask.id ? 'Отправляем…' : 'Сфотографировать'}
          </Text>
        </Pressable>
      ))}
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
});
