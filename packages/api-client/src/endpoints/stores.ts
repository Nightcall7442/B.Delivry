/** Endpoint functions for /stores. */
import type { StoreDto, StoreListQuery, UpdateStoreDto } from '@bazar/types';

import type { Http } from '../client.js';
import type { PageQuery } from './page.js';

export const storesApi = (http: Http) => ({
  list: (query: StoreListQuery & PageQuery = {}) =>
    http.paginated<StoreDto>('/stores', { ...query }),
  get: (id: string) => http.request<StoreDto>('GET', `/stores/${id}`),
  update: (id: string, body: UpdateStoreDto) =>
    http.request<StoreDto>('PATCH', `/stores/${id}`, { body }),
  /**
   * The desk: every stall of the tenant, in review, closed or suspended ones included — page after
   * page, since one page holds at most 100 and a bazaar has more stalls than that.
   */
  all: async (): Promise<StoreDto[]> => {
    const stores: StoreDto[] = [];
    for (let page = 1; ; page += 1) {
      const { items, pagination } = await http.paginated<StoreDto>('/stores', {
        page,
        pageSize: 100,
        anyStatus: true,
      });
      stores.push(...items);
      if (!pagination.hasNext || items.length === 0) return stores;
    }
  },
  /** The desk: the whole shelf from one spreadsheet (see products.service importCsv). */
  importProducts: (id: string, csv: string) =>
    http.request<{ created: number; updated: number; skipped: string[] }>(
      'POST',
      `/stores/${id}/products/import`,
      { body: { csv } },
    ),
  /** The desk: delivered orders of the period as a CSV the accountant opens in Excel. */
  report: (id: string, query: { from?: string; to?: string } = {}) =>
    http.request<{ filename: string; csv: string }>('GET', `/stores/${id}/report`, { query }),
  markArrivals: (
    id: string,
    body: { productIds: string[]; announce: boolean; photoUrl?: string },
  ) =>
    http.request<{ marked: number; notified: number }>('POST', `/stores/${id}/arrivals`, { body }),
});
