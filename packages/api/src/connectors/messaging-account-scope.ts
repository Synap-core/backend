/**
 * Account ownership for messaging providers.
 *
 * A messaging account (`messaging_accounts.external_id`, the provider's own
 * account id) belongs to the person who connected it. Every provider action
 * that names an account checks it against that person's rows, whichever door
 * the action comes in by (the REST messaging door, a capability verb).
 */

import { db, and, eq, podParticipantWhere } from "@synap/database";
import { messagingAccounts, users } from "@synap/database/schema";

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
  const h = hostname.toLowerCase().replace(/(?<!\.)\.+$/, "");
  return h === "unipile.com" || h.endsWith(".unipile.com");
}

export type UnipileAccountScope =
  /** Not the messaging provider's host: nothing to check here. */
  | { kind: "not_provider" }
  /**
   * The provider, but the path names no account (hosted-auth link).
   * `named` are the accounts the query or body names: each must be the
   * caller's.
   */
  | { kind: "no_account"; named: string[] }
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
  if (ACCOUNTLESS_ROOTS.has(root)) return { kind: "no_account", named: [] };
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

/** A key names an account when, lower-cased with `_` and `-` dropped, it is one of these. */
const ACCOUNT_KEY_FORMS = new Set([
  "accountid",
  "accountids",
  "accounts",
  "account",
]);
const MAX_DEPTH = 6;
/** What a plain provider account id looks like. Anything else is refused. */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,199}$/;

/**
 * Lower-case, keep only letters and digits, then drop trailing digits: so
 * `account_id`, `Account-ID`, `account_id[]` and `account_id[0]` are one key.
 */
function isAccountKey(key: string): boolean {
  return ACCOUNT_KEY_FORMS.has(
    key
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .replace(/(?<!\d)\d+$/, "")
  );
}

/** Read the ids of one account-named value into `out`; false when it is not plain ids. */
function readAccountValue(value: unknown, out: string[]): boolean {
  const items = Array.isArray(value) ? value : [value];
  if (items.length === 0 || items.length > 100) return false;
  for (const item of items) {
    if (typeof item !== "string") return false;
    for (const part of item.split(",")) {
      const id = part.trim();
      if (!PLAIN_ID.test(id)) return false;
      out.push(id);
    }
  }
  return true;
}

/** Walk a parsed body; false when an account-named value is not plain ids, or it is nested too deep. */
function collectNamedAccounts(
  value: unknown,
  out: string[],
  depth = 0
): boolean {
  if (value === null || typeof value !== "object") return true;
  if (depth > MAX_DEPTH) return false;
  const entries = Array.isArray(value)
    ? value.map((v) => ["", v] as const)
    : Object.entries(value as Record<string, unknown>);
  for (const [k, v] of entries) {
    if (k && isAccountKey(k)) {
      if (!readAccountValue(v, out)) return false;
    } else if (!collectNamedAccounts(readJsonCarried(v), out, depth + 1)) {
      return false;
    }
  }
  return true;
}

/** A string field that carries a JSON object or list is read as that; any other value as is. */
function readJsonCarried(value: unknown): unknown {
  if (typeof value !== "string" || !/^\s*[{[]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Every account the query string or the body names, or null when the call
 * cannot be read safely: an account-named value that is not a plain id (or a
 * list of them), nesting past the limit, or a body that is neither JSON nor
 * form fields nor empty.
 */
function accountsNamedOutsidePath(
  query: URLSearchParams,
  body: unknown
): string[] | null {
  const out: string[] = [];
  for (const [k, v] of query) {
    if (isAccountKey(k)) {
      if (!readAccountValue(v, out)) return null;
    } else if (!collectNamedAccounts(readJsonCarried(v), out, 1)) {
      return null;
    }
  }
  let parsed: unknown = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      if (/^\s*[{[]/.test(body)) return null;
      parsed = Object.fromEntries(new URLSearchParams(body));
    }
  } else if (body !== undefined && body !== null && typeof body !== "object") {
    return null;
  } else if (
    ArrayBuffer.isView(body) ||
    body instanceof ArrayBuffer ||
    (typeof Blob !== "undefined" && body instanceof Blob)
  ) {
    return null;
  }
  return collectNamedAccounts(parsed, out) ? out : null;
}

/**
 * ONE pure derivation of the account a call acts on, from the URL it will
 * really be sent to (the composed one). No database read. A host that is not
 * the provider's (`unipile.com` or a subdomain, any case) is `not_provider`.
 * On the provider's host: the account its path names (after a leading version
 * segment) and any account the query or body names (`account_id`,
 * `accountId`, `accounts` and the same keys in any case or with `_` / `-`
 * moved). When the path names an account, every other named one must be that
 * same account. Anything it cannot read safely is `refuse`. The caller then
 * checks `accountsToCheck(scope)` with `callerOwnsMessagingAccount`.
 */
export function deriveMessagingAccountScope(args: {
  method: string;
  url: URL;
  query: URLSearchParams;
  body: unknown;
}): UnipileAccountScope {
  const { method, url, query, body } = args;
  if (!isUnipileHost(url.hostname)) return { kind: "not_provider" };
  const scope = unipileAccountOfSegments(
    method,
    withoutVersion(url.pathname.split("/").filter((s) => s.length > 0))
  );
  if (scope.kind === "refuse") return scope;
  const named = accountsNamedOutsidePath(query, body);
  if (!named) return { kind: "refuse" };
  if (scope.kind === "account") {
    return named.every((n) => n === scope.accountId)
      ? scope
      : { kind: "refuse" };
  }
  return { ...scope, named } as UnipileAccountScope;
}

/** The accounts the caller must own for this scope to go through. */
export function accountsToCheck(scope: UnipileAccountScope): string[] {
  if (scope.kind === "account") return [scope.accountId];
  if (scope.kind === "refuse" || scope.kind === "not_provider") return [];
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

/**
 * Does the pod have more than one person (agents do not count)? An account the provider lists that
 * nobody holds can be handed to the caller only on a pod of one: with several
 * people it could be somebody else's, so it is claimed only through the hosted
 * sign-in (`messaging-claim-state.ts`).
 */
export async function podHasSeveralMembers(): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.userType, "human"), podParticipantWhere(users.id)))
    .limit(2);
  return rows.length > 1;
}

/**
 * Is this call the request of a hosted sign-in link (`POST /auth/link` on the
 * provider's host, version segment aside)? Its `state` is the pod's to set.
 */
export function isHostedAuthLinkCall(method: string, url: URL): boolean {
  if (method.toUpperCase() !== "POST" || !isUnipileHost(url.hostname)) {
    return false;
  }
  const segs = withoutVersion(
    url.pathname.split("/").filter((s) => s.length > 0)
  ).map((s) => s.toLowerCase());
  return segs.length === 2 && segs[0] === "auth" && segs[1] === "link";
}
