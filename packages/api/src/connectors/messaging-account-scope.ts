/**
 * Account ownership for messaging providers.
 *
 * A messaging account (`messaging_accounts.external_id`, the provider's own
 * account id) belongs to the person who connected it. Every provider action
 * that names an account checks it against that person's rows, whichever door
 * the action comes in by (the REST messaging door, a capability verb).
 */

import { db, and, eq } from "@synap/database";
import { messagingAccounts } from "@synap/database/schema";

/** The one predicate: `userId` holds a messaging account with this provider id. */
export async function callerOwnsMessagingAccount(
  userId: string,
  externalId: string
): Promise<boolean> {
  const row = await db.query.messagingAccounts.findFirst({
    where: and(
      eq(messagingAccounts.userId, userId),
      eq(messagingAccounts.externalId, externalId)
    ),
    columns: { id: true },
  });
  return !!row;
}

export const NOT_YOUR_ACCOUNT_MESSAGE =
  "That account is not one of yours, so nothing was sent.";

/**
 * Is this the messaging provider's host? Decided on the URL a request really
 * goes to (never on the configured string): any host equal to, or under,
 * `unipile.com`, whatever its case or trailing dot.
 */
export function isUnipileHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, "");
  return h === "unipile.com" || h.endsWith(".unipile.com");
}

export type UnipileAccountScope =
  /**
   * The path names no account (hosted-auth link), or the host is not the
   * provider's. `named` are the accounts the query or body names: each must
   * be the caller's.
   */
  | { kind: "none"; named: string[] }
  /**
   * The path names this account (`/{account_id}/...`, `/accounts/{id}`); any
   * account the query or body names is this same one (else `refuse`).
   */
  | { kind: "account"; accountId: string }
  /** The account list: its answer is filtered to the caller's own. */
  | { kind: "list"; named: string[] }
  /** Not a path this door can attribute to an account. */
  | { kind: "refuse" };

/** Roots of the v2 API that are not an account id. */
const ACCOUNTLESS_ROOTS = new Set(["auth"]);

/** Drop a leading version segment (`v2`, `api/v1`): the account follows it. */
function withoutVersion(raw: string[]): string[] {
  let rest = raw;
  if (rest[0]?.toLowerCase() === "api" && /^v\d+$/i.test(rest[1] ?? "")) {
    rest = rest.slice(2);
  } else if (/^v\d+$/i.test(rest[0] ?? "")) {
    rest = rest.slice(1);
  }
  return rest;
}

/** The account a v2 path (version already dropped) acts on; `named` is filled by the caller. */
function unipileAccountOfSegments(
  method: string,
  raw: string[]
): UnipileAccountScope {
  const segments: string[] = [];
  for (const s of raw) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(s);
    } catch {
      return { kind: "refuse" };
    }
    // A dot segment or a separator hidden in a segment would move the call
    // to another account once the URL is normalised.
    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.trim() === ""
    ) {
      return { kind: "refuse" };
    }
    segments.push(decoded);
  }
  const [root, second] = segments;
  if (!root) return { kind: "refuse" };
  if (root === "accounts") {
    if (!second) {
      return method.toUpperCase() === "GET"
        ? { kind: "list", named: [] }
        : { kind: "refuse" };
    }
    return { kind: "account", accountId: second };
  }
  if (ACCOUNTLESS_ROOTS.has(root)) return { kind: "none", named: [] };
  return { kind: "account", accountId: root };
}

/** The provider ids of the caller's own accounts. */
export async function ownedMessagingAccountIds(
  userId: string
): Promise<Set<string>> {
  const rows = await db
    .select({ externalId: messagingAccounts.externalId })
    .from(messagingAccounts)
    .where(eq(messagingAccounts.userId, userId));
  return new Set(rows.map((r) => r.externalId));
}

/**
 * Keep only the caller's own accounts in a Unipile account list answer
 * (`{ data: [{ id, ... }], total_count, ... }`). An answer of another shape is
 * not passed on: it cannot be shown to hold only the caller's accounts.
 */
