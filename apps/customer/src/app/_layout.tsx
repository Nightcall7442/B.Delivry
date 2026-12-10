/**
 * Root layout: fonts, the local stores, a header-less stack, push. Every
 * screen draws its own top buttons over the map.
 */
import {
  Alegreya_500Medium_Italic,
  Alegreya_700Bold,
  Alegreya_700Bold_Italic,
} from '@expo-google-fonts/alegreya';
import { Caveat_700Bold } from '@expo-google-fonts/caveat';
import {
  Manrope_500Medium,
  Manrope_600SemiBold,
  Manrope_700Bold,
  Manrope_800ExtraBold,
  useFonts,
} from '@expo-google-fonts/manrope';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AuthProvider, BrandProvider, LocaleProvider } from '@bazar/mobile';
import { ground } from '@/components/bazar';
import { AddressProvider } from '@/features/address/store';
import { CartProvider } from '@/features/cart/store';
import { FavoritesProvider } from '@/features/favorites/store';
import { patchOkinaOnWeb } from '@/lib/okina';
import { configurePushHandler, usePushNotifications } from '@/services/push.service';

SplashScreen.preventAutoHideAsync().catch(() => {});
// Before any notification can arrive: how one is shown while the app is open.
configurePushHandler();

/** Push registration and taps, under the providers it reads; renders nothing, blocks nothing. */
function PushNotifications() {
  usePushNotifications();
  return null;
}

export default function RootLayout() {
  const [loaded, error] = useFonts({
    Manrope_500Medium,
    Manrope_600SemiBold,
    Manrope_700Bold,
    Manrope_800ExtraBold,
    // The bazaar scenes: a serif for names and spoken lines, a hand only for price signs.
    Alegreya_700Bold,
    Alegreya_700Bold_Italic,
    Alegreya_500Medium_Italic,
    Caveat_700Bold,
  });

  useEffect(() => {
    // A font that fails to load is not a reason to show a blank app.
    if (loaded || error) SplashScreen.hideAsync().catch(() => {});
    if (loaded) patchOkinaOnWeb();
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <SafeAreaProvider>
      <LocaleProvider>
        <AuthProvider>
          <BrandProvider>
            <AddressProvider>
              <CartProvider>
                <FavoritesProvider>
                  {/* Every screen but the maps stands on the dark hall (the maps set their own). */}
                  <StatusBar style="light" />
                  <Stack
                    screenOptions={{
                      headerShown: false,
                      // What shows between two screens while they cross-fade: the hall's deep.
                      contentStyle: { backgroundColor: ground(1) },
                      animation: 'fade',
                      // A screen under the top one stops re-rendering (a tap on «+» used to re-render
                      // every mounted screen); it catches up when it comes back.
                      freezeOnBlur: true,
                    }}
                  />
                  <PushNotifications />
                </FavoritesProvider>
              </CartProvider>
            </AddressProvider>
          </BrandProvider>
        </AuthProvider>
      </LocaleProvider>
    </SafeAreaProvider>
  );
}
