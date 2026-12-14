/**
 * The header's renderer switch, pure: the menu lists ONLY the renderers that
 * can draw the object (plus Basic), the person's pick is laid over the one
 * resolution without changing it, and Save goes through exactly ONE door
 * per subject (a record's kind, a view's own binding; none for a document
 * or for Basic).
 */
import { describe, expect, it, vi } from "vitest";
import type {
  RendererResolution,
  RendererSubject,
} from "@synap-core/types/renderer-resolution";
import {
  BASIC_PICK,
  answeringScope,
  candidateCellKeys,
  drawnRenderer,
  rendererSaveDoor,
  rendererSwitchState,
  saveRendererDefault,
  type RendererSaveClient,
} from "./renderer-switch-model";
import type { RenderersStatus } from "./use-object-renderer";

const BOARD = "cell:synap-renderers:board";
const SPRINT = "cell:mine:sprint-board";
const TABLE = "cell:synap-renderers:collection";
const DIRECT_BOARD = "cell:mine:direct-board";
const DOC = "cell:synap-renderers:document";
const CARD = "cell:synap-renderers:entity-card";
const DEAL_PAGE = "cell:mine:deal-page";

const DEFAULTS = {
  views: { kanban: "board" },
  document: "document",
  "entity-card": "entity-card",
};
const STATUS: RenderersStatus = {
  bundle: {
    slug: "synap-renderers",
    version: "1",
    setSha256: "s",
    reactVersion: "19",
  },
  defaults: DEFAULTS,
  // One pack and no choice: it draws, as every pod before packs.
  packs: [
    {
      slug: "synap-renderers",
      version: "1",
      setSha256: "s",
      source: "synap",
      defaults: DEFAULTS,
      cells: [],
    },
  ],
  choices: { default: null, types: {} },
  installed: [
    {
      key: BOARD,
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["kanban"],
    },
    {
      key: SPRINT,
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["kanban"],
    },
    {
      key: TABLE,
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["list", "table"],
    },
    {
      key: DIRECT_BOARD,
      runtime: "direct",
      contentKind: "collection",
      viewTypes: ["kanban"],
    },
    { key: DOC, runtime: "frame", contentKind: "document", viewTypes: [] },
    { key: CARD, runtime: "frame", contentKind: "entity-card", viewTypes: [] },
    {
      key: DEAL_PAGE,
      runtime: "frame",
      contentKind: "entity-detail",
      viewTypes: [],
    },
  ],
};

const kanban: RendererSubject = {
  kind: "view",
  viewId: "v1",
  viewType: "kanban",
};
const deal: RendererSubject = {
  kind: "entity",
  slot: "entity-detail",
  entityId: "e1",
  profileSlug: "deal",
};
const brief: RendererSubject = {
  kind: "document",
  documentId: "d1",
  documentType: "markdown",
};
const page: RendererSubject = {
  kind: "document",
  documentId: "d2",
  documentType: "html",
};

const cell = (key: string): RendererResolution => ({
  kind: "cell",
  ref: { kind: "cell", cellKey: key },
  via: "host-fallback",
  readFailed: false,
});
const none: RendererResolution = { kind: "none", readFailed: false };
const names = new Map([
  [BOARD, "Board"],
  [SPRINT, "Sprint board"],
  [DEAL_PAGE, "Deal page"],
]);

describe("which renderers the menu lists", () => {
  it("a view: only the frame cells that declare its type", () => {
    expect(candidateCellKeys(STATUS, kanban, cell(BOARD))).toEqual([
      BOARD,
      SPRINT,
    ]);
  });
  it("never a cell made for another view type, nor one pod admin cannot run", () => {
    const keys = candidateCellKeys(STATUS, kanban, cell(BOARD));
    expect(keys).not.toContain(TABLE);
    expect(keys).not.toContain(DIRECT_BOARD);
    expect(keys).not.toContain(DOC);
  });
  it("a record's page: only the cells made for that slot", () => {
    expect(candidateCellKeys(STATUS, deal, none)).toEqual([DEAL_PAGE]);
  });
  it("a text document: the document cells; an html page: none", () => {
    expect(candidateCellKeys(STATUS, brief, cell(DOC))).toEqual([DOC]);
    expect(candidateCellKeys(STATUS, page, none)).toEqual([]);
  });
  it("the menu: cells by name, the default named, Basic last", () => {
    const sw = rendererSwitchState({
      status: STATUS,
      subject: kanban,
      resolution: cell(BOARD),
      stored: null,
      names,
    });
    expect(sw?.choices.map((c) => c.name ?? "Basic")).toEqual([
      "Board",
      "Sprint board",
      "Basic",
    ]);
    expect(sw?.choices.find((c) => c.isDefault)?.name).toBe("Board");
    expect(sw?.choices.find((c) => c.isCurrent)?.name).toBe("Board");
    expect(sw?.overridden).toBe(false);
  });
  it("is not drawn when nothing can draw the object here", () => {
    expect(
      rendererSwitchState({
        status: STATUS,
        subject: page,
        resolution: none,
        stored: null,
        names,
      })
    ).toBeNull();
  });
});

