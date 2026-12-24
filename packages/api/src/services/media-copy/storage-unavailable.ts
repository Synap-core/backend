/**
 * Is this storage error "the pod has no usable object storage" (the storage
 * factory's ValidationError: a missing R2 key, an unknown provider), as
 * opposed to one failed write? Shared by the one door for outside media
 * (`acquire-media-bytes.ts`) and the media copies, so neither depends on the
 * other's file.
 */
export function isStorageUnconfigured(err: unknown): boolean {
  const e = err as { name?: unknown; context?: { provider?: unknown } } | null;
  return e?.name === "ValidationError" && e.context?.provider !== undefined;
}
