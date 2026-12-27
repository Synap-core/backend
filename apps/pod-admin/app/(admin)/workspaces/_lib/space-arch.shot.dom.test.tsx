// @vitest-environment jsdom
/**
 * Where a space's mark is seen, drawn for the screenshot harness (the readme
 * in `app/_lib/__shots__`): the header line of a space inside a project, and
 * the spaces page; then the mark itself in every size beside a project's, in a
 * long list, under the pointer, in focus and while it loads. The real
 * components, fixture names only. Without `SHOTS_OUT` it proves they draw.
 */
import { describe, expect, it, vi } from "vitest";

const PROJECT = "bbbbbbbb-0000-4000-8000-000000000001";
const SPACES = [
  ["aaaaaaaa-0000-4000-8000-000000000001", "Sail & harbour", 5, null, 31],
  ["aaaaaaaa-0000-4000-8000-000000000002", "Music", 2, "🎵", 118],
  ["aaaaaaaa-0000-4000-8000-000000000003", "Finance", 8, null, 207],
  ["aaaaaaaa-0000-4000-8000-000000000004", "Home & garden", 11, null, 16],
] as const;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () =>
    "/projects/bbbbbbbb-0000-4000-8000-000000000001/spaces/aaaaaaaa-0000-4000-8000-000000000001",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
// The Home behind the header's closed menu is not in the picture.
vi.mock("../../../_lib/scope-home/scope-home", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHomeState: () => ({ state: "none" }),
  useHomeControl: () => ({ write: { state: { kind: "idle" }, mySpaces: [] } }),
  HomePicker: () => null,
}));

import { reads } from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import {
  IdentityMark,
  IdentityMarkSkeleton,
} from "../../../_lib/identity-mark/identity-mark";
import { LensHeader } from "../../components/lens-header";
import SpacesPage from "../page";

const fixtures = () => {
  const overview = SPACES.map(([id, name, colorSlot, icon, entityCount]) => ({
    id,
    name,
    description: null,
    intentLabel: null,
    identity: { colorSlot, ...(icon ? { icon } : {}) },
    systemSlug: null,
    archivedAt: null,
    memberCount: 1,
    entityCount,
    kindCount: 4,
    lastActivityAt: null,
    linkedProjects:
      name === "Sail & harbour"
        ? [{ id: PROJECT, name: "Going far", colorSlot: 5 }]
        : [],
    readsFrom: [],
    feeds: [],
  }));
  return reads()
    .ok("projects.get", {
      project: { id: PROJECT, name: "Going far", colorSlot: 5, icon: null },
    })
    .ok("workspaces.adminGet", {
      id: SPACES[0][0],
      name: SPACES[0][1],
      settings: { identity: { colorSlot: 5 } },
    } as never)
    .ok("workspaces.adminOverview", overview as never)
    .ok("workspaces.overview", overview as never);
};

describe("where a space's mark is seen", () => {
  it.each([
    ["desktop", 1100],
    ["phone", 390],
  ])("%s", async (state, width) => {
    await renderShot({
      screen: "arch",
      state,
      width,
      height: 760,
      reads: fixtures(),
      element: (
        <>
          <div className="flex h-12 items-center border-b border-foreground/10 px-4">
            <LensHeader />
          </div>
          <SpacesPage />
        </>
      ),
      shows: ["Sail & harbour", "Going far", "Music"],
    });
  });
});

const SIZES = ["xs", "sm", "md", "lg"] as const;
const LOOKS = [
  ["workspace", "Sail & harbour", 5, null],
  ["project", "Going far", 5, null],
  ["workspace", "Music", 2, "glyph:music"],
  ["project", "Album one", 2, "glyph:music"],
  ["workspace", "Workshop & materials", 11, null],
  ["workspace", "Travel", 7, "🌍"],
  ["project", "Tour du monde", 3, "🌍"],
  ["workspace", "Finance", 8, null],
  ["project", "Yearly accounts", 8, null],
  ["workspace", "Home & garden", 4, "glyph:briefcase"],
  ["workspace", "Reading", 9, null],
  ["project", "Museum walks", 10, null],
] as const;

const mark = (
  [kind, name, colorSlot, icon]: (typeof LOOKS)[number],
  size: (typeof SIZES)[number]
) => (
  <IdentityMark
    kind={kind}
    size={size}
    place={{ id: name, name, colorSlot, icon }}
  />
);

const Sheet = () => (
  <div className="flex flex-wrap gap-6 p-4">
    <div className="flex flex-col gap-5">
      {SIZES.map((size) => (
        <div key={size} data-size={size} className="flex items-center gap-4">
          {LOOKS.slice(0, 5).map((l) => (
            <span key={l[1]}>{mark(l, size)}</span>
          ))}
        </div>
      ))}
      <div className="flex items-center gap-6">
        {LOOKS.slice(0, 2).flatMap((l) =>
          [{ "data-hover": "true" }, { "data-focus-visible": "true" }].map(
            (state) => (
              <span
                key={`${l[1]}${Object.keys(state)[0]}`}
                className="group/mark"
                {...state}
              >
                {mark(l, "md")}
              </span>
            )
          )
        )}
        <IdentityMarkSkeleton kind="workspace" />
        <IdentityMarkSkeleton kind="project" />
      </div>
    </div>
    <ul className="w-80 rounded-xl bg-content1 px-3 ring-1 ring-foreground/10">
      {LOOKS.map((l) => (
        <li key={l[1]} className="flex h-8 items-center gap-2 text-[13px]">
          {mark(l, "xs")}
          {l[1]}
        </li>
      ))}
    </ul>
  </div>
);

describe("the arch", () => {
  it.each([
    ["desktop", 760],
    ["phone", 390],
  ])("in every size, %s", async (state, width) => {
    const html = await renderShot({
      screen: "arch-sizes",
      state,
      width,
      height: 760,
      reads: reads(),
      element: <Sheet />,
      shows: ["Sail & harbour", "Museum walks"],
    });
    const shapes = (kind: string) =>
      new Set(
        [
          ...html.matchAll(
            new RegExp(`data-place-kind="${kind}"[^>]*class="([^"]*)"`, "g")
          ),
        ].map((m) => m[1]!)
      );
    // One arch for every size; a project's plate has its corner per size.
    expect(shapes("workspace").size).toBe(1);
    expect([...shapes("workspace")][0]).toContain("h-[112.5%] w-[90%]");
    // In the arch the letters are a step of the type scale smaller, two broad
    // ones smaller still; the scale has no step under 11px, so xs and sm keep
    // their size. The four size rows come first, xs to lg.
    const face = (letters: string) =>
      [...html.matchAll(new RegExp(`class="([^"]*)">${letters}<`, "g"))]
        .map((m) => m[1])
        .slice(0, SIZES.length);
    expect(face("WM")).toEqual(["", "", "type-label", "type-meta"]);
    expect(face("SH")).toEqual(["", "", "type-caption", "type-body"]);
    for (const plate of shapes("project"))
      expect(plate).not.toContain("112.5%");
  });
});
