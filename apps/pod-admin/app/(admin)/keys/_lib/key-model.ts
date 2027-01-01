/**
 * What a key IS, as every keys surface shows it: its category badge, its
 * status pill, its scopes as a list. Pure, so `/keys`, `/my-connections` and
 * the workspace keys tab read one rule and cannot drift.
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import {
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { agentHref, computerHref, navHref } from "../../../../lib/console-nav";
import { DAY_MS } from "../../../../lib/format";
import type { StatusMark } from "../../components/status-pill";
import { appHref } from "../../applications/_lib/app-inventory";
import { ambientCatalogLocale, createT } from "@synap-core/types/i18n";
import { en as KEYS_EN, KEYS_CATALOGS } from "./copy";

/**
 * Who holds a key — `apiKeys.list` / `adminListAll` project it (`KeyHolder`
 * in `packages/api/src/routers/api-keys.ts`), read off the generated router
 * so a change on the pod is a type error here. An app key, a computer key and
 * a person's own token share `keyType: "user_pat"`; only this tells them
 * apart. `null` = the holder row is gone; absent = a list that does not carry
 * it (`listSystemKeys`). An app holder's `appId` is its page on Apps
 * (`holderHref`).
 */
export type KeyHolder = NonNullable<
  inferRouterOutputs<AppRouter>["apiKeys"]["list"][number]["holder"]
>;

/**
 * What a key may touch — `apiKeys.list` / `adminListAll` carry it (`KeyAccess`
 * in `packages/database/src/repositories/grant-repository.ts`): `ungranted`
 * (never had a grant) and `ended` (none is live) both mean it may touch
 * NOTHING (deny by default, P5); `granted` = at least one live grant.
 */
export type KeyAccess =
  inferRouterOutputs<AppRouter>["apiKeys"]["list"][number]["access"];

export interface UnifiedKey {
  id: string;
  userId?: string;
  keyName: string;
  keyPrefix: string;
  keyType?: string | null;
  hubId?: string | null;
  linkedUserId?: string | null;
  /** The space the key is confined to; null = pod-wide. */
  workspaceId?: string | null;
  scope?: string[] | string | null;
  isActive: boolean;
  expiresAt?: Date | string | null;
  lastUsedAt?: Date | string | null;
  usageCount?: number | null;
  createdAt?: Date | string | null;
  revokedAt?: Date | string | null;
  revokedReason?: string | null;
  user?: {
    id: string;
    email: string | null;
    name: string | null;
    userType?: string | null;
  };
  holder?: KeyHolder | null;
  /** What it may touch; absent = a list that does not carry it (`listSystemKeys`). */
  access?: KeyAccess;
}

export type KeyCategory =
  "app" | "computer" | "agent" | "cli" | "service" | "system" | "operator";

/**
 * Badge category, from `keyType` and the key's HOLDER — never from
 * `hubId`/`keyPrefix` heuristics, which mislabeled a self-service `/connect`
 * CLI key (keyType `hub_inbound`, `linkedUserId` set to the human it acts for)
 * as "System".
 *
 * The holder is read because `keyType` alone lies by omission: an app's key
 * (`app-connect.ts`) and a computer's key (`machine-connect.ts`) are minted as
 * `user_pat`, the same type as a person's own token, and both read "Operator"
 * — a human credential — until the holder was on the wire.
 */
export function categorize(k: UnifiedKey): KeyCategory {
  switch (k.keyType) {
    case "is_internal":
      // The trusted Intelligence-Service pod-read key — operator/system tier.
      return "system";
    case "service":
      return "service";
    case "app_person":
      // A person's "Sign in with Synap" token: held by the person, for an app
      // (its name is the key's) — an app connection, not an operator key.
      return "app";
  }
  if (k.holder?.kind === "app") return "app";
  if (k.holder?.kind === "computer") return "computer";
  switch (k.keyType) {
    case "hub_inbound":
      if (k.linkedUserId) {
        return k.hubId?.startsWith("integration:cli") ? "cli" : "agent";
      }
      return "system";
    case "system":
      return "system";
    default:
      // A personal access token: an agent's when an agent holds it, else a
      // person's own (the operator bucket).
      return k.holder?.kind === "agent" ? "agent" : "operator";
  }
}

/** The pod key (`keyType: system`): it may act as any member of the pod. */
export function isPodKey(k: Pick<UnifiedKey, "keyType">): boolean {
  return k.keyType === "system";
}

/** The short mark a list row carries for a pod key. */
export function podKeyMark(): string {
  return createT(ambientCatalogLocale(), KEYS_CATALOGS)("podKey.mark");
}

