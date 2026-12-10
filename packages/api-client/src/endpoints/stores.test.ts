import { describe, expect, it, vi } from 'vitest';

import { Http } from '../client.js';
import { storesApi } from './stores.js';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('stores.all', () => {
  it('pages through every stall, not only the first hundred', async () => {
    const pages = [
      { items: [{ id: 's1' }, { id: 's2' }], hasNext: true },
      { items: [{ id: 's3' }], hasNext: false },
    ];
    const fetchMock = vi.fn(async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      const { items, hasNext } = pages[page - 1]!;
      return json({
        ok: true,
        data: items,
        meta: { pagination: { page, pageSize: 2, total: 3, totalPages: 2, hasNext } },
      });
    });
    const http = new Http({
      baseUrl: 'http://api',
      tokens: { get: () => null, set: () => undefined },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const all = await storesApi(http).all();

    expect(all.map((store) => store.id)).toEqual(['s1', 's2', 's3']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(first.searchParams.get('anyStatus')).toBe('true');
    expect(first.searchParams.get('pageSize')).toBe('100');
  });
});
