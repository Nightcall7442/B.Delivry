'use client';

import type { ProductDto, StoreDto } from '@bazar/types';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';
import { collectPages } from '@/lib/collect-pages';

/**
 * The whole shelf, switched-off goods included: the catalogue lists only goods on sale unless told
 * otherwise, and the desk has to see a good a courier hid to switch it back on. A stall may hold more
 * than one page (100) of goods, so page through all of them.
 */
async function wholeShelf(storeId: string): Promise<ProductDto[]> {
  const { items } = await collectPages((page) =>
    api().catalog.products({ storeId, availableOnly: false, page, pageSize: 100 }),
  );
  return items;
}

/**
 * The stall and its shelf, and `reload` for after every save. Only the latest reload may land, or a
 * slow one started before a save would bring back the shelf as it was. A shelf that did not load is
 * told through `onShelfFailed`; the stall itself stays as last read.
 */
export function useStall(
  storeId: string,
  onShelfFailed: (text: string) => void,
): { store: StoreDto | null; products: ProductDto[]; reload: () => void } {
  const [store, setStore] = useState<StoreDto | null>(null);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const latest = useRef(0);

  const reload = useCallback(() => {
    const ticket = ++latest.current;
    api()
      .stores.get(storeId)
      .then((value) => {
        if (ticket === latest.current) setStore(value);
      })
      .catch(() => undefined);
    wholeShelf(storeId)
      .then((items) => {
        if (ticket === latest.current) setProducts(items);
      })
      .catch(() => {
        if (ticket === latest.current) onShelfFailed('Товары не загрузились — обновите страницу');
      });
  }, [storeId, onShelfFailed]);
  useEffect(reload, [reload]);

  return { store, products, reload };
}
