/**
 * `spaceNav(shape)`: what a space's or a project's own sidebar lists. ONE
 * pure derivation every host reads (pod admin's scoped side nav first; the
 * browser's space rail and a generated app's switcher later), so a space
 * looks like the same app everywhere.
 *
 * The sidebar mirrors the pod's own sections inside the scope (founder,
 * 9 Dec 2026, decision 573c6a88, replacing the kind / process / view rows
 * of plan c3968cb8 S1):
 *
 *   a space    Home · Interfaces · Data · Engine · Chats · Settings
 *   a project  Home · Goals · Spaces · Interfaces · Data · Engine
 *
 * Chats always show (founder, 9 Dec 2026: "The chat part should be kept";
 * the per-browser hide of #1755 left no way back, and is gone).
 *
 * Interfaces (Apps, Pages, Views, Building blocks), Data and Engine open the
 * pages of the pod's sidebar inside the scope (each host filters what its
 * pages can; the rest open whole, the scope's sidebar kept): the kinds live
 * on Data's map, the processes under Engine, the views under Interfaces ›
 * Views. A project has no settings page in pod admin yet, so it lists none
 * (a door to nothing is worse than none).
 *
 * The output names TARGETS, never URLs: each host maps a target to its own
 * route. Chrome rows (Home, the sections, Settings) carry no label: the
 * host words them through its catalog. Every other label is content (a
 * goal's, a space's or a chat's name).
 *
 * A part whose read FAILED is passed as `null` and comes back in
 * `unavailable`; an empty list is an answer ("none"), never the same fact.
 * Empty groups are OMITTED (the plan's Airtable lesson).
 */

import type { Locale } from "../i18n/locale.js";

/** Where the sidebar is: a space or a project. */
export interface SpaceNavScope {
  kind: "workspace" | "project";
  id: string;
}

/** What `spaceNav` reads. A part that could not be read is `null`. */
export interface SpaceNavShape {
  scope: SpaceNavScope;
  /** A space's chats (group rooms). */
  chats?: readonly { id: string; title: string | null }[] | null;
  /** A project's goals. */
  goals?: readonly { id: string; name: string }[] | null;
  /** The spaces a project uses. */
  spaces?: readonly { id: string; name: string }[] | null;
}

/** The pod's sections a scope's sidebar opens, filtered to the scope. */
export const SPACE_NAV_SECTIONS = ["interfaces", "data", "engine"] as const;
export type SpaceNavSection = (typeof SPACE_NAV_SECTIONS)[number];

/** Where a row leads. Hosts map each to a route. */
export type SpaceNavTarget =
  | { kind: "home" }
  | { kind: "settings" }
  | { kind: "section"; section: SpaceNavSection }
  | { kind: "goal"; id: string }
  | { kind: "chat"; id: string }
  | { kind: "space"; id: string }
  // A project's own pages, rows under Home (design note 39964291 §3).
  | { kind: "map" }
  | { kind: "history" };

export interface SpaceNavRow {
  /** Stable, unique in the nav. */
  key: string;
  target: SpaceNavTarget;
  /** Content; absent on chrome rows (the host words them). */
  label?: string;
}

export const SPACE_NAV_GROUPS = ["goals", "spaces", "chats"] as const;
export type SpaceNavGroupKey = (typeof SPACE_NAV_GROUPS)[number];

export interface SpaceNavGroup {
  key: SpaceNavGroupKey;
  /** Every row, in order; the host shows the first `cap`. */
  rows: SpaceNavRow[];
  /** How many rows show before "Show all". */
  cap: number;
}

/** The parts `spaceNav` reads; a failed one is named in `unavailable`. */
export type SpaceNavPart = "chats" | "goals" | "spaces";

export interface SpaceNav {
  scope: SpaceNavScope;
  home: SpaceNavRow;
  /**
   * Rows drawn right under Home: a project's Map and History, which left its
   * Home page for the sidebar. Absent for a space.
   */
  underHome?: SpaceNavRow[];
  /** Groups drawn between Home and the sections (a project's goals and spaces). */
  before: SpaceNavGroup[];
  /** Interfaces, Data, Engine, in that order (the pod sidebar's order). */
  sections: SpaceNavRow[];
  /** Groups drawn after the sections (a space's chats). */
  after: SpaceNavGroup[];
  /** The scope's settings (a space has them; a project has none in pod admin yet). */
  settings: SpaceNavRow | null;
  /** Parts whose read failed: the host says so with Retry. */
  unavailable: SpaceNavPart[];
}

/** Rows shown per group before "Show all". */
export const SPACE_NAV_CAP = 8;

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name);

export function spaceNav(
  shape: SpaceNavShape,
  // Kept for hosts that pass the reader's language: every label here is
  // content now, so nothing is worded.
  _locale: Locale = "en"
): SpaceNav {
  const { scope } = shape;
  const space = scope.kind === "workspace";
  const parts: [SpaceNavPart, unknown][] = space
    ? [["chats", shape.chats]]
    : [
        ["goals", shape.goals],
        ["spaces", shape.spaces],
      ];
  const unavailable: SpaceNavPart[] = [];
  for (const [part, value] of parts) if (value === null) unavailable.push(part);

  const before: SpaceNavGroup[] = [];
  const after: SpaceNavGroup[] = [];

  if (space) {
    // ── Chats: doors to their pages (decision fca43968), always shown ─
    const chats = (shape.chats ?? [])
      .filter((c) => (c.title ?? "").trim().length > 0)
      .map((c): SpaceNavRow => ({
        key: `chat:${c.id}`,
        target: { kind: "chat", id: c.id },
        label: (c.title ?? "").trim(),
      }));
    if (chats.length > 0)
      after.push({
        key: "chats",
        rows: chats,
        cap: SPACE_NAV_CAP,
      });
  } else {
    // ── A project: its goals, the spaces it uses ─────────────────────
    const goals = [...(shape.goals ?? [])].map((g): SpaceNavRow => ({
      key: `goal:${g.id}`,
      target: { kind: "goal", id: g.id },
      label: g.name,
    }));
    if (goals.length > 0)
      before.push({
        key: "goals",
        rows: goals,
        cap: SPACE_NAV_CAP,
      });
    const spaces = [...(shape.spaces ?? [])]
      .sort(byName)
      .map((s): SpaceNavRow => ({
        key: `space:${s.id}`,
        target: { kind: "space", id: s.id },
        label: s.name,
      }));
    if (spaces.length > 0)
      before.push({
        key: "spaces",
        rows: spaces,
        cap: SPACE_NAV_CAP,
      });
  }

  return {
    scope,
    home: { key: "home", target: { kind: "home" } },
    ...(space
      ? {}
      : {
          underHome: [
            { key: "map", target: { kind: "map" } },
            { key: "history", target: { kind: "history" } },
          ] satisfies SpaceNavRow[],
        }),
    before,
    sections: SPACE_NAV_SECTIONS.map((section) => ({
      key: `section:${section}`,
      target: { kind: "section", section },
    })),
    after,
    settings: space ? { key: "settings", target: { kind: "settings" } } : null,
    unavailable,
  };
}
