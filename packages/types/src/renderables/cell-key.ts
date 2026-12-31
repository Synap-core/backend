/**
 * A cell key's own name, without its namespace: `cell:pkg:deal-board` →
 * `deal-board`, `generated:weekly-pulse` → `weekly-pulse`, `entity-list` →
 * `entity-list`. The ONE rule both the embed model (`describeEmbed`) and the
 * words (`resolveEmbedWords`, `resolveCellInstanceWords`) name a key by. A
 * leaf: it imports nothing.
 */
export function cellKeyName(cellKey: string): string | null {
  return cellKey.split(":").filter(Boolean).pop() ?? null;
}

/**
 * A cell's key as an address may carry it (`generated:<slug>`,
 * `cell:<pkg>:<name>`, `entity-list`): the charset and length of the pod's own
 * `/open/cell/<key>` route (`OPEN_ID_RE`, `apps/api/src/open-dispatch.ts`),
 * and never `.` or `..`, which a browser reads as a step up the path.
 */
export const CELL_KEY_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.:-]{1,128}$/;

export function isCellKey(value: unknown): value is string {
  return typeof value === "string" && CELL_KEY_RE.test(value);
}
