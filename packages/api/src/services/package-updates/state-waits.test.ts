/**
 * A refused state that a waiting template update adds: who is told, what is
 * said, and what is never claimed. The engine and the database are stubbed;
 * what is under test is the matching, the access rule, the sharing and the
 * fall-backs (a failed or slow read keeps the plain refusal).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  rows: [] as unknown[][],
  role: undefined as string | undefined,
  admin: false,
  /** Does the reader write in the space (`spacesWritableBy`)? */
  writes: true,
  /** `waitsForOf`: undefined = an admin may accept; else who alone can. */
  waits: undefined as "owner" | "nobody" | undefined,
  /** The space's template record: its template and the extensions on it. */
  state: { slug: "crm" } as { slug: string; packs?: Array<{ slug: string }> },
  reconcile: vi.fn(),
  /** What the update page lists for the spaces. */
  packages: [] as unknown[],
  /** The page's merged list (what the lookup must NOT read). */
  merged: null as unknown[] | null,
}));

vi.mock("@synap/database", async (importOriginal) => {
  return databaseMock(importOriginal, {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => h.rows.shift() ?? [] }),
        }),
      }),
    },
    eq: () => null,
    workspaces: { settings: "s", packageSlug: "p", id: "i" },
    readTemplateState: () => h.state,
    reconcileWorkspaceFromDefinition: h.reconcile,
  });
});
vi.mock("@synap/database/schema", () => ({
  profiles: { slug: "slug", id: "id" },
}));
vi.mock("../../utils/workspace-role.js", () => ({
  getWorkspaceRole: async () => h.role,
  isPodAdmin: async () => h.admin,
}));
vi.mock("./space-writers.js", () => ({
  spacesWritableBy: async (_users: string[], ids: string[]) =>
    new Set(h.writes ? ids : []),
  waitsForOf: async (ids: string[]) =>
    new Map(h.waits ? ids.map((id) => [id, h.waits]) : []),
}));
vi.mock("./standing.js", () => ({
  listSpacePackages: async () => h.packages,
  // The page's list merges spaces by template: one entry says "an update waits"
  // for every space of the template as soon as ONE of them has it.
  listInstalledPackages: async () => h.merged ?? h.packages,
}));
vi.mock("../template-apply/template-items.js", () => ({
  templateLayersFor: async () => ({ layerOne: {}, layerTwo: {} }),
  readTemplateItems: async () => ({ moves: [] }),
}));
vi.mock("../template-apply/base-defaults.js", () => ({
  BASE_DEFAULTS_SLUG: "synap-defaults",
}));

import {
  stateWaitsHint,
  waitingStatesOf,
  STATE_WAITS_LIMIT_MS,
} from "./state-waits.js";

const report = (added: Array<{ key: string; label: string }>) => ({
  properties: {
    enumsUpdated: [{ profile: "lead", slug: "stage", added }],
  },
});
let n = 0;
const ask = (over: Record<string, unknown> = {}) =>
  stateWaitsHint({
    userId: "u1",
    workspaceId: `ws-${n}`,
    profileId: "p1",
    refused: [{ field: "stage", rejected: ["booked"] }],
    ...over,
  });

beforeEach(() => {
  n += 1;
  h.rows = [];
  h.role = "editor";
  h.admin = false;
  h.writes = true;
  h.waits = undefined;
  h.state = { slug: "crm" };
  h.merged = null;
  h.packages = [
    {
      kind: "workspace",
      slug: "crm",
      hasUpdate: true,
      workspaceIds: [`ws-${n}`, "ws-slow", "ws-slow2"],
    },
  ];
  h.reconcile.mockReset();
  h.reconcile.mockResolvedValue(
    report([{ key: "booked", label: "Meeting booked" }])
  );
});
afterEach(() => vi.useRealTimers());

const profileRow = [[{ slug: "lead" }]];

