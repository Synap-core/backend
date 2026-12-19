/**
 * The host's contract (frame contract 48, `hostContract`) reaches a renderer
 * cell through the REAL path a module frame runs: the shared frame host
 * (`createCellFrameHost`, pod admin's and the renderer harness's) answers the
 * frame's ready with `synap:init`; the frame's srcdoc runs `SYNAP_VIEW_SDK`
 * first, which installs `window.__synap`, the bridge every renderer cell then
 * gets from synap-app's `installFrameBridge()` (it returns the installed one).
 * That bridge WHITELISTS the init context.
 *
 * The defect it pins (dogfood, 18 Dec 2026): the SDK's whitelist had no
 * `hostContract`, so on a host at 48 every live view and cell embed in a
 * document said "Update the pod to show this here." synap-app's own bridge
 * (`createFrameBridge`) was fixed first and its test was green: in a real
 * frame the SDK's bridge is the one a cell gets.
 */
import { describe, expect, it } from "vitest";
import { CELL_BRIDGE_CONTRACT_VERSION } from "./contract-version.js";
import {
  createCellFrameHost,
  type CellFrameHostOptions,
} from "./frame-host.js";
import type { CellBridgeTarget } from "./index.js";
import { SYNAP_VIEW_SDK } from "./frame-sdks.js";

/** The `synap:init` the shared frame host sends a frame that said ready. */
async function hostInit(): Promise<Record<string, unknown>> {
  const posted: Array<Record<string, unknown>> = [];
  const frame: CellBridgeTarget = { postMessage: () => {} };
  const port = {
    postMessage: (message: unknown) => {
      if ((message as { type?: unknown }).type !== "synap:channel:ready")
        posted.push(message as Record<string, unknown>);
    },
  };
  const options: CellFrameHostOptions = {
    frameWindow: () => frame,
    lens: { workspaceId: "w1" },
    identity: { typeKey: "cell:synap-renderers:document" },
    init: () => ({ workspaceId: "w1", anchor: { kind: "document", id: "d1" } }),
  };
  const host = createCellFrameHost(options);
  await host({
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [port],
  } as never);
  await host({
    source: frame,
    origin: "null",
    data: { type: "synap:ready" },
  } as never);
  const init = posted.find((m) => m.type === "synap:init");
  if (!init) throw new Error("the host did not answer ready with synap:init");
  return init;
}

/** The context a renderer cell gets from the SDK's bridge for that message. */
function cellContextOf(init: unknown): Promise<Record<string, unknown>> {
  const listeners: Array<(e: { data: unknown }) => void> = [];
  const win: Record<string, unknown> = {
    parent: { postMessage: () => {} },
    addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
      if (type === "message") listeners.push(fn);
    },
    removeEventListener: () => {},
  };
  new Function("window", "document", SYNAP_VIEW_SDK)(win, {});
  const bridge = win.__synap as {
    onInit: (fn: (ctx: Record<string, unknown>) => void) => void;
  };
  expect(bridge, "the SDK installs window.__synap").toBeTruthy();
  for (const fn of listeners) fn({ data: init });
  return new Promise((resolve) => bridge.onInit(resolve));
}

describe("the host's contract, from the shared frame host through the frame SDK's bridge", () => {
  it("reaches the cell's init context as the number the host stamped", async () => {
    const init = await hostInit();
    expect(
      (init.context as Record<string, unknown>).hostContract,
      "the host stamps it"
    ).toBe(CELL_BRIDGE_CONTRACT_VERSION);
    const context = await cellContextOf(init);
    expect(context.hostContract).toBe(CELL_BRIDGE_CONTRACT_VERSION);
    // Non-vacuity: the whitelist still carries what it carried before.
    expect(context.workspaceId).toBe("w1");
    expect(context.anchor).toEqual({ kind: "document", id: "d1" });
  });

  it("is absent when an older host sends none, and never taken from a string", async () => {
    const none = await cellContextOf({
      type: "synap:init",
      config: {},
      context: { workspaceId: "w1", sdkVersion: "2" },
    });
    expect(none).not.toHaveProperty("hostContract");
    const text = await cellContextOf({
      type: "synap:init",
      config: {},
      context: { workspaceId: "w1", hostContract: "48" },
    });
    expect(text).not.toHaveProperty("hostContract");
  });
});
