/**
 * Pod admin's engine pages and a scope's Home through the ONE resolution
 * (wave eb60e1fd lane H): what this host feeds it.
 *
 *   engine  (a playbook, an automation, a run, a capability): a bound cell
 *           draws it; else the installed bundle's `defaults.<kind>` cell;
 *           else nothing, and the page draws its own hand-drawn body
 *   home    a bound cell or view draws it; nothing bound is nothing (no host
 *           fallback, decision 544dfb81), never the space map
 *
 * Both read their bindings from `profiles.getEffectiveRenderers` with their
 * STORED subject kind and the object, in the page slot, even on a pod with
 * no bundle (a bound view needs no cell). A cell is opened on the object it
 * draws (`subjectFrameAnchor`).
 */
import { describe, expect, it, vi } from "vitest";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import {
  bundleFallback,
  effectiveRenderersInput,
  objectRendererState,
  readRenderersStatus,
} from "./use-object-renderer";
import { subjectFrameAnchor } from "./rendered-object";
import { contextRequired } from "./use-frame-context";

const PLAYBOOK = "11111111-1111-4111-8111-111111111111";
const SPACE = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const RUN = "44444444-4444-4444-8444-444444444444";
const HOME_VIEW = "55555555-5555-4555-8555-555555555555";

const BUNDLE_PLAYBOOK = "cell:synap-renderers:playbook";
const BUNDLE_MAP = "cell:synap-renderers:space-map";
const ACME = "cell:acme:playbook-page";

const bundle = {
  slug: "synap-renderers",
  version: "1.0.0",
  setSha256: "abc",
  reactVersion: "19.2.3",
};
const frame = (key: string, contentKind = "entity-detail") => ({
  key,
  runtime: "frame",
  contentKind,
  viewTypes: [],
});

/** A pod whose bundle carries the playbook page cell and the space map. */
const WITH_DEFAULTS = {
  bundle,
  defaults: { playbook: "playbook", views: {} },
  installed: [frame(BUNDLE_PLAYBOOK), frame(BUNDLE_MAP, "widget"), frame(ACME)],
};
/** A pod whose bundle has no engine defaults yet (before lane E lands). */
const NO_DEFAULTS = {
  bundle,
  defaults: { views: {} },
  installed: [frame(BUNDLE_MAP, "widget"), frame(ACME)],
};

const playbook: RendererSubject = {
  kind: "engine",
  objectKind: "playbook",
  slot: "detail",
  objectId: PLAYBOOK,
};
const run: RendererSubject = {
  kind: "engine",
  objectKind: "run",
  slot: "detail",
  objectId: RUN,
};
const spaceHome: RendererSubject = { kind: "home", of: "workspace", id: SPACE };
const projectHome: RendererSubject = {
  kind: "home",
  of: "project",
  id: PROJECT,
};

const ok = (data: unknown) => ({ isLoading: false, error: null, data });
/** A page answer of getEffectiveRenderers: its binding under `entity-detail`. */
const page = (bound: unknown, source: string | null) =>
  ok({
    "entity-detail": bound,
    sources: { "entity-detail": source },
    attached: { "entity-detail": null, "entity-card": null },
  });
/** Nothing bound: the pod answers its hardcoded entity default. */
const unbound = page({ kind: "cell", cellKey: "entity-detail" }, "default");

