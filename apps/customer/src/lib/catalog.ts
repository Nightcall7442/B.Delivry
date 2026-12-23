/**
 * Catalogue reads for the screens: the same four calls the fixtures offered,
 * answered by the API. Stores without a map point are dropped because nothing
 * here can show or price them.
 */
import { api } from '@bazar/mobile';
import { REACH_METERS, type MapStoreDto } from '@bazar/storefront';
import type { CategoryDto, LatLngDto, ProductDto, StoreDto } from '@bazar/types';

const withPoint = (stores: StoreDto[]): MapStoreDto[] =>
  stores.filter((store): store is MapStoreDto => store.point !== null);

/**
 * Every store, or — with `near` — the stores within reach of that point: the discovery screens
 * (home, rows, search) show the customer's own city, never a bazaar a thousand km away. Screens
 * that name stores from old orders and baskets ask for all of them.
 */
export async function listStores(near?: LatLngDto): Promise<MapStoreDto[]> {
  const page = await api().stores.list({
    pageSize: 100,
    ...(near ? { lat: near.lat, lng: near.lng, radiusMeters: REACH_METERS } : {}),
  });
  return withPoint(page.items);
}

export async function getStore(id: string): Promise<MapStoreDto | null> {
  try {
    const store = await api().stores.get(id);
    return store.point ? (store as MapStoreDto) : null;
  } catch {
    return null;
  }
}

export async function listCategories(): Promise<CategoryDto[]> {
  return api().catalog.categories();
}

export async function listProducts(
  query: { storeId?: string; categoryId?: string; search?: string; onSale?: boolean } = {},
): Promise<ProductDto[]> {
  const page = await api().catalog.products({ ...query, pageSize: 100 });
  return page.items;
}

/** The goods of the stores within reach of that point, and those stores: one city's offer. */
export async function listCityGoods(
  near: LatLngDto,
): Promise<{ products: ProductDto[]; stores: MapStoreDto[] }> {
  const [products, stores] = await Promise.all([listProducts(), listStores(near)]);
  const here = new Set(stores.map((store) => store.id));
  return { products: products.filter((product) => here.has(product.storeId)), stores };
}

/** The basket's own products, sold out ones included, so every line can be priced. */
export async function listProductsByIds(ids: readonly string[]): Promise<ProductDto[]> {
  if (ids.length === 0) return [];
  const page = await api().catalog.products({ ids: [...ids], availableOnly: false, pageSize: 100 });
  return page.items;
}

export async function getProduct(id: string): Promise<ProductDto | null> {
  try {
    return await api().catalog.product(id);
  } catch {
    return null;
  }
}
