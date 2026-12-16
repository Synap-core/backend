/**
 * Report 3f9b6eec: the `reads` text of `synap_create_document` said `"*" = any`
 * with no word on WHERE it stands, and an agent put it as the op (refused). The
 * refusal code is `parseDeclaredReads`: `"*"` is valid as a param VALUE only.
 * The description now says exactly that, and this test holds it to the code.
 *
 * Negative control: with the old text restored, the description case goes red.
 */
import { describe, it, expect } from "vitest";
import { checkHtmlPage } from "@synap/database";
import { toolDefinition } from "./define-tool.js";

describe("synap_create_document reads", () => {
  const html = "<!doctype html><p>x</p>";

  it("the code: '*' is a param value, never an op", () => {
    expect(
      checkHtmlPage({
        content: html,
        reads: [{ op: "documents.get", params: { documentId: "*" } }],
      }).ok
    ).toBe(true);
    const refused = checkHtmlPage({ content: html, reads: [{ op: "*" }] });
    expect(refused.ok).toBe(false);
  });

  it("the description says so", () => {
    const shape = toolDefinition("synap_create_document")!.input
      .shape as Record<string, { description?: string }>;
    const text = shape.reads!.description!;
    expect(text).toMatch(/never "\*"/);
    expect(text).toMatch(/params.*"\*" means any value/);
  });
});
