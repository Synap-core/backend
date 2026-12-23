/**
 * What a space's default Home draws, from what `workspaces.defaultHome`
 * answers. Pure: which extension is open, whether it is in use, and what the
 * map's picture shows.
 */
import type { AppRouter } from "@synap-core/api-types";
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
 * The ONE open extension: the one the person opened, else the newest that has
 * a next move, else the newest. Null: none is on, the space leads itself.
 */
export function openExtension(
  home: DefaultHomeRead,
  opened: string | null
): HomeExtension | null {
  const on = onExtensions(home);
  return (
    on.find((e) => e.slug === opened) ??
    on.find((e) => e.firstStep) ??
    on[0] ??
    null
  );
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

/** A record's date when it is today or later, else null. */
export function upcoming(date: string | null, now = new Date()): string | null {
  if (!date) return null;
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  return date.slice(0, 10) >= today ? date : null;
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