export function filterUnipileAccountList(
  body: unknown,
  owned: ReadonlySet<string>
): { ok: true; body: unknown } | { ok: false } {
  if (!body || typeof body !== "object") return { ok: false };
  const envelope = body as Record<string, unknown>;
  const data = envelope.data;
  if (!Array.isArray(data)) return { ok: false };
  const mine = data.filter((a) => {
    const id = (a as { id?: unknown } | null)?.id;
    return typeof id === "string" && owned.has(id);
  });
  const next: Record<string, unknown> = { ...envelope, data: mine };
  if ("total_count" in envelope) next.total_count = mine.length;
  // A further page would hold other people's accounts; the caller's are all
  // on the pages already read only if the provider says there are no more, so
  // the cursor is kept: the next page is filtered the same way.
  return { ok: true, body: next };
}

const ACCOUNT_KEYS = new Set(["account_id", "accountId", "accounts"]);

function collectNamedAccounts(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const v of value) collectNamedAccounts(v, out, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (ACCOUNT_KEYS.has(k)) {
      const items = Array.isArray(v) ? v : [v];
      for (const item of items) {
        if (typeof item === "string" || typeof item === "number") {
          for (const part of String(item).split(",")) {
            if (part.trim()) out.push(part.trim());
          }
        }
      }
    } else {
      collectNamedAccounts(v, out, depth + 1);
    }
  }
}

/** Every account the query string or the body names (`account_id`, `accountId`, `accounts`). */
function accountsNamedOutsidePath(
  query: URLSearchParams,
  body: unknown
): string[] {
  const out: string[] = [];
  for (const key of ACCOUNT_KEYS) {
    for (const v of query.getAll(key)) {
      for (const part of v.split(",")) if (part.trim()) out.push(part.trim());
    }
  }
  let parsed = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = undefined;
    }
  }
  collectNamedAccounts(parsed, out);
  return out;
}

/**
 * ONE pure derivation of the account a call acts on, from the URL it will
 * really be sent to (the composed one). No database read. A host that is not
 * the provider's (`unipile.com` or a subdomain, any case) is `none` with
 * nothing named. On the provider's host: the account its path names (after a
 * leading version segment) and any account the query or body names
 * (`account_id`, `accountId`, `accounts`). When the path names an account,
 * every other named one must be that same account, else `refuse`. The caller
 * then checks `accountsToCheck(scope)` with `callerOwnsMessagingAccount`.
 */
export function deriveMessagingAccountScope(args: {
  method: string;
  url: URL;
  query: URLSearchParams;
  body: unknown;
}): UnipileAccountScope {
  const { method, url, query, body } = args;
  if (!isUnipileHost(url.hostname)) return { kind: "none", named: [] };
  const scope = unipileAccountOfSegments(
    method,
    withoutVersion(url.pathname.split("/").filter((s) => s.length > 0))
  );
  if (scope.kind === "refuse") return scope;
  const named = accountsNamedOutsidePath(query, body);
  if (scope.kind === "account") {
    return named.every((n) => n === scope.accountId)
      ? scope
      : { kind: "refuse" };
  }
  return { ...scope, named };
}

/** The accounts the caller must own for this scope to go through. */
export function accountsToCheck(scope: UnipileAccountScope): string[] {
  if (scope.kind === "account") return [scope.accountId];
  if (scope.kind === "refuse") return [];
  return scope.named;
}

/** The scope, or `refuse` when the caller does not own an account it names. */
export async function checkMessagingAccountScope(
  userId: string,
  scope: UnipileAccountScope
): Promise<UnipileAccountScope> {
  if (scope.kind === "refuse") return scope;
  for (const id of accountsToCheck(scope)) {
    if (!(await callerOwnsMessagingAccount(userId, id))) {
      return { kind: "refuse" };
    }
  }
  return scope;
}
