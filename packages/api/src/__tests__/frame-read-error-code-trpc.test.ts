/**
 * The frame read door's refusal keeps its machine reason all the way to a
 * card (review of #2020, S5): the door's error (`frameReadTrpcError`) goes
 * through the REAL `t` errorFormatter and `errorCatchingMiddleware` (fetch
 * adapter, superjson, as the console's client reads it), then through the
 * REAL module-frame host (`createCellFrameHost`), whose answer is read the
 * way a card reads it (`proposalEmbedRead`). Nothing is hand-built between
 * the door and the card but the client's deserialisation.
 *
 * It rules out: the formatter no longer forwarding `cause.reasonCode` as
 * `data.reasonCode` (an undeclared read would then reach the frame as a bare
 * FORBIDDEN and the card would HIDE a broken cell); a NOT_FOUND losing its
 * code (the card would show "failed" for a request that is not the viewer's).
 */
import { describe, it, expect } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson, { type SuperJSONResult } from "superjson";
import {
  FRAME_READ_UNDECLARED,
  createCellFrameHost,
  type CellBridgeTarget,
} from "@synap-core/types/cell-bridge";
import { proposalEmbedRead } from "@synap-core/types/proposals/card";
import { t } from "../init-trpc.js";
import { errorCatchingMiddleware } from "../trpc.js";
import type { Context } from "../context.js";
import { FrameReadError } from "../services/surfaces/frame-read.js";
import { frameReadTrpcError } from "../routers/surface-frame-read.js";

const testRouter = t.router({
  undeclared: t.procedure.use(errorCatchingMiddleware).query(() => {
    throw frameReadTrpcError(
      new FrameReadError(
        403,
        FRAME_READ_UNDECLARED,
        'This surface does not declare the read "proposals.get".'
      )
    );
  }),
  missing: t.procedure.use(errorCatchingMiddleware).query(() => {
    throw frameReadTrpcError(
      new FrameReadError(404, "FRAME_SURFACE_NOT_FOUND", "Not found.")
    );
  }),
});

/** The error as the console's tRPC client hands it: `message` + `data`. */
async function clientError(path: string) {
  const res = await fetchRequestHandler({
    endpoint: "/trpc",
    req: new Request(`http://localhost/trpc/${path}`),
    router: testRouter,
    createContext: () => ({}) as Context,
  });
  const raw = JSON.parse(await res.text()) as { error: SuperJSONResult };
  const shape = superjson.deserialize<{
    message: string;
    data: Record<string, unknown>;
  }>(raw.error);
  return Object.assign(new Error(shape.message), { data: shape.data });
}

/** What the real module-frame host answers a frame whose read threw `err`. */
async function hostAnswer(err: unknown) {
  const posted: Array<Record<string, unknown>> = [];
  const frame: CellBridgeTarget = { postMessage: () => {} };
  const port = {
    postMessage: (m: unknown) => {
      if ((m as { type?: unknown }).type !== "synap:channel:ready")
        posted.push(m as Record<string, unknown>);
    },
  };
  const host = createCellFrameHost({
    frameWindow: () => frame,
    lens: { workspaceId: "w-1" },
    identity: { typeKey: "cell:synap:proposal-card" },
    init: () => ({ workspaceId: "w-1", theme: "dark" }),
    read: async () => {
      throw err;
    },
  });
  await host({
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [port],
  });
  await host({
    source: frame,
    origin: "null",
    data: {
      type: "synap:query",
      id: "q1",
      operation: "proposals.get",
      params: { id: "p1" },
    },
  });
  return posted[0]!;
}

const cardState = (code: unknown) =>
  proposalEmbedRead({
    isLoading: false,
    error: { data: { code: code as string } },
    data: undefined,
  }).state;

describe("a frame read refusal's reason survives the real error formatter", () => {
  it("an undeclared read reaches the frame as FRAME_READ_UNDECLARED, and the card FAILS loudly", async () => {
    const err = await clientError("undeclared");
    expect(err.data.code).toBe("FORBIDDEN");
    expect(err.data.reasonCode).toBe(FRAME_READ_UNDECLARED);
    const answer = await hostAnswer(err);
    expect(answer).toEqual({
      type: "synap:query:result",
      id: "q1",
      error: 'This surface does not declare the read "proposals.get".',
      code: FRAME_READ_UNDECLARED,
    });
    expect(cardState(answer.code)).toBe("failed");
  });

  it("a NOT_FOUND keeps its code: the card hides", async () => {
    const answer = await hostAnswer(await clientError("missing"));
    expect(answer.code).toBe("NOT_FOUND");
    expect(cardState(answer.code)).toBe("hidden");
  });
});
