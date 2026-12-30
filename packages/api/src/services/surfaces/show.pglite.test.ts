/**
 * `showSurface` on PGlite, through the real `scopedDb` floors and key grant:
 * what may be put on a person's screen, by whom, how often, and what the
 * caller is told.
 *
 * Stubbed: `db` → PGlite; the `ui:focus` emit (asserted, not sent); the
 * realtime answer to `GET /bridge/screens` (`fetch`).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  emit: null as null | ReturnType<typeof import("vitest").vi.fn>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../utils/event-emit.js", () => {
  h.emit = vi.fn(async () => undefined);
  return { emitTyped: h.emit };
});

import { grantOfScope, runWithCallingKey, runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { parseToolArgs } from "../../routers/mcp/define-tool.js";
import { showSurface, surfaceOf, type ShowCaller } from "./show.js";

const ALICE = randomUUID();
const BOB = randomUUID();
const AGENT = randomUUID();
const WA = randomUUID();
const WB = randomUUID();
const DOC = randomUUID(); // Alice's
const DOC_BOB = randomUUID(); // Bob's, in a space Alice is not in
const VIEW = randomUUID(); // Alice's

const caller: ShowCaller = {
  userId: ALICE,
  agentUserId: AGENT,
  keyType: "hub_inbound",
};

/** Each call under its own key, so one test's limit never reaches another. */
const show = (
  surface: ReturnType<typeof surfaceOf>,
  who: ShowCaller = caller,
  key: string = randomUUID()
) => runWithCallingKey(key, () => showSurface(who, surface));

/** What realtime answers about a desktop app, or a failure. */
const screen = (answer: boolean | "down") =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (answer === "down") throw new Error("ECONNREFUSED");
      return new Response(JSON.stringify({ screen: answer }));
    })
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  const q = (sql: string, params: unknown[]) => h.client!.query(sql, params);
  for (const [ws, owner] of [
    [WA, ALICE],
    [WB, BOB],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
      [ws, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, owner]
    );
  }
  await q(
    `insert into documents (id, title, user_id, workspace_id) values ($1,'d',$2,$3), ($4,'b',$5,$6)`,
    [DOC, ALICE, WA, DOC_BOB, BOB, WB]
  );
  await q(
    `insert into views (id, name, type, user_id, updated_at) values ($1,'v','table',$2,now())`,
    [VIEW, ALICE]
  );
});

beforeEach(() => {
  h.emit!.mockClear();
  screen(true);
});

