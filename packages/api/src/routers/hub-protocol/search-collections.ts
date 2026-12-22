/**
 * The collection names a Hub search request may send, and the index collection
 * each one means.
 */

export const SEARCH_COLLECTIONS = [
  "entities",
  "documents",
  "views",
  "projects",
  "channels",
  "chat_threads",
  "agents",
] as const;

/**
 * The index collection a request names. `chat_threads` is the old name of
 * `channels` (the collection's real name): still accepted so a caller that
 * sends it keeps working. Typesense has no `chat_threads` collection, so
 * passing it on failed the search of it.
 */
export function indexCollection<T extends string>(
  name: T
): Exclude<T, "chat_threads"> {
  return (name === "chat_threads" ? "channels" : name) as Exclude<
    T,
    "chat_threads"
  >;
}
