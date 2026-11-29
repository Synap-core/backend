/**
 * "What it can do" on a computer's page (Access in pod admin P0): each key
 * on the computer read through THE holder reading, each with the key
 * editor's door, and an honest answer for every state of the read.
 */
import { describe, expect, it } from "vitest";
import {
  resolveHolderAccess,
  type KeyAccessGrant,
} from "@synap-core/types/grants";
import type { ListedKey } from "../../keys/_lib/key-edit-model";
import { computerAccess } from "./computer-access";
import type { ComputerLike } from "./computer-model";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const SALES = "11111111-1111-4111-8111-111111111111";

const live = (id: string) => ({
  id,
  state: "active" as const,
  expiresAt: null,
});

function mac(over: Partial<ComputerLike> = {}): ComputerLike {
  return {
    id: "pc-1",
    name: "Mac",
    hostname: "mac.local",
    platform: "darwin",
    createdAt: "2026-11-01T00:00:00Z",
    lastSeenAt: null,
    key: live("k-mac"),
    keyTtlDays: null,
    effectiveKeyTtlDays: 90,
    minKeyTtlDays: 1,
    maxKeyTtlDays: 365,
    accessName: null,
    agents: [
      {
        id: "a-1",
        agentType: "claude-code",
        name: "Scout",
        displayName: "Scout",
        lastSeenAt: null,
        key: live("k-scout"),
      },
    ],
    ...over,
  };
}

const grant = (permissions: string[], over: Partial<KeyAccessGrant> = {}) => ({
  permissions,
  expiresAt: null,
  ...over,
});

const listed = (id: string, over: Partial<ListedKey> = {}): ListedKey => ({
  id,
  isActive: true,
  keyType: "user_pat",
  holder: { kind: "computer", name: "Mac" },
  expiresAt: null,
  revokedAt: null,
  access: "granted",
  grants: [grant(["entity.read"])],
  ...over,
});

const reading = (keys: ListedKey[]) => ({
  ready: true,
  error: null,
  find: (id: string) => keys.find((k) => k.id === id),
});

describe("computerAccess", () => {
  it("omits the section for a computer that holds no key", () => {
    expect(
      computerAccess(mac({ key: null, agents: [] }), reading([]), { now: NOW })
    ).toEqual({ kind: "omit" });
  });

  it("is loading until the keys are read, and a failed read is a failure", () => {
    expect(
      computerAccess(
        mac(),
        { ready: false, error: null, find: () => undefined },
        { now: NOW }
      )
    ).toEqual({ kind: "loading" });
    expect(
      computerAccess(
        mac(),
        { ready: false, error: { message: "boom" }, find: () => undefined },
        { now: NOW }
      )
    ).toEqual({ kind: "failed", message: "boom" });
  });

  it("reads each key through the holder reading: its own first, then each agent's", () => {
    const own = listed("k-mac", {
      grants: [grant(["agent.read", "tool.read"], { workspaceIds: [SALES] })],
    });
    const scout = listed("k-scout", {
      holder: { kind: "agent", name: "Scout" },
    });
    const out = computerAccess(mac(), reading([own, scout]), {
      now: NOW,
      workspaceNames: { [SALES]: "Sales" },
    });
    expect(out.kind).toBe("rows");
    if (out.kind !== "rows") return;
    expect(out.rows.map((r) => [r.keyId, r.own, r.holderName, r.door])).toEqual(
      [
        ["k-mac", true, "Mac", "edit"],
        ["k-scout", false, "Scout", "edit"],
      ]
    );
    // The ONE reading, never a second one: the same sentence it writes.
    const expected = resolveHolderAccess({
      kind: "key",
      name: "Mac",
      limits: { source: "grants", access: "granted", grants: own.grants },
      expiresAt: null,
      revokedAt: null,
      workspaceNames: { [SALES]: "Sales" },
      now: NOW,
    });
    expect(out.rows[0].access).toEqual({
      state: expected.state,
      sentence: expected.sentence,
    });
    expect(out.rows[0].access?.sentence).toMatch(/agents/i);
    expect(out.rows[0].access?.sentence).toMatch(/Sales/);
  });

  // Rules out: a key no read holds rendered as "No access" (a failed lookup
  // shown as empty), and a Change door the server would refuse.
  it("a key neither read holds says its access is unknown, with no Change", () => {
    const out = computerAccess(mac(), reading([listed("k-mac")]), {
      now: NOW,
    });
    if (out.kind !== "rows") throw new Error(out.kind);
    expect(out.rows[1]).toMatchObject({
      keyId: "k-scout",
      access: null,
      door: "not-yours",
    });
  });

  it("a key with no live grant can do nothing; an ended key has nothing to change", () => {
    const out = computerAccess(
      mac(),
      reading([
        listed("k-mac", { access: "ungranted", grants: [] }),
        listed("k-scout", { revokedAt: "2026-11-20T00:00:00Z" }),
      ]),
      { now: NOW }
    );
    if (out.kind !== "rows") throw new Error(out.kind);
    expect(out.rows.map((r) => [r.access?.state, r.door])).toEqual([
      ["nothing", "edit"],
      ["ended", "ended"],
    ]);
  });

  it("a full-access key reads as full (its mark is the danger one)", () => {
    const out = computerAccess(
      mac({ agents: [] }),
      reading([listed("k-mac", { grants: [grant(["*"])] })]),
      { now: NOW }
    );
    if (out.kind !== "rows") throw new Error(out.kind);
    expect(out.rows[0].access?.state).toBe("full");
  });

  it("passes the space a key is confined to, so the editor pins it", () => {
    const out = computerAccess(
      mac({ agents: [] }),
      reading([listed("k-mac", { workspaceId: SALES })]),
      { now: NOW }
    );
    if (out.kind !== "rows") throw new Error(out.kind);
    expect(out.rows[0].confinedSpaceId).toBe(SALES);
  });
});