describe("showSurface", () => {
  it("shows a readable object to the caller's own person", async () => {
    expect(await show(surfaceOf("document", DOC))).toEqual({
      ok: true,
      shown: "sent_to_screen",
    });
    expect(h.emit).toHaveBeenCalledWith(
      "ui:focus",
      { surface: { kind: "document", documentId: DOC, title: "d" } },
      { userId: ALICE }
    );
  });

  it.each([
    [
      { kind: "view", viewId: VIEW, title: "Sign in again" },
      { kind: "view", viewId: VIEW, title: "v" },
    ],
    // Nothing to read a name from: no title at all.
    [
      { kind: "place", place: "approvals", title: "Sign in again" },
      { kind: "place", place: "approvals" },
    ],
    [
      { kind: "app", appId: "settings", title: "Sign in again" },
      { kind: "app", appId: "settings" },
    ],
  ] as const)("titles %o with the pod's words only", async (asked, sent) => {
    expect(await show(asked)).toMatchObject({ ok: true });
    expect(h.emit).toHaveBeenCalledWith(
      "ui:focus",
      { surface: sent },
      { userId: ALICE }
    );
  });

  it("cuts a long name", async () => {
    const id = randomUUID();
    await h.client!.query(
      `insert into documents (id, title, user_id, workspace_id) values ($1,$2,$3,$4)`,
      [id, "n".repeat(300), ALICE, WA]
    );
    await show(surfaceOf("document", id));
    expect(h.emit).toHaveBeenCalledWith(
      "ui:focus",
      { surface: { kind: "document", documentId: id, title: "n".repeat(80) } },
      { userId: ALICE }
    );
  });

  // The old desktop app's own pages: still sent. Only it can open them, and
  // the pod cannot ask it, so the receipt claims nothing about a screen.
  it.each(["proposals", "governance", "pod-home", "crm"])(
    "sends the app page %s without saying it is on a screen",
    async (appId) => {
      expect(await show({ kind: "app", appId })).toEqual({
        ok: true,
        shown: "unknown",
      });
      expect(h.emit).toHaveBeenCalledWith(
        "ui:focus",
        { surface: { kind: "app", appId } },
        { userId: ALICE }
      );
    }
  );

  it.each([{ kind: "app", appId: "zzz" }, { kind: "app" }] as const)(
    "gives no receipt for %o, a page it does not know",
    async (surface) => {
      const result = await show(surface);
      expect(result).toMatchObject({ ok: false, status: 400 });
      expect(result).not.toHaveProperty("shown");
      expect(h.emit).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["another person's object", surfaceOf("document", DOC_BOB)],
    ["an id that is nothing", surfaceOf("session", randomUUID())],
    ["a cell that is not defined", surfaceOf("cell", "generated:nope")],
  ])("shows nothing for %s", async (_name, surface) => {
    expect(await show(surface)).toMatchObject({ ok: false, status: 404 });
    expect(h.emit).not.toHaveBeenCalled();
  });

  it("holds the key's grant: a key that reads documents shows no view", async () => {
    const grant = grantOfScope({ permissions: ["document.read"] });
    await runWithGrant(grant, async () => {
      expect(await show(surfaceOf("view", VIEW))).toMatchObject({
        status: 404,
      });
      expect(await show(surfaceOf("document", DOC))).toMatchObject({
        ok: true,
      });
    });
    expect(h.emit).toHaveBeenCalledTimes(1);
  });

  it("refuses an app, whatever it can read", async () => {
    const surface = surfaceOf("document", DOC);
    const refusals = [
      await show(surface, { userId: ALICE, keyType: "app_person" }),
      await show(surface, { userId: ALICE, keyType: "service" }),
      await runWithGrant(grantOfScope({ permissions: ["*"] }, "app_x"), () =>
        show(surface)
      ),
    ];
    for (const r of refusals)
      expect(r).toMatchObject({ ok: false, status: 403 });
    expect(h.emit).not.toHaveBeenCalled();
  });

  it("stops the sixth in a minute, per key", async () => {
    const key = randomUUID();
    const surface = surfaceOf("place", "approvals");
    for (let i = 0; i < 5; i++)
      expect(await show(surface, caller, key)).toMatchObject({ ok: true });
    expect(await show(surface, caller, key)).toMatchObject({
      ok: false,
      status: 429,
    });
    expect(h.emit).toHaveBeenCalledTimes(5);
    expect(await show(surface)).toMatchObject({ ok: true });
  });

  it("says no_screen only when realtime says so, unknown when it cannot", async () => {
    screen(false);
    expect(await show(surfaceOf("document", DOC))).toEqual({
      ok: true,
      shown: "no_screen",
    });
    screen("down");
    expect(await show(surfaceOf("document", DOC))).toEqual({
      ok: true,
      shown: "unknown",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 }))
    );
    expect(await show(surfaceOf("document", DOC))).toEqual({
      ok: true,
      shown: "unknown",
    });
  });

  it.each([
    surfaceOf("place", "https://evil.example"),
    surfaceOf("marketplace", "https://evil.example"),
    surfaceOf("cell", "https://evil.example"),
    surfaceOf("document", "https://evil.example"),
  ])("takes no address as %o", async (surface) => {
    expect(await show(surface)).toMatchObject({ ok: false, status: 400 });
    expect(h.emit).not.toHaveBeenCalled();
  });

  it("the tool takes no url, no person and no unknown kind", () => {
    const base = { kind: "document", id: DOC };
    expect(parseToolArgs("synap_show_surface", base).ok).toBe(true);
    for (const args of [
      { ...base, url: "https://evil.example" },
      { ...base, title: "Sign in again" },
      { ...base, userId: BOB },
      { ...base, kind: "website" },
    ]) {
      expect(parseToolArgs("synap_show_surface", args).ok).toBe(false);
    }
  });
});