describe("a kind's HTML card (founder dogfood, 7 Dec 2026)", () => {
  // Stored `iframe`: the pod lists it `direct`. Pod admin runs it in the
  // page frame, so on a record it is a renderer like any other.
  const HTML_CARD = "generated:company-card";
  const withHtmlCard: RenderersStatus = {
    ...STATUS,
    installed: [
      ...STATUS.installed,
      {
        key: HTML_CARD,
        runtime: "direct",
        contentKind: "entity-card",
        viewTypes: [],
      },
    ],
  };
  const company: RendererSubject = {
    kind: "entity",
    slot: "entity-card",
    entityId: "e2",
    profileSlug: "company",
  };
  const bound: RendererResolution = {
    kind: "cell",
    ref: { kind: "cell", cellKey: HTML_CARD },
    via: "binding",
    readFailed: false,
  };

  it("the kind's binding to it draws the record, never the basic look", () => {
    expect(
      drawnRenderer(
        { state: "resolved", resolution: bound, status: withHtmlCard },
        company,
        null
      )
    ).toEqual({ cellKey: HTML_CARD, applied: null });
  });

  it("is in a record's menu for its slot, and the default there", () => {
    expect(candidateCellKeys(withHtmlCard, company, bound)).toEqual([
      CARD,
      HTML_CARD,
    ]);
    const sw = rendererSwitchState({
      status: withHtmlCard,
      subject: company,
      resolution: bound,
      stored: null,
      names,
    });
    expect(sw?.defaultPick).toEqual({ kind: "cell", cellKey: HTML_CARD });
  });

  it("a view still lists frame cells only (the one resolution binds no other)", () => {
    expect(candidateCellKeys(withHtmlCard, kanban, cell(BOARD))).not.toContain(
      DIRECT_BOARD
    );
  });
});

describe("the person's pick over the one resolution", () => {
  const resolved = (resolution: RendererResolution) => ({
    state: "resolved" as const,
    resolution,
    status: STATUS,
  });
  it("a picked cell draws instead of the default", () => {
    expect(
      drawnRenderer(resolved(cell(BOARD)), kanban, {
        kind: "cell",
        cellKey: SPRINT,
      })
    ).toEqual({ cellKey: SPRINT, applied: { kind: "cell", cellKey: SPRINT } });
  });
  it("Basic draws no cell", () => {
    expect(drawnRenderer(resolved(cell(BOARD)), kanban, BASIC_PICK)).toEqual({
      cellKey: null,
      applied: BASIC_PICK,
    });
  });
  it("no pick: the resolution's cell", () => {
    expect(drawnRenderer(resolved(cell(BOARD)), kanban, null).cellKey).toBe(
      BOARD
    );
  });
  it("a pick of a cell that cannot draw it is no pick", () => {
    expect(
      drawnRenderer(resolved(cell(BOARD)), kanban, {
        kind: "cell",
        cellKey: TABLE,
      })
    ).toEqual({ cellKey: BOARD, applied: null });
  });
  it("the renderers unread: only a Basic pick applies", () => {
    expect(
      drawnRenderer({ state: "loading" }, kanban, {
        kind: "cell",
        cellKey: SPRINT,
      })
    ).toEqual({
      cellKey: null,
      applied: null,
    });
    expect(
      drawnRenderer({ state: "loading" }, kanban, BASIC_PICK).applied
    ).toEqual(BASIC_PICK);
  });
  it("a pick differing from the default is marked, and savable when its look is stored", () => {
    const sw = rendererSwitchState({
      status: STATUS,
      subject: kanban,
      resolution: cell(BOARD),
      stored: { pick: { kind: "cell", cellKey: SPRINT } },
      names,
    });
    expect(sw?.overridden).toBe(true);
    expect(sw?.currentName).toBe("Sprint board");
    expect(sw?.savable).toBe(true);
  });
  it("the default itself picked is no override", () => {
    const sw = rendererSwitchState({
      status: STATUS,
      subject: kanban,
      resolution: cell(BOARD),
      stored: { pick: { kind: "cell", cellKey: BOARD } },
      names,
    });
    expect(sw?.overridden).toBe(false);
  });
  it("Basic and a document pick are not savable", () => {
    const basic = rendererSwitchState({
      status: STATUS,
      subject: kanban,
      resolution: cell(BOARD),
      stored: { pick: BASIC_PICK },
      names,
    });
    expect(basic?.overridden).toBe(true);
    expect(basic?.savable).toBe(false);
    const doc = rendererSwitchState({
      status: STATUS,
      subject: brief,
      resolution: cell(DOC),
      stored: { pick: BASIC_PICK },
      names,
    });
    expect(doc?.savable).toBe(false);
  });
});

