/**
 * What a connected service may reach, as Sources shows it. Pure.
 *
 * `connectors.allConnections` returns, per connection, the OAuth scopes its
 * provider GRANTED (`scopes`) and when the pod read them (`scopesReadAt`).
 * Three states, never folded together:
 *   - `listed`       — the provider named its scopes;
 *   - `not_reported` — the pod read the connection and the provider named
 *                      none (founder, 7 Dec 2026: show "Not reported", never
 *                      the scopes that were asked for);
 *   - `not_read`     — the pod has not read them yet (no read answered).
 */

export interface ReachInput {
  scopes?: string[] | null;
  scopesReadAt?: Date | string | null;
}

/** What a scope is about, in the areas a person knows. */
export type ScopeArea =
  | "mail"
  | "calendar"
  | "contacts"
  | "files"
  | "documents"
  | "sheets"
  | "tasks"
  | "messages"
  | "code"
  | "profile"
  | "stay"
  | "other";

export interface ReachArea {
  area: ScopeArea;
  /** True only when every scope of the area says it reads. */
  readOnly: boolean;
}

export type ReachView =
  | { state: "listed"; areas: ReachArea[]; scopes: string[] }
  | { state: "not_reported" }
  | { state: "not_read" };

/** The words a scope is made of, per area, first match wins. */
const AREA_WORDS: ReadonlyArray<[ScopeArea, readonly string[]]> = [
  ["stay", ["offline"]],
  ["mail", ["gmail", "mail"]],
  ["calendar", ["calendar", "calendars"]],
  ["contacts", ["contacts", "people"]],
  ["sheets", ["spreadsheets", "sheets"]],
  ["documents", ["documents", "document", "docs"]],
  ["files", ["drive", "files", "file"]],
  ["tasks", ["tasks"]],
  ["messages", ["channels", "chat", "messages", "im", "mpim", "groups"]],
  ["code", ["repo", "repos", "workflow", "gist"]],
  [
    "profile",
    ["user", "users", "userinfo", "profile", "email", "openid", "org"],
  ],
];

const CHANGE_WORDS = ["write", "readwrite", "send", "modify", "manage"];

/**
 * One scope as an area and whether it only reads. A URL scope (Google's
 * `https://www.googleapis.com/auth/gmail.readonly`, Microsoft's
 * `https://graph.microsoft.com/Mail.Read`) is read by its last path segment,
 * or its host when it has no path. A scope of no known area is "other": it is
 * said as such, never guessed.
 */
export function scopeArea(scope: string): ReachArea {
  let name = scope;
  if (/^https?:\/\//i.test(scope)) {
    try {
      const url = new URL(scope);
      name = url.pathname.split("/").filter(Boolean).pop() ?? url.host;
    } catch {
      name = scope;
    }
  }
  const words = name.toLowerCase().split(/[^a-z]+/);
  const area =
    AREA_WORDS.find(([, known]) => known.some((w) => words.includes(w)))?.[0] ??
    "other";
  const readOnly =
    words.some((w) => w === "read" || w === "readonly") &&
    !words.some((w) => CHANGE_WORDS.includes(w));
  return { area, readOnly };
}

export function describeReach(row: ReachInput): ReachView {
  const scopes = (row.scopes ?? []).filter((s) => s.trim().length > 0);
  if (scopes.length > 0) {
    const areas = new Map<ScopeArea, boolean>();
    for (const { area, readOnly } of scopes.map(scopeArea)) {
      areas.set(area, (areas.get(area) ?? true) && readOnly);
    }
    return {
      state: "listed",
      areas: [...areas].map(([area, readOnly]) => ({ area, readOnly })),
      scopes,
    };
  }
  return row.scopesReadAt ? { state: "not_reported" } : { state: "not_read" };
}
