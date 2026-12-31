/**
 * The agent doors that do NOT file questions refuse an agent's question
 * DEFINITION (`:::synap-ask` + an `ask` props block) instead of storing it
 * raw (`@synap/database` `ask-definition-guard.ts`; the interim contract until
 * decision D2 files a question at approval). Document 73ea9b5d was stored raw
 * through the surface door.
 *
 * Rows, each ruling a wrong outcome out:
 *  - the surface door (`createSurface`: `synap_create_surface`, Hub surfaces,
 *    `synap_create_document` with `attachTo`): an agent's document body with
 *    a definition is refused 400 with the fix, BEFORE the anchor check and the
 *    gate; a person's is let through to the next step (rules out "the door
 *    refuses a person's bytes" and "the refusal sits after the gate");
 *  - the `document.create` capability: an agent's body refused before the
 *    person's write door is reached; a person's goes on (to the membership
 *    check, the next step);
 *  - the approval writer (`materializeApprovedDocument`, behind the
 *    `document/create` executor, a plan's `create_document` step and the
 *    surface approval) through the REAL create door: the drafting agent's
 *    words are refused with the approval text and nothing is uploaded; a
 *    person's are written (rules out "an approval of a proposal filed before
 *    the doors refused lands raw").
 *
 * Cannot see: the entity create, capture and plan-submit doors (no
 * behavioural row here: tripwire `agent-ask-definition-every-write-door`
 * pins that each calls the guard), the patch approval
 * (`apply-document-patch.pglite.test.ts`), the shared writers' own guard
 * (`@synap/database` `ask-definition-guard.test.ts`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  membership: vi.fn(async () => null),
  anchorCheck: vi.fn(async () => ({
    status: 404,
    error: "anchor check reached",
  })),
}));

vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: vi.fn(async (key: string, body: string | Buffer) => ({
      url: key,
      path: key,
      size: Buffer.byteLength(body),
      checksum: "sha256:test",
    })),
  },
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {
    transaction: async (write: (tx: unknown) => Promise<unknown>) => write({}),
  },
  eventRepository: { append: async () => undefined },
  getWorkspaceMembership: h.membership,
}));
// The document's fact has its own test; no outbox here.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  oweEvent: async () => ({ id: "owed-1", at: new Date(0) }),
  dispatchOwed: async () => 0,
}));

vi.mock("../../routers/hub-protocol/rest/link-endpoint-visibility.js", () => ({
  checkLinkEndpointVisible: h.anchorCheck,
}));
// Keep the capability module's sibling load deps quiet (as
// `lens-page-verb.test.ts` does).
vi.mock("../capabilities/place-artboard-deck.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  placeArtboardDeck: vi.fn(),
}));
vi.mock("../mail-feed/triage.js", () => ({ triageEmails: vi.fn() }));

import { storage } from "@synap/storage";
import {
  DocumentRepository,
  unfiledAskDefinitionMessage,
} from "@synap/database";
import { createSurface } from "../surfaces/create.js";
import { BUILTIN_VERBS } from "../capabilities/builtin-verbs.js";
import { materializeApprovedDocument } from "../proposals/materialize-approved-document.js";

const DEFINITION = [
  ":::synap-ask",
  "```json",
  JSON.stringify({
    key: "which-database",
    ask: { mode: "choose", options: [{ label: "A" }, { label: "B" }] },
  }),
  "```",
  "",
  "Which database?",
  ":::",
].join("\n");
const BODY = `Plan.\n\n${DEFINITION}\n`;
const ANCHOR = { kind: "entity", id: "6f1c2b0e-0a52-4c4e-9d33-2d6c0f6d9a11" };

let createSpy: any;
beforeEach(() => {
  vi.clearAllMocks();
  createSpy = vi
    .spyOn(DocumentRepository.prototype, "create")
    .mockImplementation(
      async (data: any) =>
        ({
          id: data.id,
          title: data.title,
          contentRevision: 1,
          metadata: null,
        }) as never
    );
});

function surface(agentUserId: string | null) {
  return createSurface({ userId: "person-1", agentUserId, door: "test" }, {
    anchor: ANCHOR,
    body: "document",
    title: "Plan",
    spec: { content: BODY },
  } as never);
}

describe("the surface door refuses an agent's unfiled question definition", () => {
  it("an agent's body: refused 400 with the fix, before the anchor check", async () => {
    expect(await surface("agent-1")).toEqual({
      status: "refused",
      httpStatus: 400,
      error: expect.stringContaining(unfiledAskDefinitionMessage("write")),
    });
    expect(h.anchorCheck).not.toHaveBeenCalled();
  });

  it("a person's body goes on to the next step", async () => {
    expect(await surface(null)).toMatchObject({
      status: "refused",
      error: "anchor check reached",
    });
    expect(h.anchorCheck).toHaveBeenCalledTimes(1);
  });
});

describe("the document.create capability refuses an agent's unfiled question definition", () => {
  const run = (agentUserId: string | null) =>
    BUILTIN_VERBS["document.create"]!(
      { title: "Plan", content: BODY },
      { userId: "person-1", workspaceId: "w1", agentUserId }
    );

  it("an agent's body: refused before the person's write door", async () => {
    await expect(run("agent-1")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining(unfiledAskDefinitionMessage("write")),
    });
    expect(h.membership).not.toHaveBeenCalled();
  });

  it("a person's body goes on (to the membership check)", async () => {
    await expect(run(null)).rejects.toThrow(
      /No access to the acting workspace/
    );
    expect(h.membership).toHaveBeenCalledTimes(1);
  });
});

describe("the approval writer refuses the drafting agent's unfiled definition", () => {
  const approve = (draftedByAgentUserId: string | null) =>
    materializeApprovedDocument({
      documentId: "11111111-1111-4111-8111-111111111111",
      title: "Plan",
      type: "markdown",
      content: BODY,
      userId: "person-1",
      workspaceId: null,
      sessionId: null,
      sourceProposalId: null,
      draftedByAgentUserId,
    });

  it("an agent's proposal: refused with the approval text, nothing uploaded or inserted", async () => {
    await expect(approve("agent-1")).rejects.toThrow(
      unfiledAskDefinitionMessage("approval")
    );
    expect(storage.upload).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("a person's words are written as they are", async () => {
    await approve(null);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(storage.upload).mock.calls[0]![1])).toContain(
      "```json"
    );
  });
});
