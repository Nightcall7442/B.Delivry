/**
 * «Покупатели просят фото»: while the courier is buying at a stall, the customers' waiting
 * «Покажите товар» for that stall. One shot of the good as it lies on the counter answers it; the
 * customer gets the photo at once, and the desk has one less thing to chase.
 *
 * Only the camera: the customer is told the photo is live, so a picture from the gallery — taken
 * who knows when — never goes out as one.
 */
import { WS_EVENT, type ProductLookDto } from '@bazar/types';
import { isApiError } from '@bazar/api-client';
import { Text, api, color, radius } from '@bazar/mobile';
import { tr } from '@bazar/storefront';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

/**
 * A shot that did not reach the customer: kept so a retry sends it again instead of sending the
 * courier back to the counter. Once uploaded, only the answer is left to send.
 */
interface Kept {
  uri: string;
  mimeType: string | undefined;
  uploadedUrl: string | null;
}

/** How long «Отправили покупателю» stays once nothing is left to shoot. */
const SENT_NOTE_MS = 4000;

/** The send refused or lost, in the courier's words; `keep` when the same shot may be retried. */
function sendFailure(cause: unknown): { note: string; keep: boolean } {
  if (!isApiError(cause)) {
    return { note: 'Не получилось отправить — нажмите ещё раз', keep: true };
  }
  if (cause.status === 0 || cause.code === 'NETWORK') {
    return { note: 'Нет связи — фото сохранили, нажмите ещё раз, чтобы отправить', keep: true };
  }
  if (cause.status === 403) {
    return { note: 'На этот запрос отвечает курьер у того прилавка или оператор', keep: false };
  }
  if (cause.status === 409) {
    return { note: 'Уже ответили — это фото не понадобилось', keep: false };
  }
  if (cause.status === 404) {
    return { note: 'Покупатель уже снял запрос', keep: false };
  }
  return { note: 'Не получилось отправить — нажмите ещё раз', keep: true };
}

export function StallLooks({ severalStalls = false }: { severalStalls?: boolean }) {
  const [asks, setAsks] = useState<ProductLookDto[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** The camera was refused: nothing is sent until it is allowed. */
  const [denied, setDenied] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [kept, setKept] = useState<Record<string, Kept>>({});
  const asked = useRef(new Set<string>());
  // A second tap lands before `busy` re-renders: this stops a second camera or a second send.
  const sending = useRef(false);

  const load = useCallback(async () => {
    const open = await api().looks.atStall();
    setAsks(open);
    // A shot kept for an ask that is no longer waiting has nowhere to go.
    setKept((before) => {
      const ids = new Set(open.map((ask) => ask.id));
      const left = Object.entries(before).filter(([id]) => ids.has(id));
      return left.length === Object.keys(before).length ? before : Object.fromEntries(left);
    });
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

  // The last ask answered: the note stays a moment so the courier sees it went, then the section
  // goes with it instead of leaving a header over nothing.
  useEffect(() => {
    if (asks.length > 0 || note === null) return;
    const timer = setTimeout(() => setNote(null), SENT_NOTE_MS);
    return () => clearTimeout(timer);
  }, [asks.length, note]);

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
        // Without the name the ask still works; it just keeps the generic label.
        .catch(() => asked.current.delete(storeId));
    }
  }, [asks, labelled]);

  const forget = (id: string) =>
    setKept((before) => {
      if (!(id in before)) return before;
      const { [id]: _dropped, ...rest } = before;
      return rest;
    });

  /** Takes a new shot; null when the camera was refused, failed or the courier backed out. */
  const takePhoto = async (): Promise<Kept | null> => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setDenied(true);
        return null;
      }
      setDenied(false);
      const picked = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
      const asset = picked.assets?.[0];
      if (picked.canceled || !asset) return null;
      return { uri: asset.uri, mimeType: asset.mimeType, uploadedUrl: null };
    } catch {
      setNote('Камера не открылась — попробуйте ещё раз');
      return null;
    }
  };

  /** A kept shot is sent again as it is; `fresh` asks the camera for a new one. */
  const shoot = async (ask: ProductLookDto, fresh = false) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(ask.id);
    setNote(null);
    try {
      const photo = (!fresh ? kept[ask.id] : undefined) ?? (await takePhoto());
      if (photo === null) return;
      let uploadedUrl = photo.uploadedUrl;
      try {
        if (uploadedUrl === null) {
          const blob = await fetch(photo.uri).then((response) => response.blob());
          uploadedUrl = (
            await api().uploads.image('weighing', blob, photo.mimeType ?? blob.type ?? 'image/jpeg')
          ).url;
        }
        await api().looks.answer(ask.id, { photoUrl: uploadedUrl });
        forget(ask.id);
        setNote('Отправили покупателю');
      } catch (cause) {
        const failure = sendFailure(cause);
        if (failure.keep) setKept((before) => ({ ...before, [ask.id]: { ...photo, uploadedUrl } }));
        else forget(ask.id);
        setNote(failure.note);
      }
    } finally {
      sending.current = false;
      setBusy(null);
      void load().catch(() => undefined);
    }
  };

  if (asks.length === 0 && note === null) return null;

  return (
    <View style={s.root}>
      {asks.length > 0 ? <Text role="section">Покупатели просят фото</Text> : null}
      {asks.map((ask) => {
        const product = tr(ask.productName, 'ru');
        // Until the stall's name comes in, the ask still says it is not necessarily this counter.
        const stall = labelled ? (names[ask.storeId] ?? 'другой прилавок') : null;
        const inFlight = busy === ask.id;
        const retry = kept[ask.id] !== undefined;
        return (
          <View key={ask.id} style={{ gap: 2 }}>
            <Pressable
              onPress={() => void shoot(ask)}
              disabled={busy !== null}
              style={[s.row, inFlight && { opacity: 0.5 }]}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy !== null, busy: inFlight }}
              accessibilityLabel={`${retry ? 'Отправить фото ещё раз' : 'Сфотографировать'}: ${product}${stall ? `, ${stall}` : ''}`}
            >
              <View style={{ flex: 1 }}>
                <Text>{product}</Text>
                {stall ? <Text role="caption">{stall}</Text> : null}
              </View>
              <Text role="caption" style={{ color: color.brand600 }}>
                {inFlight ? 'Отправляем…' : retry ? 'Отправить ещё раз' : 'Сфотографировать'}
              </Text>
            </Pressable>
            {retry && !inFlight ? (
              <Pressable
                onPress={() => void shoot(ask, true)}
                disabled={busy !== null}
                style={s.link}
                accessibilityRole="button"
                accessibilityLabel={`Переснять: ${product}`}
              >
                <Text role="caption" style={{ color: color.brand600 }}>
                  Переснять
                </Text>
              </Pressable>
            ) : null}
          </View>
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
            style={s.link}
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
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  denied: {
    gap: 6,
    borderColor: color.brand500,
    borderWidth: 1,
    borderRadius: radius.paper,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
});
