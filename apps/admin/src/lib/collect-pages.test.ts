import { describe, expect, it } from 'vitest';

import { collectPages } from './collect-pages';

/** A list of `total` numbers served `size` at a time, counting the pages asked for. */
function paged(total: number, size: number) {
  const asked: number[] = [];
  const fetchPage = (page: number) => {
    asked.push(page);
    const items = Array.from({ length: total }, (_, i) => i + 1).slice(
      (page - 1) * size,
      page * size,
    );
    return Promise.resolve({ items, pagination: { hasNext: page * size < total } });
  };
  return { fetchPage, asked };
}

describe('collecting every page', () => {
  it('walks the pages until the last one', async () => {
    const { fetchPage, asked } = paged(5, 2);
    expect(await collectPages(fetchPage)).toEqual({ items: [1, 2, 3, 4, 5], complete: true });
    expect(asked).toEqual([1, 2, 3]);
  });

  it('stops at the cap and says the list is not whole', async () => {
    const { fetchPage, asked } = paged(10, 2);
    expect(await collectPages(fetchPage, 2)).toEqual({ items: [1, 2, 3, 4], complete: false });
    expect(asked).toEqual([1, 2]);
  });

  it('stops at an empty page even when the API says there is more', async () => {
    const result = await collectPages<number>(() =>
      Promise.resolve({ items: [], pagination: { hasNext: true } }),
    );
    expect(result).toEqual({ items: [], complete: true });
  });
});