/**
 * A pod app's hourly access key (spec 17 PB3): `hub_inbound`, held by the
 * app's own agent (`mintAppOAuthAccessKey`). It is how the connection works,
 * not a thing the person manages: each refresh mints the next one, so revoking
 * it does not stop the app. The app (Revoke on its card) is the one control.
 * An App Connect app's key is `user_pat` (`app-connect.ts`) and stays a key.
 */
export function isPodAppAccessKey(k: UnifiedKey): boolean {
  return k.keyType === "hub_inbound" && k.holder?.kind === "app";
}

/** The keys a person manages on `/my-connections`: never a pod app's access key. */
export function managedKeys<K extends UnifiedKey>(keys: readonly K[]): K[] {
  return keys.filter((k) => !isPodAppAccessKey(k));
}

/** Every category, in the order the filter lists them. */
export const KEY_CATEGORIES: readonly KeyCategory[] = [
  "app",
  "computer",
  "agent",
  "cli",
  "service",
  "system",
  "operator",
];

/**
 * A category's word: the vocabulary's noun where the pod has one, else the
 * keys catalog's (en + fr), in the ambient catalog locale.
 */
export function categoryLabel(category: KeyCategory): string {
  switch (category) {
    case "app":
      return resolveObjectNoun("application");
    case "computer":
      return resolveObjectNoun("machine");
    case "agent":
      return resolveObjectNoun("agent");
    default:
      return createT(
        ambientCatalogLocale(),
        KEYS_CATALOGS
      )(`category.${category}` as const);
  }
}

/**
 * The holder's name, for a key a person did not mint for themselves — "which
 * app / computer / agent is this?". A person's own key names no one.
 */
export function holderName(k: UnifiedKey): string | null {
  if (!k.holder || k.holder.kind === "person") return null;
  return k.holder.name?.trim() || null;
}

/**
 * Where the key's holder has its own page: a computer's key opens its
 * computer (the key's `userId` IS the computer), an agent's key its agent
 * (the key's `userId` IS the agent user); an app's key opens its app on
 * Apps. null = the holder has no page to open from here — the row stays a row.
 */
export function holderHref(k: UnifiedKey): string | null {
  if (k.holder?.kind === "computer" && k.userId) return computerHref(k.userId);
  if (k.holder?.kind === "agent" && k.userId) return agentHref(k.userId);
  if (k.holder?.kind === "app" && k.holder.appId) {
    return appHref("key", k.holder.appId);
  }
  return null;
}

/**
 * Where a key row opens: its holder's page first; a key confined to one space
 * with no holder page opens on Keys filtered to that space, focused on it.
 * null = nothing to open — the row stays a row.
 */
export function keyHref(k: UnifiedKey): string | null {
  const holder = holderHref(k);
  if (holder) return holder;
  if (!k.workspaceId) return null;
  return navHref("keys", { space: k.workspaceId, focus: k.id });
}

/**
 * The Keys list narrowed to one holder's keys (an agent's page names its keys
 * and opens them here): the list reads `?q=` as its search.
 */
export function keysOfHolderHref(holderName: string): string {
  return navHref("keys", { q: holderName });
}

/**
 * A key's status pill. An active key with no live grant is "No access", a
 * warning: it authenticates but may touch nothing (deny by default), so
 * "Active" would promise access it does not have (the Synap AI key before the
 * person sets what it may read is one). Only a list that carries `access`
 * can say so; without it the pill keeps to what it knows.
 */
export function keyStatus(apiKey: {
  isActive: boolean;
  expiresAt?: Date | string | null;
  access?: KeyAccess;
}): StatusMark {
  if (!apiKey.isActive) return { kind: "down", label: "Revoked" };
  const exp = apiKey.expiresAt ? new Date(apiKey.expiresAt).getTime() : null;
  if (exp !== null && exp < Date.now())
    return { kind: "stale", label: "Expired" };
  if (apiKey.access === "ungranted" || apiKey.access === "ended")
    return { kind: "stale", label: KEYS_EN["status.noAccess"] };
  if (exp !== null && exp - Date.now() < 7 * DAY_MS)
    return { kind: "stale", label: "Expiring soon" };
  // A dot only: every list says "last used" on its own line already.
  return { kind: "healthy", label: resolveStatusLabel("works"), quiet: true };
}

