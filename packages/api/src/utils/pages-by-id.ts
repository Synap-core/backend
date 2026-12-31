/**
 * A whole list in bounded pages, for a read that must miss nothing. Paged by
 * the row's own id, never by offset: a row that arrives or leaves between two
 * pages moves no other row across the edge. The pages come in id order; the
 * caller sorts.
 */

/**
 * The most rows a whole read takes. A list this long is said to be cut (the
 * caller's `truncated`), so a runaway queue cannot fill the pod's memory.
 */
export const WHOLE_LIST_MAX = 5_000;
export const WHOLE_LIST_PAGE = 500;

export async function* pagesById<T extends { id: string }>(
  read: (after: string | null, size: number) => Promise<T[]>,
  size: number = WHOLE_LIST_PAGE
): AsyncGenerator<T[]> {
  let after: string | null = null;
  for (let taken = 0; taken < WHOLE_LIST_MAX; taken += size) {
    const page: T[] = await read(after, size);
    if (page.length > 0) yield page;
    if (page.length < size) return;
    after = page[page.length - 1]!.id;
  }
}

export async function allById<T extends { id: string }>(
  read: (after: string | null, size: number) => Promise<T[]>
): Promise<T[]> {
  const rows: T[] = [];
  for await (const page of pagesById(read)) rows.push(...page);
  return rows;
}
