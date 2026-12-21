/**
 * `spaceNav`: a space's or a project's own sidebar (decision 573c6a88,
 * founder 9 Dec 2026): it mirrors the pod's sections inside the scope.
 * Each case rules out a wrong outcome: a space that still lists its kinds,
 * processes or views (they live on Data, Engine and Views now); chats
 * that cannot be hidden, or a project's (it has none in the sidebar); a
 * project that loses its goals and spaces; a failed read drawn as empty; a
 * project offered a Settings door to nothing.
 */
import { describe, expect, it } from "vitest";
import { SPACE_NAV_CAP, spaceNav, type SpaceNav } from "./index.js";

const ws = { kind: "workspace", id: "ws-1" } as const;
const project = { kind: "project", id: "p-1" } as const;

const keys = (nav: SpaceNav) => [
  nav.home.key,
  ...nav.before.map((g) => `group:${g.key}`),
  ...nav.sections.map((r) => r.key),
  ...nav.after.map((g) => `group:${g.key}`),
  ...(nav.settings ? [nav.settings.key] : []),
];

describe("spaceNav: a space", () => {
  it("is Home, Views, Pages, Building blocks, Data, Engine, its chats, Settings", () => {
    const nav = spaceNav({ scope: ws, chats: [{ id: "c1", title: "Team" }] });
    expect(keys(nav)).toEqual([
      "home",
      "section:views",
      "section:pages",
      "section:buildingBlocks",
      "section:data",
      "section:engine",
      "group:chats",
      "settings",
    ]);
    expect(nav.sections.map((r) => r.target)).toEqual([
      { kind: "section", section: "views" },
      { kind: "section", section: "pages" },
      { kind: "section", section: "buildingBlocks" },
      { kind: "section", section: "data" },
      { kind: "section", section: "engine" },
    ]);
    expect(nav.settings?.target).toEqual({ kind: "settings" });
  });

  it("draws its chats as doors, always (no group can be hidden), a room with no title dropped", () => {
    const nav = spaceNav({
      scope: ws,
      chats: [
        { id: "c1", title: "Team" },
        { id: "c2", title: null },
        { id: "c3", title: "  " },
      ],
    });
    expect(nav.after).toEqual([
      {
        key: "chats",
        rows: [
          { key: "chat:c1", target: { kind: "chat", id: "c1" }, label: "Team" },
        ],
        cap: SPACE_NAV_CAP,
      },
    ]);
  });

  it("omits the chats when there are none, and names a failed read", () => {
    expect(spaceNav({ scope: ws, chats: [] }).after).toEqual([]);
    const failed = spaceNav({ scope: ws, chats: null });
    expect(failed.after).toEqual([]);
    expect(failed.unavailable).toEqual(["chats"]);
  });
});

describe("spaceNav: a project", () => {
  it("is Home, its goals, the spaces it uses, Views, Building blocks, Data, Engine; no Settings, no chats", () => {
    const nav = spaceNav({
      scope: project,
      goals: [{ id: "g1", name: "Launch" }],
      spaces: [
        { id: "s2", name: "Sales" },
        { id: "s1", name: "Brand" },
      ],
      chats: [{ id: "c1", title: "Launch room" }],
    });
    expect(keys(nav)).toEqual([
      "home",
      "group:goals",
      "group:spaces",
      "section:views",
      "section:pages",
      "section:buildingBlocks",
      "section:data",
      "section:engine",
    ]);
    expect(nav.before[1].rows.map((r) => r.label)).toEqual(["Brand", "Sales"]);
    expect(nav.before[0].rows[0].target).toEqual({ kind: "goal", id: "g1" });
    expect(nav.settings).toBeNull();
  });

  it("names only a project's own failed parts", () => {
    const nav = spaceNav({
      scope: project,
      goals: null,
      spaces: [],
      chats: null,
    });
    expect(nav.unavailable).toEqual(["goals"]);
  });
});
