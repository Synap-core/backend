/**
 * The frame SDK's bridge (`SYNAP_VIEW_SDK`, the `window.__synap` every module
 * frame gets before its cell runs) hands `onInit` what the host stamped on
 * `synap:init`, frame contract v3's fields included. It whitelisted only the
 * v2 fields, so in pod admin the document editor never learned its document
 * ("This renderer was opened without anything to show", founder, 3 Dec 2026).
 *
 * Run against a fake window: the SDK reads its globals through `window`.
 */
import { describe, expect, it } from "vitest";
import { SYNAP_VIEW_SDK, SYNAP_WIDGET_SDK } from "./frame-sdks.js";

type Handler = (e: { data: unknown }) => void;

function frameWith(
  context: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const handlers: Handler[] = [];
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: Handler) => {
      if (type === "message") handlers.push(fn);
    },
    removeEventListener: () => undefined,
    parent: { postMessage: () => undefined },
    setTimeout,
    clearTimeout,
  };
  new Function("window", SYNAP_VIEW_SDK)(win);
  const bridge = win.__synap as {
    onInit(fn: (ctx: Record<string, unknown>) => void): void;
  };
  expect(bridge).toBeTruthy();
  for (const h of handlers)
    h({ data: { type: "synap:init", config: {}, context } });
  return new Promise((resolve) => bridge.onInit(resolve));
}

describe("the frame SDK's init context", () => {
  it("carries what the frame is about and the host's language", async () => {
    const context = await frameWith({
      workspaceId: "w1",
      viewId: "v1",
      locale: "fr",
      anchor: { kind: "document", id: "d1" },
      projectId: "p1",
      goalId: null,
      filters: { status: "open" },
      brand: { css: ":root{}" },
    });
    expect(context.workspaceId).toBe("w1");
    expect(context.viewId).toBe("v1");
    expect(context.locale).toBe("fr");
    expect(context.anchor).toEqual({ kind: "document", id: "d1" });
    expect(context.projectId).toBe("p1");
    expect(context.goalId).toBeNull();
    expect(context.filters).toEqual({ status: "open" });
    expect(context.brand).toEqual({ css: ":root{}" });
  });

  it("leaves them absent from an older host that sent none", async () => {
    const context = await frameWith({ workspaceId: "w1" });
    for (const key of [
      "locale",
      "anchor",
      "projectId",
      "goalId",
      "filters",
      "brand",
      "proposed",
      "placement",
      "hostInset",
      "besideKinds",
    ]) {
      expect(context).not.toHaveProperty(key);
    }
  });

  it("carries where a page cell sits and the room the host's controls take (contract 37)", async () => {
    const context = await frameWith({
      workspaceId: "w1",
      placement: "side",
      hostInset: { start: 0, end: 72 },
    });
    expect(context.placement).toBe("side");
    expect(context.hostInset).toEqual({ start: 0, end: 72 });
  });

  it("carries the kinds the host opens beside the page (contract 64)", async () => {
    const context = await frameWith({
      workspaceId: "w1",
      besideKinds: ["entity", "document"],
    });
    expect(context.besideKinds).toEqual(["entity", "document"]);
  });

  it("carries the proposed state a host sends to a cell that declared it (contract v9)", async () => {
    const proposed = {
      op: "update",
      fields: [
        {
          path: "properties.status",
          op: "change",
          before: "todo",
          after: "done",
          drift: "unchanged",
        },
      ],
    };
    const context = await frameWith({ workspaceId: "w1", proposed });
    expect(context.proposed).toEqual(proposed);
  });
});

/**
 * A renderer opened on nothing says so with `needs-subject` (the bundle's
 * `RendererFrame`): the host draws "needs input", not a failure. Its bridge
 * IS this SDK's `window.__synap` (installed before the cell runs), so the
 * reason must survive it; it was dropped, and the founder's pod drew "The
 * renderer stopped" (15 Dec 2026).
 */
describe("the frame SDK's error", () => {
  function sdkWindow() {
    const posted: Array<Record<string, unknown>> = [];
    const win: Record<string, unknown> = {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      parent: {
        postMessage: (m: unknown) => posted.push(m as Record<string, unknown>),
      },
      setTimeout,
      clearTimeout,
    };
    // The order a module frame runs them in (`buildCellModuleFrameSrcdoc`).
    const doc = { documentElement: { setAttribute: () => undefined } };
    new Function(
      "window",
      "document",
      `${SYNAP_WIDGET_SDK}\n;\n${SYNAP_VIEW_SDK}`
    )(win, doc);
    return { win, posted };
  }

  it("carries the reason a renderer gives, through each of its doors", () => {
    const { win, posted } = sdkWindow();
    const bridge = win.__synap as {
      error(message: string, reason?: string): void;
    };
    bridge.error("Nothing to show.", "needs-subject");
    (win.SynapView as { error(m: string, r?: string): void }).error(
      "Nothing to show.",
      "needs-subject"
    );
    (win.synap as { error(m: string, r?: string): void }).error(
      "Nothing to show.",
      "needs-subject"
    );
    const errors = posted.filter((m) => m.type === "synap:error");
    expect(errors).toHaveLength(3);
    for (const m of errors)
      expect(m).toEqual({
        type: "synap:error",
        message: "Nothing to show.",
        reason: "needs-subject",
      });
  });

  it("sends no reason when none is given", () => {
    const { win, posted } = sdkWindow();
    (win.__synap as { error(message: string): void }).error("boom");
    expect(posted.find((m) => m.type === "synap:error")).toEqual({
      type: "synap:error",
      message: "boom",
    });
  });
});
