/**
 * What the command bar makes (frame contract 76): `create_document` →
 * `documents.create`, `create_view` → `views.create`, each stamped with the
 * view and the page's lens, the pod's answer reaching the frame as what it
 * said.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `create_document` carries the title (absent: none, so the door names it)
 *    as a markdown document and the view, in the page's space, and never a
 *    space or trust of the frame's (rules out "the frame names its lens", "a
 *    second 'Untitled' rule here");
 *  - a created document is approved with its id; an answer without one is
 *    denied (rules out "no id reads as made");
 *  - `create_view` of a whiteboard asks for no kind, names it by its type when
 *    no name is given, and carries the page's project, `source: "user"` and
 *    the view; the pod's view and document come back as ids;
 *  - a structured view looks its kind up first and sends the id; no kind
 *    named, or a kind the pod does not know, is denied BEFORE a view is asked
 *    for (rules out "a view of nothing is stored");
 *  - a type a person cannot create (unknown, the branch tree, the pipeline)
 *    is denied before any door is called (rules out "an unknown type is
 *    stored");
 *  - a view the pod holds for review is `proposed`; an untrusted view's
 *    FORBIDDEN refusal is a denial with the pod's sentence, never proposed,
 *    never thrown.
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import {
  CREATE_VIEW_NEEDS_KIND,
  CREATE_VIEW_NO_KIND,
  UNREAD_WRITE_ANSWER,
  readCreateDocumentAnswer,
  readCreateViewAnswer,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const VIEW = { typeKey: "cell:synap-renderers:command-bar" };
const KIND_ID = "11111111-1111-4111-8111-111111111111";

type Doors = {
  "documents.create"?: unknown;
  "views.create"?: unknown;
  "profiles.get"?: unknown;
};

/** Each door answers what `doors` says; a function is called (and may throw). */
function recording(doors: Doors) {
  const calls: Array<[string, unknown, unknown]> = [];
  const door =
    (name: keyof Doors) => async (input: unknown, opts?: unknown) => {
      calls.push([name, input, opts]);
      const answer = doors[name];
      return typeof answer === "function" ? (answer as () => never)() : answer;
    };
  const client = {
    documents: { create: { mutate: door("documents.create") } },
    views: { create: { mutate: door("views.create") } },
    profiles: { get: { query: door("profiles.get") } },
  } as unknown as BridgeClient;
  return { client, calls };
}

const req = (
  op: CellFrameWriteRequest["op"],
  payload: Record<string, unknown>,
  lens: { workspaceId: string | null; projectId?: string | null } = {
    workspaceId: "ws-1",
  }
) =>
  ({
    op,
    payload,
    viewContext: VIEW,
    source: "user",
    lens: { projectId: null, ...lens },
  }) as unknown as CellFrameWriteRequest;

const thrown = (code: string, message: string) => () => {
  throw Object.assign(new Error(message), { data: { code } });
};

const CREATED_VIEW = {
  status: "created",
  view: { id: "view-1" },
  documentId: null,
};