describe("an engine page: bound cell, else the bundle's default, else its own body", () => {
  it("reads the bundle's engine defaults", () => {
    const status = readRenderersStatus(WITH_DEFAULTS)!;
    expect(status.defaults.playbook).toBe("playbook");
    expect(bundleFallback(status, playbook)).toEqual({
      kind: "cell",
      cellKey: BUNDLE_PLAYBOOK,
      props: {},
    });
  });

  it("a cell bound to the playbook draws it", () => {
    const state = objectRendererState({
      subject: playbook,
      status: ok(WITH_DEFAULTS),
      effective: page({ kind: "cell", cellKey: ACME, props: {} }, "pod"),
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "cell", ref: { cellKey: ACME }, via: "binding" },
    });
  });

  it("nothing bound: the bundle's playbook cell draws it", () => {
    const state = objectRendererState({
      subject: playbook,
      status: ok(WITH_DEFAULTS),
      effective: unbound,
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: {
        kind: "cell",
        ref: { cellKey: BUNDLE_PLAYBOOK },
        via: "host-fallback",
      },
    });
  });

  it("nothing bound and no default in the bundle: nothing, so the page draws its own body", () => {
    const state = objectRendererState({
      subject: playbook,
      status: ok(NO_DEFAULTS),
      effective: unbound,
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "none", readFailed: false },
    });
  });

  it("a failed bindings read still draws the page's own body, marked", () => {
    const state = objectRendererState({
      subject: run,
      status: ok(NO_DEFAULTS),
      effective: { isLoading: false, error: new Error("boom"), data: null },
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "builtin", readFailed: true },
    });
  });

  it("reads its binding by its stored kind and itself, in the page slot", () => {
    expect(effectiveRenderersInput(playbook, { workspaceId: SPACE })).toEqual({
      profileSlug: "playbook",
      contentKind: "entity-detail",
      workspaceId: SPACE,
      subjectId: PLAYBOOK,
    });
    expect(effectiveRenderersInput(run, { workspaceId: null })).toEqual({
      profileSlug: "run",
      contentKind: "entity-detail",
      workspaceId: null,
      subjectId: RUN,
    });
  });

  it("its cell is opened on the object (anchor), a run by the table it lives in", () => {
    expect(subjectFrameAnchor(playbook)).toEqual({
      kind: "playbook",
      id: PLAYBOOK,
    });
    expect(subjectFrameAnchor(run, { kind: "playbook_run", id: RUN })).toEqual({
      kind: "playbook_run",
      id: RUN,
    });
    // A capability: no anchor the pod places.
    expect(
      subjectFrameAnchor({
        kind: "engine",
        objectKind: "capability",
        slot: "detail",
        objectId: RUN,
      })
    ).toBeNull();
    // An engine cell learns what it draws only from its context.
    expect(contextRequired({ kind: "automation_run", id: RUN })).toBe(true);
    expect(contextRequired({ kind: "entity", id: RUN })).toBe(false);
  });
});

describe("a scope's Home: what is bound, never a default", () => {
  it("nothing bound: nothing, even with the space map installed (decision 544dfb81)", () => {
    const status = readRenderersStatus(WITH_DEFAULTS)!;
    expect(bundleFallback(status, spaceHome)).toBeNull();
    const state = objectRendererState({
      subject: spaceHome,
      status: ok(WITH_DEFAULTS),
      effective: unbound,
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "none", readFailed: false },
    });
  });

  it("a cell attached in its detail slot draws it (the one Home store, lane H3)", () => {
    const state = objectRendererState({
      subject: spaceHome,
      status: ok(WITH_DEFAULTS),
      effective: ok({
        "entity-detail": { kind: "cell", cellKey: "entity-detail" },
        sources: { "entity-detail": "default" },
        attached: {
          "entity-detail": {
            surface: { type: "cell_instance", id: "ci-1" },
            body: "cell",
            cellKey: BUNDLE_MAP,
            props: {},
          },
          "entity-card": null,
        },
      }),
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: {
        kind: "cell",
        ref: { cellKey: BUNDLE_MAP },
        via: "attached-surface",
      },
    });
  });

  it("a home binding left in renderer_bindings is no Home, even on a pod with no bundle", () => {
    const noBundle = { bundle: null, defaults: {}, installed: [] };
    const state = objectRendererState({
      subject: projectHome,
      status: ok(noBundle),
      effective: page(
        { kind: "view", viewId: HOME_VIEW, title: "Pipeline" },
        "pod"
      ),
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "none", readFailed: false },
    });
  });

  it("reads its binding as the space's or the project's Home row", () => {
    expect(effectiveRenderersInput(spaceHome, { workspaceId: SPACE })).toEqual({
      profileSlug: "workspace",
      contentKind: "entity-detail",
      workspaceId: SPACE,
      subjectId: SPACE,
    });
    // A goal's is read by target: `track` is an entity kind's slug too.
    expect(
      effectiveRenderersInput(
        { kind: "home", of: "track", id: PROJECT },
        { workspaceId: SPACE }
      )
    ).toEqual({
      target: { kind: "track", id: PROJECT },
      contentKind: "entity-detail",
      workspaceId: null,
    });
    expect(
      effectiveRenderersInput(projectHome, { workspaceId: null })
    ).toMatchObject({ profileSlug: "project", subjectId: PROJECT });
    expect(subjectFrameAnchor(projectHome)).toEqual({
      kind: "project",
      id: PROJECT,
    });
  });
});
