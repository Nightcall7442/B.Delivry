/**
 * Where the order goes. One address at a time, remembered on the device.
 * ponytail: single address, no saved list — `api.addresses` later, same hook.
 */
import type { DeliveryAddress } from '@bazar/storefront';
import { useRouter } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { readJson, writeJson } from '@bazar/mobile';

export type { DeliveryAddress };
export { DEFAULT_POINT } from '@bazar/storefront';

const KEY = 'bazar.address';

interface AddressApi {
  address: DeliveryAddress | null;
  /** False until the stored address is read: until then «no address» is not known. */
  ready: boolean;
  setAddress: (address: DeliveryAddress | null) => void;
}

const AddressContext = createContext<AddressApi | null>(null);

const isAddress = (v: unknown): v is DeliveryAddress =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as DeliveryAddress).text === 'string' &&
  typeof (v as DeliveryAddress).point?.lat === 'number';

export function AddressProvider({ children }: { children: ReactNode }) {
  const [address, setState] = useState<DeliveryAddress | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    readJson(KEY, isAddress)
      .then((stored) => stored && setState(stored))
      .finally(() => setReady(true));
  }, []);

  const setAddress = useCallback((next: DeliveryAddress | null) => {
    setState(next);
    writeJson(KEY, next);
  }, []);

  const value = useMemo(() => ({ address, ready, setAddress }), [address, ready, setAddress]);
  return <AddressContext.Provider value={value}>{children}</AddressContext.Provider>;
}

export function useAddress(): AddressApi {
  const context = useContext(AddressContext);
  if (!context) throw new Error('useAddress must be used inside <AddressProvider>');
  return context;
}

/**
 * Asked before goods go into the basket: without an address the counters shown are Tashkent's, and
 * a basket from there cannot be ordered to another city. True when there was none — the address
 * screen is open then and comes back here.
 */
export function useAskAddress(): () => boolean {
  const { address, ready } = useAddress();
  const router = useRouter();
  return useCallback(() => {
    if (address !== null || !ready) return false;
    router.navigate({ pathname: '/address', params: { back: '1' } });
    return true;
  }, [address, ready, router]);
}
