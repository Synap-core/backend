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
  /** The path names no account (hosted-auth link). */
  | { kind: "none" }
  /** The path names this account (`/{account_id}/...`, `/accounts/{id}`). */
  | { kind: "account"; accountId: string }
  /** The account list: its answer is filtered to the caller's own. */
  | { kind: "list" }
  /** Not a path this door can attribute to an account. */
  | { kind: "refuse" };

/** Roots of the v2 API that are not an account id. */
const ACCOUNTLESS_ROOTS = new Set(["auth"]);

/**
 * Derive the account a Unipile v2 call acts on from its path alone: v2 puts
 * the account id first (`/{account_id}/...`), and `/accounts/{id}` names one
 * directly. Nothing here knows a verb by name, so a verb added later is
 * covered. A path it cannot read is refused, never passed.
 */
export function unipileAccountOfPath(
  method: string,
  path: string
): UnipileAccountScope {
  const rel = path.replace(/^https?:\/\/[^/]+/i, "");
  const pathOnly = rel.split(/[?#]/, 1)[0] ?? "";
  const raw = pathOnly.split("/").filter((s) => s.length > 0);
  return unipileAccountOfSegments(method, withoutVersion(raw));
}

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
        ? { kind: "list" }
        : { kind: "refuse" };
    }
    return { kind: "account", accountId: second };
  }
  if (ACCOUNTLESS_ROOTS.has(root)) return { kind: "none" };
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
export function accountsNamedOutsidePath(url: URL, body: unknown): string[] {
  const out: string[] = [];
  for (const key of ACCOUNT_KEYS) {
    for (const v of url.searchParams.getAll(key)) {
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

export type UnipileCallVerdict =
  /** Not a call to the messaging provider: nothing to check. */
  | { applies: false }
  | { applies: true; allowed: false }
  | { applies: true; allowed: true; scope: UnipileAccountScope };

/**
 * Decide a vault call on the URL it will really be sent to (the composed one,
 * after the host and path were put together), before anything is resolved or
 * sent: the provider's host, the account its path names (after any version
 * segment), and any account the query or body names too. All of them must be
 * the caller's own, and the same one the path names.
 */
export async function unipileCallVerdict(args: {
  userId: string;
  method: string;
  url: URL;
  body: unknown;
}): Promise<UnipileCallVerdict> {
  const { userId, method, url, body } = args;
  if (!isUnipileHost(url.hostname)) return { applies: false };
  const refused: UnipileCallVerdict = { applies: true, allowed: false };
  const scope = unipileAccountOfSegments(
    method,
    withoutVersion(url.pathname.split("/").filter((s) => s.length > 0))
  );
  if (scope.kind === "refuse") return refused;
  if (scope.kind === "account") {
    if (!(await callerOwnsMessagingAccount(userId, scope.accountId))) {
      return refused;
    }
  }
  for (const named of accountsNamedOutsidePath(url, body)) {
    if (scope.kind === "account") {
      if (named !== scope.accountId) return refused;
    } else if (!(await callerOwnsMessagingAccount(userId, named))) {
      return refused;
    }
  }
  return { applies: true, allowed: true, scope };
}
