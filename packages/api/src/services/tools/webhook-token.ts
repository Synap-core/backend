/**
 * The secret part of a tool's incoming webhook address
 * (`metadata.<provider>.webhook.token`). No read of a tool carries it: only the
 * door that makes the address answers it, to who connected the tool
 * (`provisionInboundWebhook`).
 *
 * A save never touches it either: whatever it sends, or leaves out, the stored
 * one stays. A new address is that door's to make, and an agent's call there is
 * a request.
 */
type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json =>
  !!v && typeof v === "object" && !Array.isArray(v);

const hasToken = (webhook: unknown): webhook is Json & { token: string } =>
  isRecord(webhook) &&
  typeof webhook.token === "string" &&
  webhook.token !== "";

/** The row as a reader gets it. */
export function withoutWebhookToken<T extends { metadata?: unknown }>(
  tool: T
): T {
  if (!isRecord(tool.metadata)) return tool;
  const metadata: Json = { ...tool.metadata };
  for (const [key, part] of Object.entries(metadata)) {
    if (!isRecord(part) || !isRecord(part.webhook)) continue;
    const { token: _token, ...webhook } = part.webhook;
    metadata[key] = { ...part, webhook };
  }
  return { ...tool, metadata };
}

/** `sent` with the tokens as they are stored, whatever it says of them. */
export function withStoredWebhookTokens(sent: Json, stored: unknown): Json {
  const saved = withoutWebhookToken({ metadata: sent }).metadata;
  if (!isRecord(stored)) return saved;
  for (const [key, part] of Object.entries(stored)) {
    if (!isRecord(part) || !hasToken(part.webhook)) continue;
    const next = isRecord(saved[key]) ? saved[key] : {};
    saved[key] = {
      ...next,
      webhook: {
        ...(isRecord(next.webhook) ? next.webhook : {}),
        token: part.webhook.token,
      },
    };
  }
  return saved;
}

/**
 * Beside the token, what decides whose delivery is believed, whom it acts for
 * and where it lands.
 */
const TRUSTED = ["secretVaultRef", "ownerUserId", "workspaceId"] as const;

/** The trusted fields of one webhook; only those a save changes are present. */
export type ChangedWebhookTrust = {
  [field in (typeof TRUSTED)[number]]?: unknown;
};

/**
 * What saving `sent` changes of the trusted fields, one entry per webhook, each
 * with the value sent. A part left out changes too: the metadata is replaced
 * whole. Who may make the change, and what it may name:
 * `services/webhooks/webhook-acts-for.ts`.
 */
export function changedWebhookTrust(
  sent: Json,
  stored: unknown
): ChangedWebhookTrust[] {
  const before = isRecord(stored) ? stored : {};
  const webhookOf = (metadata: Json, key: string): Json => {
    const part = metadata[key];
    return isRecord(part) && isRecord(part.webhook) ? part.webhook : {};
  };
  return [...new Set([...Object.keys(before), ...Object.keys(sent)])].flatMap(
    (key) => {
      const next = webhookOf(sent, key);
      const was = webhookOf(before, key);
      const changed = TRUSTED.filter(
        (field) => (next[field] ?? null) !== (was[field] ?? null)
      );
      return changed.length === 0
        ? []
        : [Object.fromEntries(changed.map((field) => [field, next[field]]))];
    }
  );
}

/** A template's metadata: it knows no person and no space of this pod. */
export function withoutWebhookTrust(metadata: Json): Json {
  const out: Json = { ...metadata };
  for (const [key, part] of Object.entries(out)) {
    if (!isRecord(part) || !isRecord(part.webhook)) continue;
    const webhook = { ...part.webhook };
    for (const field of ["token", ...TRUSTED]) delete webhook[field];
    out[key] = { ...part, webhook };
  }
  return out;
}
