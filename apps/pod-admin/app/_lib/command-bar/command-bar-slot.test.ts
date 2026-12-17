/**
 * Which bar ⌘K opens (`command-bar-slot.ts`, frame contract 22): the
 * `command-bar` host slot through pod admin's adapter of the one resolution
 * (`objectRendererState`), the page's context the cell is told, and which
 * bar one opening shows.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the bundle names a bar cell and it is installed: that cell (rules out
 *    "pod admin always draws its own bar");
 *  - a space binds another bar cell: that one (rules out "the bundle's
 *    default beats a look someone chose");
 *  - no bar cell, or one made for another slot, or a failed status read:
 *    pod admin's own bar (rules out "nothing opens");
 *  - ⌘K before the cell is ready opens pod admin's bar and keeps it for that
 *    opening; a cell that fails while open hands over (rules out "⌘K waits
 *    for a boot" and "a failed boot is an empty bar");
 *  - words handed to an opening open pod admin's bar (rules out "the cell
 *    opens empty and drops them");
 *  - a pending read never drops a ready cell (rules out "the warm frame
 *    boots again on every first visit");
 *  - a project page is the project in its own space; a member's space or
 *    project page is that scope (rules out "every action from ⌘K refused on
 *    a project page").
 */
import { describe, expect, it } from "vitest";
import {
  COMMAND_BAR_SUBJECT,
  barForOpening,
  commandBarContextOf,
  commandBarScopeOf,
  commandBarSlotOf,
  heldSlot,
} from "./command-bar-slot";
import {
  effectiveRenderersInput,
  objectRendererState,
  type ReadLike,
} from "../object/content/use-object-renderer";

const BUNDLE_BAR = "cell:synap-renderers:command-bar";
const SPACE_BAR = "cell:acme:bar";
const frame = (key: string, contentKind: string) => ({
  key,
  runtime: "frame",
  contentKind,
  viewTypes: [],
});
const ok = (data: unknown): ReadLike => ({
  isLoading: false,
  error: null,
  data,
});
const status = (opts: { bar?: boolean; installed: unknown[] }) =>
  ok({
    bundle: {
      slug: "synap-renderers",
      version: "1.0.0",
      setSha256: "a",
      reactVersion: "19",
    },
    defaults: opts.bar ? { "command-bar": "command-bar" } : {},
    installed: opts.installed,
  });
const unbound = ok({
  "entity-detail": { kind: "builtin" },
  sources: { "entity-detail": "default" },
});
const boundTo = (cellKey: string) =>
  ok({
    "entity-detail": { kind: "cell", cellKey, props: {} },
    sources: { "entity-detail": "workspace" },
  });

const slotOf = (s: ReadLike, effective: ReadLike = unbound) =>
  commandBarSlotOf(
    objectRendererState({ subject: COMMAND_BAR_SUBJECT, status: s, effective })
  );

describe("the command bar slot, through pod admin's adapter", () => {
  it("the bundle's bar cell, when it is installed", () => {
    expect(
      slotOf(
        status({ bar: true, installed: [frame(BUNDLE_BAR, "command-bar")] })
      )
    ).toEqual({ kind: "cell", cellKey: BUNDLE_BAR });
  });

  it("the bundle's bar as a real pod installs it (contentKind 'widget') is still the bar", () => {
    // A pod that installed its bundle before `command-bar` became a content
    // kind (16 Dec 2026) lists the bundle's bar as "widget" (renderers.status
    // of 11 Dec 2026) until its next bundle install.
    expect(
      slotOf(status({ bar: true, installed: [frame(BUNDLE_BAR, "widget")] }))
    ).toEqual({ kind: "cell", cellKey: BUNDLE_BAR });
    // Without the bundle naming it as its bar, a widget cell is no bar.
    expect(
      slotOf(status({ installed: [frame(BUNDLE_BAR, "widget")] }))
    ).toEqual({ kind: "builtin" });
  });

  it("a space's bound bar cell beats the bundle's", () => {
    expect(
      slotOf(
        status({
          bar: true,
          installed: [
            frame(BUNDLE_BAR, "command-bar"),
            frame(SPACE_BAR, "command-bar"),
          ],
        }),
        boundTo(SPACE_BAR)
      )
    ).toEqual({ kind: "cell", cellKey: SPACE_BAR });
  });

  it("no bar cell: pod admin's own bar, the bindings not even read", () => {
    expect(
      slotOf(
        status({ installed: [frame("cell:x:page", "entity-detail")] }),
        boundTo("cell:x:page")
      )
    ).toEqual({ kind: "builtin" });
  });

  it("a bound cell made for another slot is never the bar", () => {
    expect(
      slotOf(
        status({
          installed: [
            frame("cell:x:page", "entity-detail"),
            frame(SPACE_BAR, "command-bar"),
          ],
        }),
        boundTo("cell:x:page")
      )
    ).toEqual({ kind: "builtin" });
  });

  it("loading, then a failed status read opens pod admin's bar", () => {
    expect(slotOf({ isLoading: true, error: null, data: undefined })).toEqual({
      kind: "loading",
    });
    expect(
      slotOf({ isLoading: false, error: new Error("down"), data: undefined })
    ).toEqual({ kind: "builtin" });
  });

  it("its binding is read as the slot's whole-kind look, in the page's space and project", () => {
    expect(
      effectiveRenderersInput(COMMAND_BAR_SUBJECT, {
        workspaceId: "w-1",
        projectId: "p-1",
      })
    ).toEqual({
      profileSlug: "command-bar",
      contentKind: "entity-detail",
      workspaceId: "w-1",
      projectId: "p-1",
    });
  });
});

