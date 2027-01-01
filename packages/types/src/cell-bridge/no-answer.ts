/**
 * Did a tRPC client call fail because NO POD ANSWERED it (offline, a restart,
 * a proxy's own page)? The client wraps what `fetch` or the JSON parser threw:
 * no `data` (a pod's refusal always carries it) and a `TypeError` or a
 * `SyntaxError` behind it. A cancelled call, or any other wrapped error, is not
 * one: nothing is guessed about the network.
 *
 * A leaf (no import): the ask model reads it too (`../ask/embed.ts`), and must
 * not carry the bridge's op tables into every bundle.
 */
export function noPodAnswered(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; data?: unknown; cause?: unknown };
  if (e.name !== "TRPCClientError" || e.data) return false;
  const cause = (e.cause as { name?: unknown } | null | undefined)?.name;
  return cause === "TypeError" || cause === "SyntaxError";
}
