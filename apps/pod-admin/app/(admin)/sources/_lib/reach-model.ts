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

export interface ScopeChip {
  /** The scope as the provider wrote it (a title, and what is copied). */
  value: string;
  /** The short name drawn on the chip. */
  label: string;
}

export type ReachView =
  | { state: "listed"; shown: ScopeChip[]; hidden: number; all: ScopeChip[] }
  | { state: "not_reported" }
  | { state: "not_read" };

/** How many scopes a table row draws before "+N more". */
export const REACH_ROW_CAP = 3;

/**
 * A scope's short name. A URL scope (Google's
 * `https://www.googleapis.com/auth/gmail.readonly`, Microsoft's
 * `https://graph.microsoft.com/Mail.Read`) reads by its last path segment, or
 * its host when it has no path; any other scope reads as written.
 */
export function scopeLabel(scope: string): string {
  if (!/^https?:\/\//i.test(scope)) return scope;
  try {
    const url = new URL(scope);
    const last = url.pathname.split("/").filter(Boolean).pop();
    return last ?? url.host;
  } catch {
    return scope;
  }
}

export function describeReach(
  row: ReachInput,
  cap: number = REACH_ROW_CAP
): ReachView {
  const scopes = (row.scopes ?? []).filter((s) => s.trim().length > 0);
  if (scopes.length > 0) {
    const all = scopes.map((value) => ({ value, label: scopeLabel(value) }));
    return {
      state: "listed",
      all,
      shown: all.slice(0, cap),
      hidden: Math.max(0, all.length - cap),
    };
  }
  return row.scopesReadAt ? { state: "not_reported" } : { state: "not_read" };
}