describe("stateWaitsHint", () => {
  it("a pod admin is told the update adds the state, with the link", async () => {
    h.admin = true;
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    const hint = await ask();
    expect(hint?.sentence).toBe(
      "An update of this space adds this state. Accept it first: /open/update/crm"
    );
    expect(hint?.reviewUrl).toBe("/open/update/crm");
  });

  it("another member is told to ask a pod admin, with no link", async () => {
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    const hint = await ask();
    expect(hint?.sentence).toBe(
      "An update of this space adds this state. Ask a pod admin to accept this space's update."
    );
    expect(hint?.reviewUrl).toBeUndefined();
  });

  it("the owner of a space no admin writes in gets the page the owner accepts on", async () => {
    h.role = "owner";
    h.waits = "owner";
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    const hint = await ask();
    expect(hint?.reviewUrl).toBe(`/open/update/crm?space=ws-${n}`);
    expect(hint?.sentence).toBe(
      `An update of this space adds this state. Accept it first: /open/update/crm?space=ws-${n}`
    );
  });

  it("an admin who is not in that space is told who can, with no link", async () => {
    h.admin = true;
    h.role = undefined;
    h.writes = false;
    h.waits = "owner";
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    const hint = await ask();
    expect(hint?.sentence).toBe(
      "An update of this space adds this state. Ask the owner of this space to accept it."
    );
    expect(hint?.reviewUrl).toBeUndefined();
  });

  it("an admin outside a space another admin writes in is pointed at one who is in it", async () => {
    h.admin = true;
    h.role = undefined;
    h.writes = false;
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    const hint = await ask();
    expect(hint?.sentence).toBe(
      "An update of this space adds this state. Ask a pod admin who is in this space to accept it."
    );
    expect(hint?.reviewUrl).toBeUndefined();
  });

  it("a member of a private space is told its owner accepts, and nobody-case says so", async () => {
    h.waits = "owner";
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect((await ask())?.sentence).toBe(
      "An update of this space adds this state. Ask the owner of this space to accept it."
    );
    n += 1;
    h.packages = [
      {
        kind: "workspace",
        slug: "crm",
        hasUpdate: true,
        workspaceIds: [`ws-${n}`],
      },
    ];
    h.waits = "nobody";
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect((await ask())?.sentence).toBe(
      "An update of this space adds this state. No one can accept it at the moment."
    );
  });

  it("an agent with no seat in the space, and no admin right, learns nothing", async () => {
    h.role = undefined;
    h.admin = false;
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect(await ask({ userId: "agent-1" })).toBeNull();
    expect(h.reconcile).not.toHaveBeenCalled();
  });

  it("two spaces on one template: the one that is up to date or said no keeps the plain refusal, the waiting one gets the hint", async () => {
    const upToDate = `ws-a-${n}`;
    const waiting = `ws-b-${n}`;
    h.admin = true;
    h.packages = [
      {
        kind: "workspace",
        slug: "crm",
        hasUpdate: false,
        workspaceIds: [upToDate],
      },
      {
        kind: "workspace",
        slug: "crm",
        hasUpdate: true,
        workspaceIds: [waiting],
      },
    ];
    h.merged = [
      {
        kind: "workspace",
        slug: "crm",
        hasUpdate: true,
        workspaceIds: [upToDate, waiting],
      },
    ];
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect(await ask({ workspaceId: upToDate })).toBeNull();
    expect(h.reconcile).not.toHaveBeenCalled();
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect((await ask({ workspaceId: waiting }))?.reviewUrl).toBe(
      "/open/update/crm"
    );
  });

  it("the same for an extension: another space's waiting extension update is not this space's", async () => {
    const upToDate = `ws-c-${n}`;
    const waiting = `ws-d-${n}`;
    h.admin = true;
    h.state = { slug: "crm", packs: [{ slug: "crm-pack" }] };
    h.packages = [
      {
        kind: "workspace",
        slug: "crm-pack",
        hasUpdate: false,
        workspaceIds: [upToDate],
      },
      {
        kind: "workspace",
        slug: "crm-pack",
        hasUpdate: true,
        workspaceIds: [waiting],
      },
    ];
    h.merged = [
      {
        kind: "workspace",
        slug: "crm-pack",
        hasUpdate: true,
        workspaceIds: [upToDate, waiting],
      },
    ];
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect(await ask({ workspaceId: upToDate })).toBeNull();
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect((await ask({ workspaceId: waiting }))?.reviewUrl).toBe(
      "/open/update/crm-pack"
    );
  });

  it("a state an EXTENSION's update adds is found, and the link is that extension's", async () => {
    h.admin = true;
    h.state = { slug: "crm", packs: [{ slug: "crm-pack" }] };
    h.packages = [
      {
        kind: "workspace",
        slug: "crm-pack",
        hasUpdate: true,
        workspaceIds: [`ws-${n}`],
      },
    ];
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    const hint = await ask();
    expect(hint?.reviewUrl).toBe("/open/update/crm-pack");
    expect(h.reconcile).toHaveBeenCalledTimes(1);
  });

  it("someone who cannot see the space learns nothing, and nothing is read", async () => {
    h.role = undefined;
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect(await ask()).toBeNull();
    expect(h.reconcile).not.toHaveBeenCalled();
  });

  it("a state the update does not add keeps the plain refusal", async () => {
    h.admin = true;
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect(
      await ask({ refused: [{ field: "stage", rejected: ["other"] }] })
    ).toBeNull();
  });

  it("a failed read is the plain refusal, never 'no update waits' kept as an answer of success", async () => {
    h.admin = true;
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    h.reconcile.mockRejectedValue(new Error("boom"));
    expect(await ask()).toBeNull();
  });

  it("a space the update page does not offer an update for gets the plain refusal, and no dry run", async () => {
    h.admin = true;
    h.packages = [
      {
        kind: "workspace",
        slug: "crm",
        hasUpdate: false,
        workspaceIds: [`ws-${n}`],
      },
    ];
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect(await ask()).toBeNull();
    expect(h.reconcile).not.toHaveBeenCalled();
  });

  it("an update the page lists for ANOTHER space does not count", async () => {
    h.admin = true;
    h.packages = [
      {
        kind: "workspace",
        slug: "crm",
        hasUpdate: true,
        workspaceIds: ["ws-other"],
      },
    ];
    h.rows = [...profileRow, [{ settings: {}, packageSlug: "crm" }]];
    expect(await ask()).toBeNull();
  });

  it("many refusals in a row start ONE read for the space", async () => {
    h.admin = true;
    h.rows = [
      ...profileRow,
      [{ settings: {}, packageSlug: "crm" }],
      ...profileRow,
      ...profileRow,
    ];
    const first = ask();
    const second = ask();
    const third = ask();
    await Promise.all([first, second, third]);
    expect(h.reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("waitingStatesOf limit", () => {
  it("a read past its limit answers null, and the late answer does not make the next refusal wait", async () => {
    vi.useFakeTimers();
    h.rows = [[{ settings: {}, packageSlug: "crm" }]];
    let finish!: (v: unknown) => void;
    h.reconcile.mockReturnValue(new Promise((r) => (finish = r)));
    const slow = waitingStatesOf("ws-slow", "u1");
    await vi.advanceTimersByTimeAsync(STATE_WAITS_LIMIT_MS + 1);
    expect(await slow).toBeNull();
    finish(report([{ key: "booked", label: "Meeting booked" }]));
    await vi.advanceTimersByTimeAsync(1);
    expect(await waitingStatesOf("ws-slow", "u1")).toBeNull();
    expect(h.reconcile).toHaveBeenCalledTimes(1);
  });

  it("after one timeout the space's next lookups answer at once, for a while", async () => {
    vi.useFakeTimers();
    h.rows = [[{ settings: {}, packageSlug: "crm" }]];
    h.reconcile.mockReturnValue(new Promise(() => undefined));
    const first = waitingStatesOf("ws-slow2", "u1");
    await vi.advanceTimersByTimeAsync(STATE_WAITS_LIMIT_MS + 1);
    expect(await first).toBeNull();
    // No timer advance: a second refusal does not wait another limit.
    expect(await waitingStatesOf("ws-slow2", "u1")).toBeNull();
    expect(h.reconcile).toHaveBeenCalledTimes(1);
  });
});
