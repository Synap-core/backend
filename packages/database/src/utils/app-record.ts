/**
 * The APP record's words (design 490b7334, Lane D1b): an app made ON the pod
 * (a site, a private app, a landing page) is an entity of the system kind
 * `app`, seeded by `ensure-system-profiles.ts` with its ONE lifecycle
 * `appStatus` (`ensure-system-lifecycles.ts`). Pure: the seeder, the playbook
 * app bundle and the `apps.madeOnPod` read all name the kind and its values
 * from here, so they cannot drift.
 *
 * It is NOT the `apps` table: that table is App Connect's security identity
 * (OAuth client, grants, keys), written only by its own door. An app record is
 * pod content a person owns, moves and finds.
 */

/** The kind's slug. */
export const APP_KIND = "app" as const;

/** What kind of app it is. */
export const APP_TYPES = ["site", "private-app", "landing"] as const;
export type AppType = (typeof APP_TYPES)[number];

/** Who made it. */
export const APP_MADE_BY = ["website-factory", "playbook"] as const;
export type AppMadeBy = (typeof APP_MADE_BY)[number];

/** How far one read reaches: the app's own space, or the whole pod. */
export const APP_READ_SCOPES = ["space", "pod"] as const;
export type AppReadScope = (typeof APP_READ_SCOPES)[number];

/** One kind the app reads (`reads`): kinds, never entity ids. */
export interface AppRead {
  kind: string;
  scope: AppReadScope;
}

/**
 * The `reads` a stored value holds, read defensively: an entry that is not
 * `{kind: string, scope?: "space" | "pod"}` is dropped (a missing scope reads
 * `space`, the narrower one). Never throws.
 */
export function readAppReads(value: unknown): AppRead[] {
  if (!Array.isArray(value)) return [];
  const out: AppRead[] = [];
  for (const raw of value) {
    const kind = (raw as { kind?: unknown } | null)?.kind;
    if (typeof kind !== "string" || kind.trim() === "") continue;
    const scope = (raw as { scope?: unknown }).scope;
    out.push({
      kind: kind.trim(),
      scope: scope === "pod" ? "pod" : "space",
    });
  }
  return out;
}