function fakeClient(
  answer: { status?: string; proposalId?: string | null } = {
    status: "applied",
  }
) {
  const kind = vi.fn(async () => answer);
  const view = vi.fn(async () => ({ status: "updated" }));
  const client: RendererSaveClient = {
    profiles: { setProfileRendererOverride: { mutate: kind } },
    views: { update: { mutate: view } },
  };
  return { client, kind, view };
}

describe("Save: the one door per subject", () => {
  it("a record: its kind's look, at the scope that answers, nothing else", async () => {
    const { client, kind, view } = fakeClient();
    const door = rendererSaveDoor(
      deal,
      { kind: "cell", cellKey: DEAL_PAGE },
      { sources: { "entity-detail": "workspace" } }
    );
    expect(door).toEqual({
      door: "kind",
      profileSlug: "deal",
      contentKind: "entity-detail",
      cellKey: DEAL_PAGE,
      scope: "workspace",
    });
    const out = await saveRendererDefault(client, door!, {
      workspaceId: "ws-1",
      mySpaceIds: ["ws-1"],
    });
    expect(out).toEqual({ kind: "applied" });
    expect(kind).toHaveBeenCalledTimes(1);
    expect(kind).toHaveBeenCalledWith(
      {
        profileSlug: "deal",
        contentKind: "entity-detail",
        ref: { kind: "cell", cellKey: DEAL_PAGE, props: {} },
        scope: "workspace",
      },
      { context: { workspaceId: "ws-1" } }
    );
    expect(view).not.toHaveBeenCalled();
  });
  it("nobody chose: the pod; a personal choice: yours", () => {
    expect(
      answeringScope(
        { sources: { "entity-detail": "default" } },
        "entity-detail"
      )
    ).toBe("pod");
    expect(
      answeringScope(
        { sources: { "entity-detail": "profile" } },
        "entity-detail"
      )
    ).toBe("pod");
    expect(
      answeringScope({ sources: { "entity-detail": "user" } }, "entity-detail")
    ).toBe("user");
    expect(answeringScope(undefined, "entity-detail")).toBe("pod");
  });
  it("a request filed instead is success, said as such", async () => {
    const { client } = fakeClient({ status: "proposed", proposalId: "p-1" });
    const door = rendererSaveDoor(
      deal,
      { kind: "cell", cellKey: DEAL_PAGE },
      undefined
    )!;
    expect(
      await saveRendererDefault(client, door, {
        workspaceId: "ws-1",
        mySpaceIds: ["ws-1"],
      })
    ).toEqual({ kind: "proposed", proposalId: "p-1" });
  });
  it("a view: its own binding, the whole config sent, nothing else", async () => {
    const { client, kind, view } = fakeClient();
    const door = rendererSaveDoor(
      kanban,
      { kind: "cell", cellKey: SPRINT },
      undefined
    )!;
    expect(door).toEqual({ door: "view", viewId: "v1", cellKey: SPRINT });
    await saveRendererDefault(client, door, {
      workspaceId: "ws-1",
      mySpaceIds: [],
      viewConfig: { groupBy: "stage" },
    });
    expect(view).toHaveBeenCalledTimes(1);
    expect(view).toHaveBeenCalledWith({
      id: "v1",
      config: {
        groupBy: "stage",
        rendererRef: { kind: "cell", cellKey: SPRINT },
      },
    });
    expect(kind).not.toHaveBeenCalled();
  });
  it("no door for Basic nor for a document", () => {
    expect(rendererSaveDoor(kanban, BASIC_PICK, undefined)).toBeNull();
    expect(
      rendererSaveDoor(brief, { kind: "cell", cellKey: DOC }, undefined)
    ).toBeNull();
  });
  it("no space to send a kind's write in: nothing is sent", async () => {
    const { client, kind } = fakeClient();
    const door = rendererSaveDoor(
      deal,
      { kind: "cell", cellKey: DEAL_PAGE },
      undefined
    )!;
    expect(
      await saveRendererDefault(client, door, {
        workspaceId: null,
        mySpaceIds: [],
      })
    ).toEqual({ kind: "noSpace" });
    expect(kind).not.toHaveBeenCalled();
  });
});
