export const DEFAULT_HEAP_MB = 6144;

/**
 * NODE_OPTIONS for the type generator: a heap size the caller already set
 * (CI sets --max-old-space-size=8192 on its 16 GB runner) is kept; otherwise
 * the default is added after whatever else was there.
 */
export function nodeOptionsWithHeap(existing) {
  if (existing && /--max[-_]old[-_]space[-_]size[=\s]/.test(existing)) {
    return existing;
  }
  return `${existing ? existing + " " : ""}--max-old-space-size=${DEFAULT_HEAP_MB}`;
}