describe("create_document → documents.create", () => {
  it("carries the title as a markdown document and the view, in the page's space", async () => {
    const { client, calls } = recording({
      "documents.create": {
        status: "created",
        document: { id: "doc-1", title: "Plan" },
      },
    });
    const answer = await writeForFrame(
      client,
      req("create_document", { title: "Plan" })
    );
    expect(calls).toEqual([
      [
        "documents.create",
        { title: "Plan", type: "markdown", viewContext: VIEW },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(answer).toEqual({
      status: "approved",
      data: { documentId: "doc-1" },
    });
  });

  it("with no title it sends none: the door names it, and on a pod-wide page there is no space header", async () => {
    const { client, calls } = recording({
      "documents.create": {
        status: "created",
        document: { id: "doc-2", title: "Untitled" },
      },
    });
    await writeForFrame(
      client,
      req("create_document", {}, { workspaceId: null })
    );
    expect(calls).toEqual([
      ["documents.create", { type: "markdown", viewContext: VIEW }, undefined],
    ]);
  });

  it("an answer without a document id did not say one was made", () => {
    for (const bad of [null, {}, { status: "created" }, { document: {} }])
      expect(readCreateDocumentAnswer(bad)).toEqual({
        status: "denied",
        error: UNREAD_WRITE_ANSWER,
      });
  });

  it("an untrusted view's refusal is a denial with the pod's sentence", async () => {
    const { client } = recording({
      "documents.create": thrown("FORBIDDEN", "This view is not trusted."),
    });
    expect(await writeForFrame(client, req("create_document", {}))).toEqual({
      status: "denied",
      error: "This view is not trusted.",
      code: "FORBIDDEN",
    });
  });
});

describe("create_view → views.create", () => {
  it("a whiteboard asks for no kind, is named by its type, and carries the page's project, the person as source and the view", async () => {
    const { client, calls } = recording({
      "views.create": { ...CREATED_VIEW, documentId: "doc-9" },
    });
    const answer = await writeForFrame(
      client,
      req(
        "create_view",
        { type: "whiteboard" },
        { workspaceId: "ws-1", projectId: "proj-1" }
      )
    );
    expect(calls).toEqual([
      [
        "views.create",
        {
          name: "Whiteboard",
          type: "whiteboard",
          projectId: "proj-1",
          source: "user",
          viewContext: VIEW,
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(answer).toEqual({
      status: "approved",
      data: { viewId: "view-1", documentId: "doc-9" },
    });
  });

  it("a name the frame gives is kept, trimmed; a structured view reads its kind first and sends the kind's id", async () => {
    const { client, calls } = recording({
      "profiles.get": { profile: { id: KIND_ID } },
      "views.create": CREATED_VIEW,
    });
    const answer = await writeForFrame(
      client,
      req("create_view", {
        type: "kanban",
        name: "  Deals board ",
        profileSlug: "deal",
      })
    );
    expect(calls).toEqual([
      [
        "profiles.get",
        { identifier: "deal" },
        { context: { workspaceId: "ws-1" } },
      ],
      [
        "views.create",
        {
          name: "Deals board",
          type: "kanban",
          scopeProfileIds: [KIND_ID],
          source: "user",
          viewContext: VIEW,
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(answer).toEqual({ status: "approved", data: { viewId: "view-1" } });
  });

  it("a structured view with no kind named is denied, and nothing is asked of the pod", async () => {
    const { client, calls } = recording({ "views.create": CREATED_VIEW });
    expect(
      await writeForFrame(client, req("create_view", { type: "table" }))
    ).toEqual({
      status: "denied",
      error: CREATE_VIEW_NEEDS_KIND,
      code: "BAD_REQUEST",
    });
    expect(calls).toEqual([]);
  });

  it("a kind the pod does not know is denied, and no view is asked for", async () => {
    const { client, calls } = recording({
      "profiles.get": thrown("NOT_FOUND", "Profile not found: nope"),
      "views.create": CREATED_VIEW,
    });
    expect(
      await writeForFrame(
        client,
        req("create_view", { type: "table", profileSlug: "nope" })
      )
    ).toEqual({
      status: "denied",
      error: CREATE_VIEW_NO_KIND,
      code: "BAD_REQUEST",
    });
    expect(calls.map(([door]) => door)).toEqual(["profiles.get"]);
  });

  it("a type a person cannot create is denied before any door is called", async () => {
    const { client, calls } = recording({
      "views.create": CREATED_VIEW,
      "profiles.get": { profile: { id: KIND_ID } },
    });
    for (const type of ["nonsense", "branch_tree", "pipeline"])
      expect(
        await writeForFrame(
          client,
          req("create_view", { type, profileSlug: "deal" })
        )
      ).toMatchObject({ status: "denied", code: "BAD_REQUEST" });
    expect(calls).toEqual([]);
  });

  it("a name longer than the door takes is denied before any door is called", async () => {
    const { client, calls } = recording({ "views.create": CREATED_VIEW });
    expect(
      await writeForFrame(
        client,
        req("create_view", { type: "whiteboard", name: "x".repeat(101) })
      )
    ).toMatchObject({ status: "denied", code: "BAD_REQUEST" });
    expect(calls).toEqual([]);
  });

  it("a view the pod holds for review is proposed, with its proposal", () => {
    expect(
      readCreateViewAnswer({ status: "proposed", proposalId: "p1" })
    ).toEqual({ status: "proposed", proposalId: "p1" });
    expect(readCreateViewAnswer({ status: "proposed" })).toEqual({
      status: "proposed",
    });
  });

  it("an answer naming no view did not say one was made", () => {
    for (const bad of [
      null,
      {},
      { status: "created" },
      { status: "created", view: {} },
      { status: "weird", view: { id: "v" } },
    ])
      expect(readCreateViewAnswer(bad)).toEqual({
        status: "denied",
        error: UNREAD_WRITE_ANSWER,
      });
  });

  it("an untrusted view's refusal is a denial with the pod's sentence", async () => {
    const { client } = recording({
      "views.create": thrown("FORBIDDEN", "This view is not trusted."),
    });
    expect(
      await writeForFrame(client, req("create_view", { type: "whiteboard" }))
    ).toEqual({
      status: "denied",
      error: "This view is not trusted.",
      code: "FORBIDDEN",
    });
  });
});
