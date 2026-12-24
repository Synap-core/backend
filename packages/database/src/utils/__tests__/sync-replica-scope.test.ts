/**
 * What a sync peer may write (finding 1da8d312): its objects live under its
 * own namespace whatever key it sends, and a scoped peer writes only into its
 * spaces. The route and materializer tests drive the same functions through
 * their callers; these pin the rules themselves.
 */
import { describe, expect, it, vi } from "vitest";
import {
  peerMayWriteWorkspace,
  planReceivedFile,
  replicaStorageKey,
  screenForPeer,
} from "../sync-replica-scope.js";

const PEER = "11111111-2222-4333-8444-555555555555";
const WS_A = "aaaaaaaa-0000-4000-8000-000000000001";
const WS_B = "bbbbbbbb-0000-4000-8000-000000000002";

describe("replicaStorageKey — a peer's object lives under sync/<peerId>/", () => {
  it("prefixes the peer's own key, whatever it names", () => {
    expect(replicaStorageKey(PEER, "users/u1/documents/d1/v1.md")).toBe(
      `sync/${PEER}/users/u1/documents/d1/v1.md`
    );
    // A key that names another person's object on THIS pod is still confined.
    expect(replicaStorageKey(PEER, "users/victim/avatar.png")).toBe(
      `sync/${PEER}/users/victim/avatar.png`
    );
  });

  it("refuses a key that could climb out or is not a plain path", () => {
    for (const bad of [
      "",
      "/users/u1/a.md",
      "../users/u1/a.md",
      "users/../../etc",
      "users/./a",
      "users//a",
      "users/u1/a b.md",
      "users/u1/a.md?x=1",
      "a".repeat(1025),
    ]) {
      expect({ bad, key: replicaStorageKey(PEER, bad) }).toEqual({
        bad,
        key: null,
      });
    }
  });

  it("refuses a peer id that is not a uuid (it names a directory)", () => {
    expect(() => replicaStorageKey("../x", "a.md")).toThrow(/uuid/);
  });
});

describe("peerMayWriteWorkspace — the peer's spaces, as /pull reads them", () => {
  it("an unscoped peer (null or empty) is a whole-pod peer", () => {
    expect(peerMayWriteWorkspace(null, WS_A)).toBe(true);
    expect(peerMayWriteWorkspace([], null)).toBe(true);
  });

  it("a scoped peer writes only into its spaces, never a personal document", () => {
    expect(peerMayWriteWorkspace([WS_A], WS_A)).toBe(true);
    expect(peerMayWriteWorkspace([WS_A], WS_B)).toBe(false);
    expect(peerMayWriteWorkspace([WS_A], null)).toBe(false);
  });
});

describe("planReceivedFile — decided before anything is stored", () => {
  const scoped = { peerId: PEER, workspaceIds: [WS_A] };

  it("a new document in the peer's space: stored under its namespace", () => {
    expect(
      planReceivedFile({
        peer: scoped,
        remoteKey: "users/u1/f.pdf",
        claimedWorkspaceId: WS_A,
        existing: null,
      })
    ).toEqual({ ok: true, storageKey: `sync/${PEER}/users/u1/f.pdf` });
  });

  it("claiming another space is refused", () => {
    expect(
      planReceivedFile({
        peer: scoped,
        remoteKey: "users/u1/f.pdf",
        claimedWorkspaceId: WS_B,
        existing: null,
      })
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("overwriting a document of another space is refused, even when the body claims the peer's space", () => {
    expect(
      planReceivedFile({
        peer: scoped,
        remoteKey: "users/u1/f.pdf",
        claimedWorkspaceId: WS_A,
        existing: { workspaceId: WS_B },
      })
    ).toMatchObject({ ok: false, status: 403 });
    expect(
      planReceivedFile({
        peer: scoped,
        remoteKey: "users/u1/f.pdf",
        claimedWorkspaceId: WS_A,
        existing: { workspaceId: null },
      })
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("an unstorable key is a 400, before the scope is looked at", () => {
    expect(
      planReceivedFile({
        peer: scoped,
        remoteKey: "../x",
        claimedWorkspaceId: WS_A,
        existing: null,
      })
    ).toMatchObject({ ok: false, status: 400 });
  });
});

describe("screenForPeer — every space an item touches must be granted", () => {
  const touching = (spaces: Array<string | null>) => ({ id: "x", spaces });

  it("a scoped peer: in-scope admitted; another space, a space-less row, or a mix refused with the reason", () => {
    const items = [
      touching([WS_A]),
      touching([WS_B]),
      touching([]),
      touching([WS_A, WS_B]),
    ];
    const { admitted, refused } = screenForPeer(items, [WS_A], (i) => i);
    expect(admitted).toEqual([items[0]]);
    expect(refused.map((r) => r.reason)).toEqual([
      `space ${WS_B} is not granted to this peer`,
      "a row in no space: outside this peer's spaces",
      `space ${WS_B} is not granted to this peer`,
    ]);
  });

  it("a whole-pod peer admits everything, and is never asked for spaces", () => {
    const items = [touching([WS_B]), touching([])];
    const spacesOf = vi.fn((i: (typeof items)[number]) => i);
    expect(screenForPeer(items, null, spacesOf).admitted).toEqual(items);
    expect(spacesOf).not.toHaveBeenCalled();
  });
});
