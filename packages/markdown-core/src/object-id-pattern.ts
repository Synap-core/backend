/**
 * THE shape of an object id (a uuid), as regex source, shared by the bare-id
 * rule (`object-ids.ts`) and the type-less marker grammar (`markers.ts`:
 * `[[<id>|Name]]`). Lowercase hex: a caller that reads an id written in
 * capitals passes the `i` flag. Internal: the package index does not export it.
 */
export const UUID_SOURCE =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
