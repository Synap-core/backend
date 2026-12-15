/**
 * Where a conversation's room is drawn from (`roomPlacement`): the local
 * pack of the tab when it draws everything and carries the room, else the
 * pod's bundle.
 */
import { describe, expect, it } from "vitest";
import type { BundleCellPlacement } from "../../_lib/bundle-cell/placement";
import type { LocalPackRead } from "../../_lib/object/content/local-pack/local-pack-model";
import { roomIdentity, roomPlacement } from "./channel-room";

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
