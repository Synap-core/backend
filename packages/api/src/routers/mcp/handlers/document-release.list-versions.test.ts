/**
 * `synap_list_document_versions` reads the ONE list service pod-admin's
 * history panel reads (`services/document-versions/list-versions.ts`): the
 * handler adds no reader of its own, only the door's input and refusals.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  answer: null as unknown,
  refuse: null as unknown,
}));

vi.mock(
  "../../../services/document-versions/list-versions.js",
  async (orig) => ({
    ...(await orig<
      typeof import("../../../services/document-versions/list-versions.js")
    >()),
    listDocumentVersions: async (input: Record<string, unknown>) => {
      h.calls.push(input);
      if (h.refuse) throw h.refuse;
      return h.answer;
    },
  })
);

import { documentReleaseHandlers } from "./document-release.js";

const DOC = "11111111-1111-4111-8111-111111111111";
const run = (args: Record<string, unknown>, scopes = ["mcp.read"]) =>
  documentReleaseHandlers.synap_list_document_versions!({
    toolName: "synap_list_document_versions",
    args,
    userId: "person",
    apiKeyScopes: scopes,
  } as never);
const body = (r: { content: Array<{ text?: string }> }) =>
  JSON.parse(r.content[0]!.text!);

beforeEach(() => {
  h.calls = [];
  h.refuse = null;
  h.answer = {
    versions: [
      { id: "v2", version: 2, kind: "release", authorKind: "ai" },
      { id: "v1", version: 1, kind: "draft", authorKind: "ai" },
    ],
    nextCursor: null,
    currentReleaseId: "v2",
    canRelease: true,
    currentVersion: 2,
  };
});

describe("synap_list_document_versions", () => {
  it("returns the service's versions, read as the key's person", async () => {
    const out = body((await run({ documentId: DOC })) as never);
    expect(out.versions.map((v: { id: string }) => v.id)).toEqual(["v2", "v1"]);
    expect(out.currentReleaseId).toBe("v2");
    expect(h.calls[0]).toMatchObject({
      documentId: DOC,
      userId: "person",
      kind: "all",
      cursor: null,
    });
  });

  it("passes kind, cursor and limit through", async () => {
    const cursor = "22222222-2222-4222-8222-222222222222";
    await run({ documentId: DOC, kind: "release", cursor, limit: 5 });
    expect(h.calls[0]).toMatchObject({ kind: "release", cursor, limit: 5 });
  });

  it("a document the person may not read is an answer, not a throw", async () => {
    h.refuse = new TRPCError({
      code: "NOT_FOUND",
      message: "No such document",
    });
    const out = body((await run({ documentId: DOC })) as never);
    expect(out).toMatchObject({ status: "refused", code: "NOT_FOUND" });
  });

  it("needs the read scope", async () => {
    await expect(run({ documentId: DOC }, [])).rejects.toThrow();
    expect(h.calls).toEqual([]);
  });
});
