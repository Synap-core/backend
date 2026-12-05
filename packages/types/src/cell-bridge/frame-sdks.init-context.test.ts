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
import { SYNAP_VIEW_SDK } from "./frame-sdks.js";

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
    ]) {
      expect(context).not.toHaveProperty(key);
    }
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
