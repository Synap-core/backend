/**
 * REST and tRPC reach the SAME service; an untrusted view writes nothing; an
 * agent's REST call keeps its own path. Source pins (the doors' runtime paths
 * are covered by `submit-person-capture.pglite.test.ts` and the REST/tRPC
 * suites): a second structuring path or a gate moved below the write fails here.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const rest = read("../../routers/hub-protocol/rest/capture.ts");
const trpc = read("../../routers/capture.ts");

describe("person capture: one service behind both doors", () => {
  it("REST /capture/structure calls submitPersonCapture for a person only", () => {
    const start = rest.indexOf('app.post("/capture/structure"');
    const end = rest.indexOf('app.post("/capture/draft-process"');
    const body = rest.slice(start, end);
    expect(body).toContain("submitPersonCapture(");
    // The agent branch calls the structurer directly, unchanged.
    expect(body).toMatch(
      /if \(structureAgentUserId\) \{\s*result = await caller\.structure\(structureCall\);/
    );
    // …and files nothing itself: the plan is filed inside the service.
    expect(body).not.toContain("submitCaptureGraph(");
  });

  it("capture.submit calls the same service, after the trust gate, and is not behind the AI rate limit", () => {
    const start = trpc.indexOf("\n  submit: podProcedure");
    const end = trpc.indexOf("  // ── end answerFollowUp");
    expect(start).toBeGreaterThan(0);
    const body = trpc.slice(start, end);
    expect(body).not.toContain("aiRateLimitMiddleware");
    expect(body.indexOf("resolveViewTrust(")).toBeGreaterThan(0);
    expect(body.indexOf("resolveViewTrust(")).toBeLessThan(
      body.indexOf("submitPersonCapture(")
    );
    expect(body).toContain('code: "FORBIDDEN"');
    expect(body).not.toContain("submitCaptureGraph(");
  });
});