/** Does it still work: not revoked, not expired? Only such a key is rotated. */
export function isLiveKey(apiKey: {
  isActive: boolean;
  expiresAt?: Date | string | null;
}): boolean {
  return (
    apiKey.isActive &&
    (!apiKey.expiresAt || new Date(apiKey.expiresAt).getTime() > Date.now())
  );
}

export function normalizeScopes(
  s: string[] | string | null | undefined
): string[] {
  if (!s) return [];
  if (Array.isArray(s)) return s;
  return s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

// ─── The list's toolbar: search, type, status, order ────────────────────────

/** What the status filter picks; `live` (every key not revoked) is the default. */
export type KeyStatusFilter =
  "live" | "expiring" | "expired" | "revoked" | "all";

export const KEY_STATUS_FILTERS: readonly {
  key: KeyStatusFilter;
  label: string;
}[] = [
  { key: "live", label: "Not revoked" },
  { key: "expiring", label: "Expiring soon" },
  { key: "expired", label: "Expired" },
  { key: "revoked", label: "Revoked" },
  { key: "all", label: "All statuses" },
];

export type KeySort = "recent" | "oldest" | "name" | "last-used";

export const KEY_SORTS: readonly { key: KeySort; label: string }[] = [
  { key: "recent", label: "Newest first" },
  { key: "oldest", label: "Oldest first" },
  { key: "name", label: "Name A–Z" },
  { key: "last-used", label: "Recently used" },
];

export interface KeyListQuery {
  /** Free text: name, prefix, holder, type, scopes, the person. */
  search: string;
  /** null = every type. */
  type: KeyCategory | null;
  status: KeyStatusFilter;
  /** Only the keys confined to this space; null or absent = every key. */
  space?: string | null;
}

function matchesStatus(k: UnifiedKey, status: KeyStatusFilter): boolean {
  if (status === "all") return true;
  if (status === "revoked") return !k.isActive;
  if (!k.isActive) return false;
  if (status === "live") return true;
  // Expiry only: a key with no access that expires soon is still "expiring".
  const label = keyStatus({
    isActive: k.isActive,
    expiresAt: k.expiresAt,
  }).label;
  return status === "expired" ? label === "Expired" : label === "Expiring soon";
}

/** Every word of the search must appear in what the row shows about the key. */
function matchesSearch(k: UnifiedKey, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [
    k.keyName,
    k.keyPrefix,
    holderName(k),
    categoryLabel(categorize(k)),
    ...normalizeScopes(k.scope),
    k.user?.name,
    k.user?.email,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}

const time = (d: Date | string | null | undefined): number =>
  d ? new Date(d).getTime() : 0;

const KEY_ORDER: Record<KeySort, (a: UnifiedKey, b: UnifiedKey) => number> = {
  recent: (a, b) => time(b.createdAt) - time(a.createdAt),
  oldest: (a, b) => time(a.createdAt) - time(b.createdAt),
  name: (a, b) =>
    a.keyName.localeCompare(b.keyName, undefined, { sensitivity: "base" }),
  // Never used sorts last (time 0).
  "last-used": (a, b) => time(b.lastUsedAt) - time(a.lastUsedAt),
};

/** The keys the toolbar shows, in its order. */
export function queryKeys(
  keys: readonly UnifiedKey[],
  q: KeyListQuery,
  sort: KeySort
): UnifiedKey[] {
  return keys
    .filter(
      (k) =>
        matchesStatus(k, q.status) &&
        (!q.space || k.workspaceId === q.space) &&
        (q.type === null || categorize(k) === q.type) &&
        matchesSearch(k, q.search)
    )
    .sort(KEY_ORDER[sort]);
}

/**
 * How many keys each type would show under the current search and status —
 * the counts beside the type filter's choices. Types with none are left out.
 */
export function keyTypeCounts(
  keys: readonly UnifiedKey[],
  q: Omit<KeyListQuery, "type">
): Map<KeyCategory, number> {
  const counts = new Map<KeyCategory, number>();
  for (const k of queryKeys(keys, { ...q, type: null }, "recent")) {
    const c = categorize(k);
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return counts;
}

/**
 * The values of the Keys list's Space chip (`?space=`, a space's Keys door):
 * a space is offered once a key is confined to it, and the chosen one always
 * is, so the chip never filters while reading "All".
 */
export function keySpaceOptions(
  spaces: readonly { readonly id: string; readonly name: string }[],
  keys: readonly UnifiedKey[],
  chosen: string | null
): { id: string; label: string }[] {
  const holding = new Set(keys.map((k) => k.workspaceId));
  return spaces
    .filter((s) => s.id === chosen || holding.has(s.id))
    .map((s) => ({ id: s.id, label: s.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
