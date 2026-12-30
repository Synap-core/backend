import { describe, expect, it } from "vitest";
import { readProposal } from "./index.js";
import {
  KNOWLEDGE_KEY_EXCERPT_CHARS,
  knowledgeKeyRequestView,
} from "./knowledge-key.js";

const filed = (proposalType: string, data: Record<string, unknown>) => ({
  targetType: "knowledgeKey",
  proposalType,
  request: { data },
});

describe("a knowledge key ask reads as its key, its space and its words", () => {
  it("an update: the value it replaces and the new one, in its space", () => {
    const reading = readProposal(
      filed("update", {
        key: "deploy:backend",
        workspaceId: "ws-1",
        spaceName: "Builder",
        value: "Run the release script, then the smoke test.",
        before: "Run the release script.",
      })
    );
    expect(reading.key).toBe("knowledgeKey/update");
    expect(reading.body).toEqual({
      kind: "knowledgeKey",
      knowledgeKey: {
        act: "update",
        key: "deploy:backend",
        podWide: false,
        spaceName: "Builder",
        value: {
          text: "Run the release script, then the smoke test.",
          cut: false,
        },
        before: { text: "Run the release script.", cut: false },
      },
    });
  });

  it("a create is pod-wide when no space is stored, and has no before", () => {
    const view = knowledgeKeyRequestView(
      { data: { key: "ops:rotate", value: "Rotate monthly." } },
      "create"
    );
    expect(view).toMatchObject({
      act: "create",
      podWide: true,
      spaceName: null,
      value: { text: "Rotate monthly." },
      before: null,
    });
  });

  it("an archive reads the value it retires, and nothing new", () => {
    const view = knowledgeKeyRequestView(
      { key: "ops:old", before: "Old steps." },
      "knowledgeKey.archive"
    );
    expect(view).toMatchObject({
      act: "archive",
      value: null,
      before: { text: "Old steps.", cut: false },
    });
  });

  it("a long value is cut for the card, and says so", () => {
    const long = "x".repeat(KNOWLEDGE_KEY_EXCERPT_CHARS + 50);
    const view = knowledgeKeyRequestView({ key: "k:v", value: long }, "create");
    expect(view?.value?.cut).toBe(true);
    expect(view?.value?.text.length).toBeLessThanOrEqual(
      KNOWLEDGE_KEY_EXCERPT_CHARS + 1
    );
  });

  it("no key, or an unknown act, reads generic", () => {
    expect(knowledgeKeyRequestView({ value: "x" }, "create")).toBeNull();
    expect(knowledgeKeyRequestView({ key: "k:v" }, "delete")).toBeNull();
    expect(readProposal(filed("update", { value: "x" })).body).toEqual({
      kind: "generic",
    });
  });
});
