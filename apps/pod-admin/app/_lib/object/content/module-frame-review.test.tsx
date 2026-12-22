/**
 * A cell (module or HTML page) run in REVIEW MODE by pod admin (the cell page's Preview of
 * a kept version, Display › Cells): the leaf's review mode
 * (`@synap-core/types/cell-bridge`, `review-mode.ts`) turned on by this host,
 * with BOTH halves (the host option and the sandbox), and its reads named as
 * the version (`{kind: "cell-version"}`, backend#1676):
 *
 *   - on sample data (the default) a read never reaches the pod's door: the
 *     host's sample answers it;
 *   - once the person chose "Run with my data", a read goes to the door as
 *     the VERSION, carrying the person's opt-in, and never with a lens the
 *     host picked;
 *   - every write is denied before any door is asked;
 *   - the frame runs in the review sandbox (no dialogs) and its policy
 *     grants no host, whatever the cell names.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CELL_FRAME_REVIEW_SANDBOX,
  CELL_FRAME_REVIEW_WRITE_REFUSED,
  buildCellModuleFrameCsp,
  type CellFrameHostModules,
  type CellFrameReview,
} from "@synap-core/types/cell-bridge";

// `HtmlFrame` keeps a page's reads in the console's query cache
// (`kept-page-reads.ts`); the console always provides one.
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  const client = new actual.QueryClient();
  return { ...actual, useQueryClient: () => client };
});

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

import { ModuleFrame, createModuleFrameHost } from "./module-frame";
import { createPageFrameHost } from "./html-frame";
import type { BridgeClient } from "./html-bridge-reads";

const CELL = "33333333-3333-4333-8333-333333333333";
const ENTITY = "11111111-1111-4111-8111-111111111111";
const TYPE = "generated:deal-card";
const SAMPLE_ANSWER = { entity: { id: ENTITY, title: "Northwind Traders" } };

function harness(review: CellFrameReview) {
  const posted: Record<string, unknown>[] = [];
  const frame = {
    postMessage: (message: unknown) =>
      posted.push(message as Record<string, unknown>),
  };
  const calls: Array<[string, unknown]> = [];
  const door = (name: string) => async (input: unknown) => {
    calls.push([name, input]);
    return { status: "updated", id: ENTITY };
  };
  const client = {
    entities: {
      update: { mutate: door("entities.update") },
      get: { query: door("entities.get") },
    },
    surfaces: { frameRead: { query: door("surfaces.frameRead") } },
  } as unknown as BridgeClient;
  const onMessage = createModuleFrameHost({
    frameWindow: () => frame,
    client,
    lens: { workspaceId: "ws-1" },
    identity: { typeKey: TYPE },
    theme: () => "light",
    review,
    readSurface: { kind: "cell-version", cellId: CELL, version: 3 },
  });
  void onMessage({
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [
      {
        postMessage: (m: unknown) => {
          if ((m as { type?: unknown }).type !== "synap:channel:ready")
            frame.postMessage(m);
        },
      },
    ],
  });
  const send = (data: unknown) =>
    onMessage({ source: frame, origin: "null", data });
  return { posted, calls, send };
}

const READ = {
  type: "synap:query",
  id: "r1",
  operation: "entities.get",
  params: { id: ENTITY },
};
const WRITE = {
  type: "synap:mutate",
  id: "w1",
  operation: "update_entity",
  payload: { id: ENTITY, properties: { status: "done" } },
};

describe("a cell version in review: what it reads", () => {
  it("on sample data, a read is answered by the host's sample and the pod is never asked", async () => {
    const sample = vi.fn(async () => SAMPLE_ANSWER);
    const h = harness({ source: "pod", sample });
    await h.send(READ);
    expect(h.calls).toEqual([]);
    expect(sample).toHaveBeenCalledWith("entities.get", { id: ENTITY });
    expect(h.posted.at(-1)).toEqual({
      type: "synap:query:result",
      id: "r1",
      data: SAMPLE_ANSWER,
    });
  });

  it("on the person's data, a read goes to the door as the VERSION, with the opt-in, in no lens of the host's", async () => {
    const sample = vi.fn(async () => SAMPLE_ANSWER);
    const h = harness({ source: "pod", sample, withMyData: true });
    await h.send(READ);
    expect(sample).not.toHaveBeenCalled();
    expect(h.calls).toEqual([
      [
        "surfaces.frameRead",
        {
          surface: { kind: "cell-version", cellId: CELL, version: 3 },
          op: "entities.get",
          params: { id: ENTITY },
          withMyData: true,
          loadId: expect.any(String),
          depth: 1,
        },
      ],
    ]);
  });
});

describe("a cell version in review: what it may do", () => {
  it("every write is denied before any door is asked", async () => {
    const h = harness({ source: "pod", sample: async () => SAMPLE_ANSWER });
    await h.send(WRITE);
    expect(h.calls).toEqual([]);
    expect(h.posted.at(-1)).toMatchObject({
      type: "synap:mutate:result",
      id: "w1",
      status: "denied",
      error: CELL_FRAME_REVIEW_WRITE_REFUSED,
    });
  });

  const MODULES: CellFrameHostModules = {
    react: "export default {}",
    reactDom: "export default {}",
    reactDomClient: "export function createRoot() {}",
    jsxRuntime: "export function jsx() {}",
    tokensCss: ":root { --synap-color: black; }",
  };
  const html = (el: ReactElement) => renderToStaticMarkup(el);
  const iframe = (markup: string) =>
    markup.match(/<iframe\b[^>]*>/i)?.[0] ?? "";
  const attr = (tag: string, name: string) =>
    tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i"))?.[1] ?? null;
  const unescape = (s: string) =>
    s
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&amp;/g, "&");

  it("runs in the review sandbox (no dialogs), and its policy grants no host it names", () => {
    const tag = iframe(
      html(
        <ModuleFrame
          code="export default function Card() { return null; }"
          hostModules={MODULES}
          externalHosts={["https://api.example.com"]}
          identity={{ typeKey: TYPE }}
          workspaceId="ws-1"
          title="Deal card"
          review={{ source: "pod", sample: async () => SAMPLE_ANSWER }}
          readSurface={{ kind: "cell-version", cellId: CELL, version: 3 }}
        />
      )
    );
    expect(attr(tag, "sandbox")).toBe(CELL_FRAME_REVIEW_SANDBOX);
    expect(attr(tag, "sandbox")).toBe("allow-scripts");
    const srcdoc = unescape(attr(tag, "srcdoc") ?? "");
    expect(srcdoc).toContain(buildCellModuleFrameCsp([]));
    expect(srcdoc).not.toContain("api.example.com");
  });

  it("out of review, the same cell keeps the module frame's sandbox and its hosts", () => {
    const tag = iframe(
      html(
        <ModuleFrame
          code="export default function Card() { return null; }"
          hostModules={MODULES}
          externalHosts={["https://api.example.com"]}
          identity={{ typeKey: TYPE }}
          workspaceId="ws-1"
          title="Deal card"
        />
      )
    );
    expect(attr(tag, "sandbox")).toBe("allow-scripts allow-modals");
    expect(unescape(attr(tag, "srcdoc") ?? "")).toContain("api.example.com");
  });
});

describe("an HTML-page cell version in review: what it reads", () => {
  function pageHarness(review: CellFrameReview) {
    const posted: Record<string, unknown>[] = [];
    const frame = {
      postMessage: (message: unknown) =>
        posted.push(message as Record<string, unknown>),
    };
    const calls: Array<[string, unknown]> = [];
    const client = {
      surfaces: {
        frameRead: {
          query: async (input: unknown) => {
            calls.push(["surfaces.frameRead", input]);
            return { id: ENTITY };
          },
        },
      },
    } as unknown as BridgeClient;
    const onMessage = createPageFrameHost({
      frameWindow: () => frame,
      client,
      surface: { kind: "cell-version", cellId: CELL, version: 3 },
      workspaceId: "ws-1",
      review,
    });
    void onMessage({
      source: frame,
      origin: "null",
      data: { type: "synap:hello" },
      ports: [
        {
          postMessage: (m: unknown) => {
            if ((m as { type?: unknown }).type !== "synap:channel:ready")
              frame.postMessage(m);
          },
        },
      ],
    });
    const send = (data: unknown) =>
      onMessage({ source: frame, origin: "null", data });
    return { posted, calls, send };
  }

  it("on sample data, the page's read is the host's sample and the pod is never asked", async () => {
    const sample = vi.fn(async () => SAMPLE_ANSWER);
    const h = pageHarness({ source: "pod", sample });
    await h.send(READ);
    expect(h.calls).toEqual([]);
    expect(sample).toHaveBeenCalledWith("entities.get", { id: ENTITY });
  });

  it("on the person's data, the page reads as the VERSION, with the opt-in", async () => {
    const h = pageHarness({
      source: "pod",
      sample: async () => SAMPLE_ANSWER,
      withMyData: true,
    });
    await h.send(READ);
    expect(h.calls).toEqual([
      [
        "surfaces.frameRead",
        {
          surface: { kind: "cell-version", cellId: CELL, version: 3 },
          op: "entities.get",
          params: { id: ENTITY },
          withMyData: true,
          loadId: expect.any(String),
          depth: 1,
        },
      ],
    ]);
  });
});
