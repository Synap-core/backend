/**
 * Backup settings (ui-design 86437b76 variant B): the page's model over the
 * `backups.getPlan` / `backups.setPlan` doors. Pure.
 *
 * The page never decides which change weakens the plan: the door answers
 * `confirm_required` with the moves, and the page states the consequence of
 * the first one (`leadMove`). One edit here follows the door's own rule
 * (files ride each database copy, FILES_NEED_DATABASE): turning the database
 * off turns files off in the same save, and its confirm says so.
 */
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";

type Out = inferRouterOutputs<AppRouter>["backups"];
export type PlanView = Out["getPlan"];
export type Plan = PlanView["plan"];
/** A place the host reports, or one a pod admin added (W2b, `added`). */
export type Place =
  | NonNullable<PlanView["base"]>["destinations"][number]
  | PlanView["added"][number];
export type SaveAnswer = Out["setPlan"];
export type WeakeningMove = Extract<
  SaveAnswer,
  { status: "confirm_required" }
>["moves"][number];
export type Scope = "database" | "files";

export const EVERY_MINUTES = [15, 60, 360, 1440] as const;
export const DRILL_DAYS = [7, 14, 30] as const;

/** The off-host places: the host's, then the added ones (empty: only this server). */
export function placesOf(view: PlanView): Place[] {
  return [...(view.base?.destinations ?? []), ...view.added];
}

/** An added destination's id (`d-…`, W2b) lives in a scope's `added`. */
const isAdded = (id: string) => id.startsWith("d-");

const chosenOf = (plan: Plan, scope: Scope) =>
  new Set([...(plan[scope].destinations ?? []), ...plan[scope].added]);

/**
 * The host has not said where its off-site copies go (finding cfb51850):
 * the places are unknown, never "none"; the page says so and offers no
 * place control.
 */
export function placesUnknown(view: PlanView): boolean {
  return !view.placesKnown;
}

/** A pod with no off-host place: the self-hosted state, one filled button. */
export function copiesStayHere(view: PlanView): boolean {
  return view.placesKnown && placesOf(view).length === 0;
}

/** The places a scope copies to, in the host's order. */
export function scopePlaces(view: PlanView, scope: Scope): Place[] {
  const chosen = chosenOf(view.plan, scope);
  return placesOf(view).filter((p) => chosen.has(p.id));
}

/** The places a scope does not copy to yet (what its "+ Add" offers first). */
export function placesToAdd(view: PlanView, scope: Scope): Place[] {
  const chosen = chosenOf(view.plan, scope);
  return placesOf(view).filter((p) => !chosen.has(p.id));
}

export function setScopeOn(plan: Plan, scope: Scope, on: boolean): Plan {
  if (scope === "database" && !on)
    return {
      ...plan,
      database: { ...plan.database, enabled: false },
      files: { ...plan.files, enabled: false },
    };
  return { ...plan, [scope]: { ...plan[scope], enabled: on } };
}

export function setEvery(
  plan: Plan,
  minutes: Plan["database"]["everyMinutes"]
): Plan {
  return { ...plan, database: { ...plan.database, everyMinutes: minutes } };
}

export function removePlace(plan: Plan, scope: Scope, id: string): Plan {
  const sc = plan[scope];
  return {
    ...plan,
    [scope]: isAdded(id)
      ? { ...sc, added: sc.added.filter((d) => d !== id) }
      : {
          ...sc,
          destinations: (sc.destinations ?? []).filter((d) => d !== id),
        },
  };
}

export function addPlace(plan: Plan, scope: Scope, id: string): Plan {
  const sc = plan[scope];
  if (chosenOf(plan, scope).has(id)) return plan;
  return {
    ...plan,
    [scope]: isAdded(id)
      ? { ...sc, added: [...sc.added, id] }
      : { ...sc, destinations: [...(sc.destinations ?? []), id] },
  };
}

export function setDrill(plan: Plan, days: Plan["drill"]["everyDays"]): Plan {
  return { ...plan, drill: { everyDays: days } };
}

/** The move whose consequence the confirm states: the widest one. */
const MOVE_ORDER: readonly WeakeningMove[] = [
  "backups_off",
  "database_off",
  "files_off",
  "database_last_offsite_removed",
  "files_last_offsite_removed",
];
export function leadMove(moves: readonly WeakeningMove[]): WeakeningMove {
  return MOVE_ORDER.find((m) => moves.includes(m)) ?? moves[0];
}

/**
 * A confirmed weakening change waiting for a fresh sign-in: kept in this tab
 * across the sign-in round trip and applied once on return, if still recent.
 */
export const PENDING_PLAN_KEY = "synap.backups.pending-plan";
export const PENDING_MAX_AGE_MS = 15 * 60 * 1000;

export function encodePending(plan: Plan, now: Date): string {
  return JSON.stringify({ plan, at: now.toISOString() });
}

export function decodePending(raw: string | null, now: Date): Plan | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as { plan?: unknown; at?: unknown };
    if (typeof p.at !== "string" || !p.plan || typeof p.plan !== "object")
      return null;
    const age = now.getTime() - Date.parse(p.at);
    if (!(age >= 0 && age <= PENDING_MAX_AGE_MS)) return null;
    return p.plan as Plan;
  } catch {
    return null;
  }
}

export const SETTINGS_PATH = "/backups/settings";
export const REAUTH_HREF = `/login?refresh=1&return=${encodeURIComponent(
  SETTINGS_PATH
)}`;
export const ADD_PLACE_HREF = "/backups/destinations/new";