describe("the page the cell is told", () => {
  it("a space's page, a project's page (or ?scope=) and an /open page", () => {
    const W = "11111111-1111-4111-8111-111111111111";
    expect(commandBarContextOf(`/workspaces/${W}`, null)).toEqual({
      workspaceId: W,
      projectId: null,
      anchor: null,
    });
    expect(
      commandBarContextOf("/display", new URLSearchParams(`scope=project:${W}`))
    ).toEqual({ workspaceId: null, projectId: W, anchor: null });
    expect(commandBarContextOf("/open/entity/e-1", null)).toEqual({
      workspaceId: null,
      projectId: null,
      anchor: { kind: "entity", id: "e-1" },
    });
    expect(commandBarContextOf("/health", null)).toEqual({
      workspaceId: null,
      projectId: null,
      anchor: null,
    });
  });

  it("a member's space or project page (/open/workspace, /open/project) is that scope", () => {
    const W = "11111111-1111-4111-8111-111111111111";
    expect(commandBarContextOf(`/open/project/${W}`, null)).toEqual({
      workspaceId: null,
      projectId: W,
      anchor: { kind: "project", id: W },
    });
    expect(commandBarContextOf(`/open/workspace/${W}`, null)).toEqual({
      workspaceId: W,
      projectId: null,
      anchor: { kind: "workspace", id: W },
    });
    // Not an id: no scope, the anchor alone.
    expect(commandBarContextOf("/open/project/not-an-id!", null)).toEqual({
      workspaceId: null,
      projectId: null,
      anchor: { kind: "project", id: "not-an-id!" },
    });
  });
});

describe("the bar's scope on a project page", () => {
  const P = "33333333-3333-4333-8333-333333333333";
  const S = "22222222-2222-4222-8222-222222222222";
  const T = "44444444-4444-4444-8444-444444444444";
  const onProject = { workspaceId: null, projectId: P, anchor: null };
  const ready = (context: Record<string, unknown>) =>
    ({ state: "ready", context }) as never;

  it("the project in its own space; with no home space, the first it spans", () => {
    expect(
      commandBarScopeOf(onProject, ready({ workspaceId: S, workspaceIds: [T] }))
    ).toEqual({ workspaceId: S, projectId: P, anchor: null });
    expect(
      commandBarScopeOf(
        onProject,
        ready({ workspaceId: null, workspaceIds: [T, S] })
      )
    ).toEqual({ workspaceId: T, projectId: P, anchor: null });
  });

  it("unread or failed: the space stays unknown, never guessed", () => {
    expect(commandBarScopeOf(onProject, { state: "loading" })).toEqual(
      onProject
    );
    expect(
      commandBarScopeOf(onProject, { state: "failed", error: "down" })
    ).toEqual(onProject);
  });

  it("a space page and a pod-wide page are unchanged", () => {
    const onSpace = { workspaceId: S, projectId: null, anchor: null };
    const podHome = { workspaceId: null, projectId: null, anchor: null };
    expect(commandBarScopeOf(onSpace, ready({ workspaceId: T }))).toBe(onSpace);
    expect(commandBarScopeOf(podHome, ready({ workspaceId: T }))).toBe(podHome);
  });
});

describe("the slot held while the next page is read", () => {
  const cell = { kind: "cell" as const, cellKey: BUNDLE_BAR };
  it("a ready cell is kept while the next read is pending", () => {
    expect(heldSlot(cell, { kind: "loading" })).toBe(cell);
  });
  it("only an answer replaces it", () => {
    expect(heldSlot(cell, { kind: "builtin" })).toEqual({ kind: "builtin" });
    expect(heldSlot(cell, { kind: "cell", cellKey: SPACE_BAR })).toEqual({
      kind: "cell",
      cellKey: SPACE_BAR,
    });
  });
  it("nothing answered yet: loading", () => {
    expect(heldSlot(null, { kind: "loading" })).toEqual({ kind: "loading" });
  });
});

describe("which bar one opening shows", () => {
  const at = (
    isOpen: boolean,
    cellReady: boolean,
    cellFailed: boolean,
    current: "cell" | "builtin" | null
  ) => barForOpening({ isOpen, cellReady, cellFailed, current });

  it("the cell when it is ready at ⌘K; pod admin's bar when it is not", () => {
    expect(at(true, true, false, null)).toBe("cell");
    expect(at(true, false, false, null)).toBe("builtin");
    expect(at(true, false, true, null)).toBe("builtin");
    expect(at(false, true, false, "cell")).toBe(null);
  });

  it("kept for the opening: a cell ready meanwhile does not take over; one that fails hands over", () => {
    expect(at(true, true, false, "builtin")).toBe("builtin");
    expect(at(true, false, true, "cell")).toBe("builtin");
  });

  it("words handed to the opening: pod admin's bar, which opens on them, even with the cell ready", () => {
    const handed = (current: "cell" | "builtin" | null) =>
      barForOpening({
        isOpen: true,
        cellReady: true,
        cellFailed: false,
        handed: true,
        current,
      });
    expect(handed(null)).toBe("builtin");
    expect(handed("builtin")).toBe("builtin");
  });
});
