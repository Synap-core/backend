/**
 * What a space's default Home draws, from what `workspaces.defaultHome`
 * answers. Pure: whether the space or an extension leads, which types are
 * shown, and what the map's picture holds.
 */
import type { AppRouter } from "@synap-core/api-types";
import { startOfTodayIn, todayInTimeZone } from "@synap-core/types/time";
import type { inferRouterOutputs } from "@trpc/server";
import { kindHref } from "../../../(admin)/kinds/_lib/kind-cards-model";
import {
  SCOPE_PARAM,
  scopeParam,
} from "../../../(admin)/components/scope-nav/scope";
import type { HomeState } from "../model";

export type DefaultHomeRead =
  inferRouterOutputs<AppRouter>["workspaces"]["defaultHome"];
export type HomeExtension = DefaultHomeRead["extensions"][number];
export type HomeType = HomeExtension["types"][number];
export type HomeRecord = HomeExtension["recent"][number];
export type HomeFirstStep = NonNullable<HomeExtension["firstStep"]>;

/** Rows a list of the default Home shows at rest. */
export const HOME_ROWS = 3;
/** Type tiles the default Home shows at rest. */
export const HOME_TILES = 8;
/** Types the map's picture draws in one line. */
export const PICTURE_TYPES = 6;
const JUST_ADDED_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * Whether a space's page draws the default Home: nothing is its Home, and no
 * choice waits for review (the invitation says that one).
 */
export function drawsDefaultHome(
  home: Pick<HomeState, "state">,
  waiting: boolean
): boolean {
  return home.state === "unbound" && !waiting;
}

export const onExtensions = (home: DefaultHomeRead): HomeExtension[] =>
  home.extensions.filter((e) => e.state === "on");

/**
 * The extension that leads a space with no type of its own: the newest that
 * has a next move, else the newest; never one that could not be read. Null:
 * the space leads itself.
 */
export function leadExtension(home: DefaultHomeRead): HomeExtension | null {
  if (home.own.types.some((x) => !x.role)) return null;
  const on = onExtensions(home).filter((e) => !e.failed);
  return on.find((e) => e.firstStep) ?? on[0] ?? null;
}

/**
 * The types of the space, its own then its extensions', each once, the used
 * ones first. A role is worn by a record, so it is not one of them.
 */
export function spaceTypes(home: DefaultHomeRead): HomeType[] {
  const all = [
    ...home.own.types,
    ...onExtensions(home).flatMap((e) => e.types),
  ].filter((x) => !x.role);
  return byCount([...new Map(all.map((x) => [x.slug, x])).values()]);
}

/** A type's page, opened inside the space: the sidebar stays the space's. */
export function typeHref(spaceId: string, slug: string): string {
  const scope = scopeParam({ kind: "workspace", id: spaceId });
  return `${kindHref(slug)}?${SCOPE_PARAM}=${encodeURIComponent(scope)}`;
}

/** Most records first: a type nobody uses never hides one that is used. */
export const byCount = (types: readonly HomeType[]): HomeType[] =>
  [...types].sort((a, b) => b.count - a.count);

export const usedTypes = (types: readonly HomeType[]): HomeType[] =>
  types.filter((x) => x.count > 0);

export function justAdded(ext: HomeExtension, now = Date.now()): boolean {
  const at = ext.installedAt ? Date.parse(ext.installedAt) : NaN;
  return now - at < JUST_ADDED_DAYS * DAY_MS;
}

/**
 * A record's date when it is today or later in the reader's zone, else null:
 * a day (`2026-12-23`) by its calendar day, a date with a time by its instant.
 */
export function upcoming(
  date: string | null,
  now = new Date(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
): string | null {
  if (!date) return null;
  const ahead = date.includes("T")
    ? Date.parse(date) >= startOfTodayIn(timeZone, now).getTime()
    : date >= todayInTimeZone(timeZone, now);
  return ahead ? date : null;
}

export interface PictureLine {
  key: string;
  name: string;
  types: HomeType[];
  more: number;
}

/** The map's picture: a line for the space, one per extension on, used types only. */
export function pictureLines(
  home: DefaultHomeRead,
  spaceName: string
): PictureLine[] {
  return [
    { key: "", name: spaceName, types: home.own.types },
    ...onExtensions(home).map((e) => ({
      key: e.slug,
      name: e.name,
      types: e.types,
    })),
  ].flatMap(({ key, name, types }) => {
    const used = byCount(usedTypes(types));
    return used.length === 0
      ? []
      : [
          {
            key,
            name,
            types: used.slice(0, PICTURE_TYPES),
            more: Math.max(0, used.length - PICTURE_TYPES),
          },
        ];
  });
}
