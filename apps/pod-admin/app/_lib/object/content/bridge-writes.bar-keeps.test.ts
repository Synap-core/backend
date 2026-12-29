/**
 * What the command bar keeps (frame contract 68): `capture_text` →
 * `capture.submit`, `keep_link` → `library.add`, each stamped with the view
 * and the page's lens, the pod's answer reaching the frame as what it said.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `capture_text` carries the words and the view, in the page's space, and
 *    never a space or trust of the frame's (rules out "the frame names its
 *    lens"); on a pod-wide page it still asks (no space is needed);
 *  - applied → approved; an organised version that waits → proposed with its
 *    proposal (rules out "waiting reads as done"); kept as typed → approved,
 *    carrying `why`, `ai` and `sourceDocumentId` (rules out "kept as typed
 *    reads as proposed or failed"); an answer naming none → denied;
 *  - `keep_link` sends ONE url item, the page's project and the view; a kept
 *    link and an already-kept link are both approved `{ itemId,
 *    deduplicated }`; a refused one (not http(s)) is denied in words (rules
 *    out "a refusal reads as kept");
 *  - an untrusted view's FORBIDDEN refusal is a denial with the pod's
 *    sentence, never proposed, never thrown (nothing is stored: the doors
 *    refuse before storing, `library.view-issuer.test.ts`).
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import {
  KEEP_LINK_NOT_WEB,
  KEEP_LINK_REFUSED,
  UNREAD_WRITE_ANSWER,
  readCaptureTextAnswer,
  readKeepLinkAnswer,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const VIEW = { typeKey: "cell:synap-renderers:command-bar" };
const URL_IN = "https://example.com/a?b=c";

function recording(answer: unknown | (() => never)) {
  const calls: Array<[string, unknown, unknown]> = [];
  const door = (name: string) => async (input: unknown, opts?: unknown) => {
    calls.push([name, input, opts]);
    if (typeof answer === "function") return (answer as () => never)();
    return answer;
  };
  const client = {
    capture: { submit: { mutate: door("capture.submit") } },
    library: { add: { mutate: door("library.add") } },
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

const forbidden = () => {
  throw Object.assign(new Error("This view is not trusted."), {
    data: { code: "FORBIDDEN" },
  });
};

describe("capture_text → capture.submit", () => {
  it("carries the words and the view, in the page's space; nothing else", async () => {
    const { client, calls } = recording({
      result: "structured",
      sessionId: "s1",
      proposalId: "p1",
      applied: false,
    });
    await writeForFrame(client, req("capture_text", { text: "call Sam" }));
    expect(calls).toEqual([
      [
        "capture.submit",
        { text: "call Sam", viewContext: VIEW },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
  });

  it("on a pod-wide page it still asks, with no space header", async () => {
    const { client, calls } = recording({
      result: "structured",
      sessionId: null,
      proposalId: "p1",
      applied: false,
    });
    await writeForFrame(
      client,
      req("capture_text", { text: "x" }, { workspaceId: null })
    );
    expect(calls).toEqual([
      ["capture.submit", { text: "x", viewContext: VIEW }, undefined],
    ]);
  });

  it("an organised version that waits is proposed, with its proposal", () => {
    expect(
      readCaptureTextAnswer({
        result: "structured",
        sessionId: "s1",
        proposalId: "p1",
        applied: false,
      })
    ).toEqual({
      status: "proposed",
      proposalId: "p1",
      data: {
        result: "structured",
        sessionId: "s1",
        proposalId: "p1",
        applied: false,
      },
    });
  });

  it("applied is approved", () => {
    expect(
      readCaptureTextAnswer({
        result: "structured",
        sessionId: "s1",
        proposalId: "p1",
        applied: true,
      })
    ).toEqual({
      status: "approved",
      data: {
        result: "structured",
        sessionId: "s1",
        proposalId: "p1",
        applied: true,
      },
    });
  });

  it("kept as typed is a SUCCESS carrying why, ai and the source: never proposed, never denied", () => {
    const ai = { kind: "out_of_credits" };
    for (const why of [
      "ai_unavailable",
      "question",
      "nothing_found",
      "filing_failed",
    ]) {
      expect(
        readCaptureTextAnswer({
          result: "kept_as_typed",
          why,
          sourceDocumentId: "doc-1",
          sessionId: null,
          ai,
        })
      ).toEqual({
        status: "approved",
        data: {
          result: "kept_as_typed",
          why,
          sourceDocumentId: "doc-1",
          sessionId: null,
          ai,
        },
      });
    }
  });

  it("an answer naming neither, or kept with no source, did not say what was kept", () => {
    for (const bad of [
      null,
      {},
      { result: "weird" },
      { result: "kept_as_typed", why: "ai_unavailable" },
      { result: "kept_as_typed", why: "other", sourceDocumentId: "d" },
    ])
      expect(readCaptureTextAnswer(bad)).toEqual({
        status: "denied",
        error: UNREAD_WRITE_ANSWER,
      });
  });

  it("an untrusted view's refusal is a denial with the pod's sentence", async () => {
    const { client } = recording(forbidden);
    expect(
      await writeForFrame(client, req("capture_text", { text: "x" }))
    ).toEqual({
      status: "denied",
      error: "This view is not trusted.",
      code: "FORBIDDEN",
    });
  });
});

describe("keep_link → library.add", () => {
  it("sends ONE url item with the page's project and the view, in the page's space", async () => {
    const { client, calls } = recording({
      runId: "r",
      staged: [{ itemId: "i1", deduplicated: false }],
      refused: [],
    });
    const result = await writeForFrame(
      client,
      req(
        "keep_link",
        { url: URL_IN },
        { workspaceId: "ws-1", projectId: "pr-1" }
      )
    );
    expect(calls).toEqual([
      [
        "library.add",
        {
          items: [{ kind: "url", url: URL_IN }],
          projectId: "pr-1",
          viewContext: VIEW,
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(result).toEqual({
      status: "approved",
      data: { itemId: "i1", deduplicated: false },
    });
  });

  it("a link already kept is a success, said so", () => {
    expect(
      readKeepLinkAnswer({
        staged: [{ itemId: "i1", deduplicated: true }],
        refused: [],
      })
    ).toEqual({
      status: "approved",
      data: { itemId: "i1", deduplicated: true },
    });
  });

  it("a link that is not http(s) is refused in words, never kept", () => {
    expect(
      readKeepLinkAnswer({
        staged: [],
        refused: [{ index: 0, reason: "invalid_url" }],
      })
    ).toEqual({
      status: "denied",
      error: KEEP_LINK_NOT_WEB,
      code: "BAD_REQUEST",
    });
    expect(
      readKeepLinkAnswer({
        staged: [],
        refused: [{ index: 0, reason: "page_too_large" }],
      })
    ).toEqual({
      status: "denied",
      error: KEEP_LINK_REFUSED,
      code: "BAD_REQUEST",
    });
  });

  it("an answer naming no item and no refusal did not say", () => {
    expect(readKeepLinkAnswer({ staged: [], refused: [] })).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
  });

  it("an untrusted view's refusal is a denial with the pod's sentence", async () => {
    const { client } = recording(forbidden);
    expect(
      await writeForFrame(client, req("keep_link", { url: URL_IN }))
    ).toEqual({
      status: "denied",
      error: "This view is not trusted.",
      code: "FORBIDDEN",
    });
  });
});

describe("a failure that is not a refusal", () => {
  it("is thrown on with no refusal code: the words may be stored, so the bar never offers to send them again", async () => {
    const failed = Object.assign(new Error("Internal error"), {
      data: { code: "INTERNAL_SERVER_ERROR" },
    });
    for (const request of [
      req("capture_text", { text: "x" }),
      req("keep_link", { url: URL_IN }),
    ]) {
      const { client } = recording(() => {
        throw failed;
      });
      await expect(writeForFrame(client, request)).rejects.toBe(failed);
    }
  });
});
