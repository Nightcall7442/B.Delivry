/** One page of a paged list, as the API returns it. */
interface Page<T> {
  items: T[];
  pagination: { hasNext: boolean };
}

/**
 * Every row of a paged list, page after page from the first. `maxPages` caps a list that has grown
 * into an incident; `complete` says whether the last page was reached, so the screen can tell the
 * desk it is looking at part of the list. An empty page ends the walk even if the API says there
 * is more, so a miscounted total cannot loop forever.
 */
export async function collectPages<T>(
  fetchPage: (page: number) => Promise<Page<T>>,
  maxPages: number = Number.POSITIVE_INFINITY,
): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const { items: rows, pagination } = await fetchPage(page);
    items.push(...rows);
    if (!pagination.hasNext || rows.length === 0) return { items, complete: true };
  }
  return { items, complete: false };
}
