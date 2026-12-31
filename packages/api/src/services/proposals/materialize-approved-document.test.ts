/**
 * An approved document is authored by who WROTE it: the agent whose words the
 * proposal holds, never the person who approved it (the v1 version and the
 * `document.create.completed` fact name the author).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  created: [] as Array<Record<string, unknown>>,
  html: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {},
    DocumentRepository: class {},
    eventRepository: {},
    normalizeDocumentType: (t: string) => t,
    createDocumentWithContent: async (
      _db: unknown,
      _repo: unknown,
      input: Record<string, unknown>
    ) => {
      h.created.push(input);
      return { id: input.id };
    },
    createHtmlPage: async (
      _db: unknown,
      _repo: unknown,
      input: Record<string, unknown>
    ) => {
      h.html.push(input);
      return { id: input.id };
    },
  })
);

// The transaction and the owed fact have their own test
// (`routers/documents.doors-owe-facts.pglite.test.ts`); here only who wrote it.
vi.mock("../entity-body/create-document-fact.js", () => ({
  createDocumentOwingFact: (
    db: unknown,
    _fact: unknown,
    create: (tx: unknown, events: unknown) => Promise<unknown>
  ) => create(db, {}),
}));

import { materializeApprovedDocument } from "./materialize-approved-document.js";

const base = {
  documentId: "d1",
  title: "T",
  content: "body",
  userId: "person",
  workspaceId: null,
  sessionId: null,
  sourceProposalId: "p1",
};

beforeEach(() => {
  h.created = [];
  h.html = [];
});

describe("materializeApprovedDocument — provenance", () => {
  it("an agent's page is authored by the agent", async () => {
    await materializeApprovedDocument({
      ...base,
      draftedByAgentUserId: "agent",
    });
    expect(h.created[0]!.provenance).toMatchObject({
      createdByKind: "ai_agent",
      createdByUserId: "person",
      agentUserId: "agent",
      sourceProposalId: "p1",
    });
  });

  it("a person's own bytes stay the person's", async () => {
    await materializeApprovedDocument({
      ...base,
      draftedByAgentUserId: null,
    });
    const provenance = h.created[0]!.provenance as Record<string, unknown>;
    expect(provenance.createdByKind).toBe("human");
    expect(provenance.agentUserId).toBeUndefined();
  });
});
