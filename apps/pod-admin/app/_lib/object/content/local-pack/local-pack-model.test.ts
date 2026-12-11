/**
 * The local pack in pod admin, pure (`local-pack-model.ts`): the settings
 * this browser keeps (loopback addresses only), the live-reload state
 * machine, the overlay over the pod's resolution, and the banner's one state.
 */
import { describe, expect, it } from "vitest";
import type {
  RendererResolution,
  RendererSubject,
} from "@synap-core/types/renderer-resolution";
import {
  bannerState,
  groupContentTypes,
  toggleGroup,
  localPackReducer,
  overlayLocalPack,
  overlayOf,
  roomCellKey,
  readLocalPackSettings,
  readLocalPackTab,
  type LocalPackConnection,
  type LocalPackOverlay,
  type LocalPackRead,
} from "./local-pack-model";
import { roomTargetFor } from "../use-frame-room";
import { contentTypeKey, en } from "./copy";

function read(over: Partial<LocalPackRead> = {}): LocalPackRead {
  return {
    status: {
      bundle: {
        slug: "synap-renderers",
        version: "h-1",
        setSha256: "s",
        reactVersion: "19",
      },
      defaults: {
        document: "document",
        views: { table: "collection", calendar: "collection" },
        "entity-card": "entity-card",
      },
      installed: [
        {
          key: "cell:synap-renderers:collection",
          runtime: "frame",
          contentKind: "collection",
          viewTypes: ["table", "calendar"],
        },
        {
          key: "cell:synap-renderers:document",
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
        {
          key: "cell:synap-renderers:entity-card",
          runtime: "frame",
          contentKind: "entity-card",
          viewTypes: [],
        },
      ],
      requires: null,
      build: {
        state: "ok",
        version: "h-1",
        at: "2026-12-09T00:00:00Z",
        warnings: [],
      },
      session: null,
    },
    manifest: { setSha256: "s", kitExports: [], modules: [] },
    unmet: [],
    builtAt: "2026-12-09T00:00:00Z",
    ...over,
  };
}

describe("settings kept in this browser", () => {
  it("keep a loopback http address and the choice", () => {
    expect(
      readLocalPackSettings({
        url: "http://localhost:4777/",
        use: { mode: "types", types: ["views.table", 3] },
      })
    ).toEqual({
      url: "http://localhost:4777",
      use: { mode: "types", types: ["views.table"] },
    });
    expect(readLocalPackSettings({ url: "127.0.0.1:5000" })).toEqual({
      url: "http://127.0.0.1:5000",
      use: { mode: "everything" },
    });
  });

  it("drop any other origin: nothing is read from it", () => {
    expect(readLocalPackSettings({ url: "https://evil.example" })).toBeNull();
    expect(
      readLocalPackSettings({ url: "http://192.168.1.2:4777" })
    ).toBeNull();
    expect(readLocalPackSettings({ url: "https://localhost:4777" })).toBeNull();
    expect(readLocalPackSettings(null)).toBeNull();
  });

  it("the tab starts read-only unless it said writes on, with a uuid draft id", () => {
    const draftId = "6f1c1f3e-8b1a-4c3e-9d1e-2a3b4c5d6e7f";
    expect(readLocalPackTab({ draftId })).toEqual({ writes: false, draftId });
    expect(readLocalPackTab({ draftId, writes: true })).toEqual({
      writes: true,
      draftId,
    });
    expect(
      readLocalPackTab({ draftId: "not-a-uuid", writes: true })
    ).toBeNull();
  });
});

describe("the live-reload state machine", () => {
  const run = (events: Parameters<typeof localPackReducer>[1][]) =>
    events.reduce<LocalPackConnection>(localPackReducer, { state: "off" });

  it("connects, draws, rebuilds on a save and draws the new build", () => {
    const first = read();
    const second = read({ builtAt: "2026-12-09T00:01:00Z" });
    expect(run([{ type: "connect" }])).toEqual({ state: "connecting" });
    expect(
      run([{ type: "connect" }, { type: "read", read: first, problems: [] }])
    ).toEqual({ state: "drawing", read: first });
    const rebuilding = run([
      { type: "connect" },
      { type: "read", read: first, problems: [] },
      { type: "build-started" },
    ]);
    expect(rebuilding).toEqual({ state: "rebuilding", read: first });
    const after = run([
      { type: "connect" },
      { type: "read", read: first, problems: [] },
      { type: "build-started" },
      { type: "build-ok" },
      { type: "read", read: second, problems: [] },
    ]);
    expect(after).toEqual({ state: "drawing", read: second });
  });

  it("a failed build and a lost server keep the last good drawing", () => {
    const first = read();
    const failed = run([
      { type: "connect" },
      { type: "read", read: first, problems: [] },
      { type: "build-failed", error: "boom" },
    ]);
    expect(failed).toEqual({
      state: "build-failed",
      read: first,
      error: "boom",
    });
    expect(localPackReducer(failed, { type: "unreachable" })).toEqual({
      state: "not-answering",
      read: first,
    });
    expect(run([{ type: "connect" }, { type: "unreachable" }])).toEqual({
      state: "not-answering",
      read: null,
    });
  });

  it("a pack that fails its checks draws nothing; Stop is off from anywhere", () => {
    const refused = run([
      { type: "connect" },
      { type: "read", read: read(), problems: ["forged set"] },
    ]);
    expect(refused).toEqual({ state: "refused", problems: ["forged set"] });
    expect(
      overlayOf(refused, {
        url: "http://localhost:4777",
        use: { mode: "everything" },
      })
    ).toBeNull();
    expect(localPackReducer(refused, { type: "stop" })).toEqual({
      state: "off",
    });
    expect(localPackReducer({ state: "off" }, { type: "build-ok" })).toEqual({
      state: "off",
    });
  });
});

describe("the overlay over the pod's resolution", () => {
  const overlay = (use: LocalPackOverlay["use"]): LocalPackOverlay => {
    const r = read();
    return {
      slug: r.status.bundle.slug,
      defaults: r.status.defaults,
      installed: r.status.installed,
      use,
    };
  };
  const table: RendererSubject = {
    kind: "view",
    viewId: "v1",
    viewType: "table",
  };
  const map: RendererSubject = { kind: "view", viewId: "v2", viewType: "map" };
  const podFallback: RendererResolution = {
    kind: "cell",
    ref: {
      kind: "cell",
      cellKey: "cell:synap-renderers:collection",
      props: { a: 1 },
    },
    via: "host-fallback",
    readFailed: false,
  };
  const apply = (
    resolution: RendererResolution,
    subject: RendererSubject,
    o: LocalPackOverlay | null
  ) =>
    overlayLocalPack({
      resolution,
      subject,
      podBundleSlug: "synap-renderers",
      overlay: o,
    });

  it("everything: the local cell replaces the pod's pack, keeping its props", () => {
    expect(apply(podFallback, table, overlay({ mode: "everything" }))).toEqual({
      resolution: {
        kind: "cell",
        ref: {
          kind: "cell",
          cellKey: "local:synap-renderers:collection",
          props: { a: 1 },
        },
        via: "host-fallback",
        readFailed: false,
      },
      local: true,
    });
  });

  it("chosen types: only those; another type keeps the pod's answer", () => {
    const o = overlay({ mode: "types", types: ["document"] });
    expect(apply(podFallback, table, o)).toEqual({
      resolution: podFallback,
      local: false,
    });
    const doc: RendererSubject = {
      kind: "document",
      documentId: "d",
      documentType: "markdown",
    };
    expect(
      apply({ kind: "none", readFailed: false }, doc, o).resolution
    ).toMatchObject({
      kind: "cell",
      ref: { cellKey: "local:synap-renderers:document" },
    });
  });

  it("a type the local pack does not declare keeps the pod's answer", () => {
    const none: RendererResolution = { kind: "none", readFailed: false };
    expect(apply(none, map, overlay({ mode: "everything" }))).toEqual({
      resolution: none,
      local: false,
    });
    expect(
      apply(none, map, overlay({ mode: "types", types: ["views.map"] }))
    ).toEqual({ resolution: none, local: false });
  });

  it("draws what the pod could not (a view type no installed cell declares)", () => {
    const calendar: RendererSubject = {
      kind: "view",
      viewId: "v3",
      viewType: "calendar",
    };
    expect(
      apply(
        { kind: "none", readFailed: true },
        calendar,
        overlay({ mode: "everything" })
      )
    ).toEqual({
      resolution: {
        kind: "cell",
        ref: {
          kind: "cell",
          cellKey: "local:synap-renderers:collection",
          props: {},
        },
        via: "host-fallback",
        readFailed: true,
      },
      local: true,
    });
  });

  it("the object's own look stands: an attached surface, a cell that is no pack's", () => {
    const own: RendererResolution = {
      kind: "cell",
      ref: { kind: "cell", cellKey: "generated:company-card" },
      via: "binding",
      readFailed: false,
    };
    const card: RendererSubject = {
      kind: "entity",
      slot: "entity-card",
      entityId: "e",
      profileSlug: "company",
    };
    expect(apply(own, card, overlay({ mode: "everything" }))).toEqual({
      resolution: own,
      local: false,
    });
    const surface: RendererResolution = {
      kind: "surface",
      surface: { type: "view", id: "x" },
      body: "view",
      via: "attached-surface",
      readFailed: false,
    };
    expect(apply(surface, table, overlay({ mode: "everything" }))).toEqual({
      resolution: surface,
      local: false,
    });
  });

  it("a document the pack's editor does not edit keeps its own reader", () => {
    const html: RendererSubject = {
      kind: "document",
      documentId: "d",
      documentType: "html",
    };
    const none: RendererResolution = { kind: "none", readFailed: false };
    expect(apply(none, html, overlay({ mode: "everything" }))).toEqual({
      resolution: none,
      local: false,
    });
  });

  it("no overlay (no pack, or nothing drawing): the pod's answer, untouched", () => {
    expect(apply(podFallback, table, null)).toEqual({
      resolution: podFallback,
      local: false,
    });
  });
});

describe("the banner's one state", () => {
  const settings = {
    url: "http://localhost:4777",
    use: { mode: "everything" as const },
  };
  const tab = {
    writes: false,
    draftId: "6f1c1f3e-8b1a-4c3e-9d1e-2a3b4c5d6e7f",
  };

  it("nothing shows with no pack", () => {
    expect(bannerState({ state: "off" }, null, null)).toBeNull();
  });

  it("drawing documents with writes off says read-only; with writes on, drawing", () => {
    expect(bannerState({ state: "drawing", read: read() }, tab, settings)).toBe(
      "writes-off"
    );
    expect(
      bannerState(
        { state: "drawing", read: read() },
        { ...tab, writes: true },
        settings
      )
    ).toBe("drawing");
    // Documents not chosen: writes do not matter.
    expect(
      bannerState({ state: "drawing", read: read() }, tab, {
        ...settings,
        use: { mode: "types", types: ["views.table"] },
      })
    ).toBe("drawing");
  });

  it("what the pod lacks comes first", () => {
    expect(
      bannerState(
        { state: "drawing", read: read({ unmet: ["It calls x.y"] }) },
        tab,
        settings
      )
    ).toBe("needs-ops");
  });
});

describe("a local cell's room is asked under its own name", () => {
  it("never the installed cell of the same name (founder, 10 Dec 2026)", () => {
    const local = "local:synap-renderers:document";
    expect(roomCellKey(local)).toBe(local);
    const target = roomTargetFor(
      { writes: [{ op: "document.room" }], defaultConfig: { editorSchema: 3 } },
      roomCellKey(local),
      "doc-1"
    );
    expect(target).toEqual({
      documentId: "doc-1",
      forCell: local,
      editorSchema: 3,
    });
    expect(target?.forCell).not.toBe("cell:synap-renderers:document");
    // The pod's own cells keep their key.
    expect(roomCellKey("cell:synap-renderers:document")).toBe(
      "cell:synap-renderers:document"
    );
  });
});

describe("the types are chosen in the groups of Who draws what", () => {
  const types = [
    "document",
    "entity-card",
    "entity-detail",
    "playbook",
    "run",
    "views.calendar",
    "views.table",
    "command-bar",
  ];

  it("groups them Documents, Views, Records, Engine pages, leaving out an empty group", () => {
    expect(groupContentTypes(types)).toEqual([
      { group: "documents", types: ["document"] },
      { group: "views", types: ["views.calendar", "views.table"] },
      { group: "records", types: ["entity-card", "entity-detail"] },
      { group: "engine", types: ["playbook", "run"] },
      { group: "console", types: ["command-bar"] },
    ]);
    expect(groupContentTypes(["views.table"])).toEqual([
      { group: "views", types: ["views.table"] },
    ]);
  });

  it("a group's toggle adds or removes that group only, in pack order", () => {
    const views = ["views.calendar", "views.table"];
    expect(toggleGroup(["document"], views, true, types)).toEqual([
      "document",
      "views.calendar",
      "views.table",
    ]);
    expect(
      toggleGroup(["views.table", "document", "run"], views, false, types)
    ).toEqual(["document", "run"]);
  });
});

// Catches: a raw machine token ("table views", "views.table") as the label a
// person reads on the Local pack and Packs cards.
describe("content type words: a view type is named through the vocabulary", () => {
  const say = (type: string) => {
    const k = contentTypeKey(type);
    return k.key === "localPack.type.view"
      ? en[k.key].replace("{name}", k.name)
      : en[k.key];
  };
  it("names view types as words", () => {
    expect(say("views.table")).toBe("Table views");
    expect(say("views.kanban")).toBe("Kanban views");
    expect(say("views.list")).toBe("List views");
    expect(say("command-bar")).toBe("Command bar");
  });
  it("a type it does not know is humanized, never shown raw", () => {
    expect(say("some_new-type")).not.toContain("_");
    expect(say("some_new-type")).toBe("Some new type views");
  });
});
