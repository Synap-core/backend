/**
 * "Outils proposés à l'équipe" on a real Postgres (PGlite): the setting's
 * default (never set = every tool offered), the locked write that keeps its
 * neighbours and records who changed it, and the one rule a connect door
 * asks (`teamToolRefusal`): a member may start a connection only to an
 * offered tool, an owner or admin never is refused, an account already made
 * stays listed.
 *
 * The pod-admin gate is pinned in its own tests; here one admin passes it.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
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

const ADMIN = randomUUID();
const MEMBER = randomUUID();

vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => userId === ADMIN),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  TOOL_NOT_OFFERED,
  cleanOffered,
  isOffered,
  readTeamTools,
  teamToolRefusal,
  updateTeamTools,
  visibleProviders,
} from "./team-tools.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ADMIN, MEMBER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  }
});

beforeEach(async () => {
  await q(`delete from pod_settings`);
  await q(`delete from events`);
});

describe("the setting", () => {
  it("is not set on a pod that never chose: every tool is offered", async () => {
    const state = await readTeamTools();
    expect(state).toEqual({
      restricted: false,
      offered: [],
      changedBy: null,
      changedAt: null,
    });
    expect(isOffered(state, "google-mail")).toBe(true);
    expect(await teamToolRefusal(MEMBER, "google-mail")).toBeNull();
    expect(await teamToolRefusal(MEMBER, "*")).toBeNull();
  });

  it("stores a clean sorted list, who set it and when, and records the change", async () => {
    const state = await updateTeamTools(ADMIN, [
      " slack ",
      "google-mail",
      "google-mail",
      "",
      "*",
    ]);
    expect(state.restricted).toBe(true);
    expect(state.offered).toEqual(["google-mail", "slack"]);
    expect(state.changedBy).toBe(ADMIN);
    expect(await readTeamTools()).toEqual(state);

    const { rows } = await q<{
      type: string;
      user_id: string;
      data: { offered: string[] | null; before: string[] | null };
    }>(`select type, user_id, data from events`);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("connector.offer_update.completed");
    expect(rows[0]!.user_id).toBe(ADMIN);
    expect(rows[0]!.data).toEqual({
      offered: ["google-mail", "slack"],
      before: null,
    });
  });

  it("replaces only its own key: a neighbouring setting is kept", async () => {
    await q(
      `insert into pod_settings (settings) values ('{"transcription":{"order":["a"],"allowCloud":false}}'::jsonb)`
    );
    await updateTeamTools(ADMIN, ["slack"]);
    await updateTeamTools(ADMIN, ["slack", "notion"]);
    const { rows } = await q<{ settings: Record<string, unknown> }>(
      `select settings from pod_settings`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.settings.transcription).toEqual({
      order: ["a"],
      allowCloud: false,
    });
    expect(
      (rows[0]!.settings.teamTools as { offered: string[] }).offered
    ).toEqual(["notion", "slack"]);
    const ev = await q<{ data: { before: string[] | null } }>(
      `select data from events order by timestamp desc limit 1`
    );
    expect(ev.rows[0]!.data.before).toEqual(["slack"]);
  });

  it("null offers every tool again and keeps the neighbours", async () => {
    await q(
      `insert into pod_settings (settings) values ('{"transcription":{"order":[],"allowCloud":true}}'::jsonb)`
    );
    await updateTeamTools(ADMIN, ["slack"]);
    const state = await updateTeamTools(ADMIN, null);
    expect(state.restricted).toBe(false);
    expect(await teamToolRefusal(MEMBER, "notion")).toBeNull();
    const { rows } = await q<{ settings: Record<string, unknown> }>(
      `select settings from pod_settings`
    );
    expect(rows[0]!.settings.teamTools).toBeUndefined();
    expect(rows[0]!.settings.transcription).toBeDefined();
  });

  it("an empty list is a choice: nothing is offered", async () => {
    const state = await updateTeamTools(ADMIN, []);
    expect(state.restricted).toBe(true);
    expect(state.offered).toEqual([]);
    expect(await teamToolRefusal(MEMBER, "slack")).not.toBeNull();
  });

  it("drops over-long and blank keys", () => {
    expect(cleanOffered(["a", "x".repeat(201), "  "])).toEqual(["a"]);
  });
});

describe("the refusal", () => {
  beforeEach(async () => {
    await updateTeamTools(ADMIN, ["google-mail"]);
  });

  it("lets a member start an offered tool", async () => {
    expect(await teamToolRefusal(MEMBER, "google-mail")).toBeNull();
  });

  it("refuses a member a tool that is not offered, plainly, with its own code", async () => {
    const refusal = await teamToolRefusal(MEMBER, "slack");
    expect(refusal?.code).toBe(TOOL_NOT_OFFERED);
    expect(refusal?.error).toBe(
      "Your team has not offered slack yet. Ask a pod admin to switch it on in Sources."
    );
  });

  it("refuses a member the broker's own picker (`*`) and a missing name", async () => {
    expect((await teamToolRefusal(MEMBER, "*"))?.code).toBe(TOOL_NOT_OFFERED);
    expect((await teamToolRefusal(MEMBER, undefined))?.code).toBe(
      TOOL_NOT_OFFERED
    );
  });

  it("never blocks an owner or admin", async () => {
    expect(await teamToolRefusal(ADMIN, "slack")).toBeNull();
    expect(await teamToolRefusal(ADMIN, "*")).toBeNull();
  });
});

describe("what a person sees", () => {
  const providers = [
    { id: "google-mail", connected: false },
    { id: "slack", connected: false },
    { id: "notion", connected: true },
  ];

  it("a member sees the offered tools and the accounts already connected", async () => {
    const state = await updateTeamTools(ADMIN, ["google-mail"]);
    expect(visibleProviders(providers, state, false).map((p) => p.id)).toEqual([
      "google-mail",
      "notion",
    ]);
  });

  it("an admin sees every tool, and a pod that never chose shows all", async () => {
    const state = await updateTeamTools(ADMIN, ["google-mail"]);
    expect(visibleProviders(providers, state, true)).toHaveLength(3);
    const open = await updateTeamTools(ADMIN, null);
    expect(visibleProviders(providers, open, false)).toHaveLength(3);
  });
});
