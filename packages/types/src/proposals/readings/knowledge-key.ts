/**
 * The reading of an ask about a KNOWLEDGE KEY, a runbook the pod keeps by
 * name and every agent recalls (`knowledgeKey/create`, `knowledgeKey/update`,
 * `knowledgeKey/archive`, filed by the pod's one write of a key,
 * `services/knowledge/write-knowledge-key.ts`). What the reviewer approves:
 * which key, in which space (or the whole pod), the value it replaces and the
 * new one. Read from the payload the pod stored, never guessed. Pure.
 */

/** Past this many characters a value is cut for the card. */
export const KNOWLEDGE_KEY_EXCERPT_CHARS = 400;

/** A value as the card shows it: its start, and whether more follows. */
export interface KnowledgeKeyExcerpt {
  text: string;
  cut: boolean;
}

export interface KnowledgeKeyRequestView {
  act: "create" | "update" | "archive";
  /** The key, `namespace:slug`. */
  key: string;
  /** Every space reads it (no space stored). */
  podWide: boolean;
  /** The space's name as it stood when filed; null when pod-wide or unknown. */
  spaceName: string | null;
  /** What it holds after approval: a create's or an update's value. */
  value: KnowledgeKeyExcerpt | null;
  /** What it held when filed: the value an update replaces or an archive retires. */
  before: KnowledgeKeyExcerpt | null;
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

function excerpt(v: unknown): KnowledgeKeyExcerpt | null {
  if (typeof v !== "string") return null;
  const cut = v.length > KNOWLEDGE_KEY_EXCERPT_CHARS;
  return {
    text: cut ? `${v.slice(0, KNOWLEDGE_KEY_EXCERPT_CHARS).trimEnd()}…` : v,
    cut,
  };
}

/**
 * The request, or null when the payload carries none. `proposalType` is the
 * row's (`create` | `update` | `archive`, or the dotted `knowledgeKey.<act>`).
 */
export function knowledgeKeyRequestView(
  payload: unknown,
  proposalType: string | null | undefined
): KnowledgeKeyRequestView | null {
  const top = rec(payload);
  const data = rec(top?.data) ?? top;
  if (!data) return null;
  const type = (proposalType ?? "").replace(/^knowledgeKey\./, "");
  const act =
    type === "create" || type === "update" || type === "archive" ? type : null;
  const key = text(data.key);
  if (!act || !key) return null;
  return {
    act,
    key,
    podWide: !text(data.workspaceId),
    spaceName: text(data.spaceName),
    value: act === "archive" ? null : excerpt(data.value ?? ""),
    before: act === "create" ? null : excerpt(data.before),
  };
}
