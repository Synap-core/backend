/**
 * `POST /capabilities/execute` passes a verb's refusal CODE on as a field
 * (`reasonCode`) on every error branch, and answers a refusal on permission
 * as a 403, so its sentence, class and code survive the 5xx egress
 * sanitizer. The code no longer rides in the sentence (`refuse()` in
 * `services/pdf/stirling-client.ts`), so a door that drops the field drops
 * the code for good.
 *
 * Drives the real route; only the ONE core (`executeCapability`) and the
 * acting-context resolution are stubbed.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ outcome: null as unknown }));

vi.mock(
  "../../../services/capabilities/execute-capability.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/capabilities/execute-capability.js")
    >()),
    executeCapability: vi.fn(async () => h.outcome),
  })
);

vi.mock("./_shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_shared.js")>();
  return {
    ...actual,
    resolveActingContext: vi.fn(async () => ({
      ok: true,
      workspaceId: null,
      userId: "user-1",
    })),
  };
});

const { registerCapabilitiesExecuteRoutes } =
  await import("./capabilities-execute.js");

function app() {
  const a = new OpenAPIHono();
  a.use("*", async (c, next) => {
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    await next();
  });
  registerCapabilitiesExecuteRoutes(a as never);
  return a;
}

async function run() {
  const res = await app().request("/capabilities/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      verbId: "pdf.from_document",
      parameters: { documentId: "d1" },
    }),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

beforeEach(() => {
  h.outcome = null;
});

describe("POST /capabilities/execute: a refusal's code is a field", () => {
  it("a refusal on permission: 403 with the sentence, the class and the code", async () => {
    h.outcome = {
      kind: "error",
      message:
        "You can read the document but not add to the space it is kept in.",
      errorClass: "permission",
      reasonCode: "PDF_RESULT_NOT_KEPT",
    };
    expect(await run()).toEqual({
      status: 403,
      body: {
        error:
          "You can read the document but not add to the space it is kept in.",
        errorClass: "permission",
        reasonCode: "PDF_RESULT_NOT_KEPT",
      },
    });
  });

  it("someone who asked not to be contacted: 403 with the sentence", async () => {
    h.outcome = {
      kind: "error",
      message: "Paul asked not to be contacted.",
      errorClass: "do_not_contact",
    };
    expect(await run()).toEqual({
      status: 403,
      body: {
        error: "Paul asked not to be contacted.",
        errorClass: "do_not_contact",
      },
    });
  });

  it("a refusal that filed an enable request hands it on", async () => {
    const enableProposal = { status: "proposed", proposalId: "p-1" };
    h.outcome = {
      kind: "error",
      message: "Email is not enabled here.",
      errorClass: "permission",
      enableProposal,
    };
    expect((await run()).body).toMatchObject({ enableProposal });
  });

  it("a reconnect-class refusal (424) carries the code too", async () => {
    h.outcome = {
      kind: "error",
      message: "The file is gone.",
      errorClass: "target_missing",
      reasonCode: "FILE_NOT_FOUND",
    };
    const out = await run();
    expect(out.status).toBe(424);
    expect(out.body).toMatchObject({
      errorClass: "target_missing",
      reasonCode: "FILE_NOT_FOUND",
    });
  });

  it("a repairable-arguments refusal (4xx) carries the code too", async () => {
    h.outcome = {
      kind: "error",
      message: "Bad arguments.",
      errorClass: "validation",
      reasonCode: "NOT_A_PDF",
      repair: { missing: [], wrongType: [], unknown: [] },
    };
    const out = await run();
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ reasonCode: "NOT_A_PDF" });
  });

  it("a server-side failure stays a 500 and still names its code in the handler's answer", async () => {
    h.outcome = {
      kind: "error",
      message: "The PDF engine is off on this pod.",
      errorClass: "provider",
      reasonCode: "PDF_ENGINE_OFF",
    };
    const out = await run();
    expect(out.status).toBe(500);
    expect(out.body).toMatchObject({ reasonCode: "PDF_ENGINE_OFF" });
  });
});
