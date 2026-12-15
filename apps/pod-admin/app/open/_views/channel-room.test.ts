/**
 * Where a conversation's room is drawn from (`roomPlacement`): the local
 * pack of the tab when it draws everything and carries the room, else the
 * pod's bundle.
 */
import { describe, expect, it } from "vitest";
import type { BundleCellPlacement } from "../../_lib/bundle-cell/placement";
import type { LocalPackRead } from "../../_lib/object/content/local-pack/local-pack-model";
import { roomIdentity, roomPlacement } from "./channel-room";
import {
  createModuleFrameHost,
  moduleFrameHostIdentity,
  type ModuleFrameIdentity,
} from "../../_lib/object/content/module-frame";
import {
  moduleFrameAnchor,
  withHostFilters,
  type FrameContextState,
} from "../../_lib/object/content/use-frame-context";
import type { BridgeClient } from "../../_lib/object/content/html-bridge-reads";

const POD: BundleCellPlacement = {
  state: "cell",
  cellKey: "cell:synap-renderers:room",
};

const localRead = (installed: Array<{ key: string; runtime: string }>) =>
  ({
    status: {
      bundle: {
        slug: "synap-renderers",
        version: "0.0.0-local",
        setSha256: "b".repeat(64),
        reactVersion: "19.0.0",
      },
      defaults: {},
      installed,
      requires: null,
      build: { state: "ok" },
      session: null,
    },
  }) as unknown as LocalPackRead;

describe("roomPlacement", () => {
  it("is the pod's when no local pack draws", () => {
    expect(roomPlacement(POD, { read: null, use: null })).toBe(POD);
  });

  it("is the local pack's room when the pack draws everything and carries it", () => {
    const read = localRead([
      { key: "cell:synap-renderers:room", runtime: "frame" },
    ]);
    expect(roomPlacement(POD, { read, use: { mode: "everything" } })).toEqual({
      state: "cell",
      cellKey: "local:synap-renderers:room",
    });
  });

  it("stays the pod's when the pack is chosen for some types only, or has no room", () => {
    const read = localRead([
      { key: "cell:synap-renderers:room", runtime: "frame" },
    ]);
    expect(
      roomPlacement(POD, { read, use: { mode: "types", types: ["board"] } })
    ).toBe(POD);
    expect(
      roomPlacement(POD, { read: localRead([]), use: { mode: "everything" } })
    ).toBe(POD);
  });

  it("the frame reads its channel from its one filter", () => {
    expect(roomIdentity("c1")).toEqual({ filters: { channelId: "c1" } });
  });
});

/**
 * The room names its channel only as a filter: it has no anchor, so the pod
 * reads it no context. Its channel must still reach the frame on
 * `synap:init`, or the room cell opens on nothing ("This renderer was opened
 * without anything to show", founder's pod, 15 Dec 2026). The host's own
 * chain, as `ModuleFrame` runs it: anchor, context, filters, identity, init.
 */
describe("the room's channel reaches its frame", () => {
  // Typed as the frame's identity, as `ModuleFrame` takes it.
  async function initOf(identity: ModuleFrameIdentity) {
    const anchor = moduleFrameAnchor(identity);
    // No anchor: `useFrameContext` reads nothing and answers "none".
    const read: FrameContextState = anchor
      ? { state: "loading" }
      : { state: "none" };
    const context = withHostFilters(read, identity.filters);
    const posted: Array<Record<string, unknown>> = [];
    const frame = {
      postMessage: (m: unknown) => posted.push(m as Record<string, unknown>),
    };
    const onMessage = createModuleFrameHost({
      frameWindow: () => frame,
      client: {} as BridgeClient,
      lens: { workspaceId: "ws-1" },
      identity: {
        typeKey: "cell:synap-renderers:room",
        ...moduleFrameHostIdentity(identity),
      },
      theme: () => "light",
      context: {
        value: context.state === "ready" ? context.context : null,
      },
    });
    await onMessage({
      source: frame,
      origin: "null",
      data: { type: "synap:hello" },
      ports: [{ postMessage: (m: unknown) => frame.postMessage(m) }],
    });
    await onMessage({
      source: frame,
      origin: "null",
      data: { type: "synap:ready" },
    });
    const init = posted.find((m) => m.type === "synap:init") as
      { context: Record<string, unknown> } | undefined;
    return { anchor, init };
  }

  it("rides synap:init as the frame's filter, with no anchor and no context", async () => {
    const { anchor, init } = await initOf(roomIdentity("c1"));
    expect(anchor).toBeNull();
    expect(init?.context.filters).toEqual({ channelId: "c1" });
  });
});
