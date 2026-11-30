/**
 * Model overrides (W3, Intelligence › Models › Overrides) on real Postgres:
 * what a TURN runs on after the pod admin writes, read back through the very
 * loader every turn path calls (`loadAgentTurnOverrides`), never through the
 * writer's own echo.
 *
 *  - person > space > pod default: a space's model reaches every person's turn
 *    in that space only; a person's model beats it, in every space and in a
 *    pod-wide turn; removing one falls back to the next level;
 *  - the person's own row for one agent in one space (set before pod admin
 *    had overrides) still wins, and its other settings ride along;
 *  - a preset row is never taken for an override;
 *  - setting twice keeps ONE row (a person's row has no unique index);
 *  - the list sorts the rows into spaces, people and per-agent choices, and
 *    clearing a per-agent choice clears only its model.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { loadAgentTurnOverrides } from "./agent-turn-overrides.js";
import {
  clearAgentChoiceModel,
  clearModelOverride,
  listModelOverrides,
  setModelOverride,
} from "./model-overrides.js";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const ANN = "user-ann";
const BOB = "user-bob";

let pg: PGlite;
// The loader and writers take the pod's postgres-js drizzle; this is the same
// query builder over PGlite.
let db: never;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE workspaces (id uuid PRIMARY KEY);
    CREATE TABLE agent_configs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL,
      workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_type text NOT NULL,
      prompt_append text,
      extra_tool_ids jsonb NOT NULL DEFAULT '[]',
      disabled_tool_ids jsonb NOT NULL DEFAULT '[]',
      max_steps_override integer,
      model_override text,
      preset_key text,
      preset_label text,
      provider_override text,
      skill_slugs jsonb NOT NULL DEFAULT '[]',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT agent_configs_user_workspace_agent_unique
        UNIQUE (user_id, workspace_id, agent_type),
      CONSTRAINT agent_configs_preset_pod_wide
        CHECK (preset_key IS NULL OR workspace_id IS NULL)
    );
    INSERT INTO workspaces (id) VALUES ('${WS_A}'), ('${WS_B}');
  `);
  db = drizzle(pg) as never;
}, 60_000);

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.exec(`DELETE FROM agent_configs`);
});

const modelFor = async (
  userId: string,
  workspaceId: string | null,
  agentType = "meta"
) =>
  (await loadAgentTurnOverrides({ userId, workspaceId, agentType }, db))
    ?.modelOverride ?? null;

describe("what a turn runs on: person > space > pod default", () => {
  it("nothing set: no overrides (the pod default)", async () => {
    expect(
      await loadAgentTurnOverrides(
        { userId: ANN, workspaceId: WS_A, agentType: "meta" },
        db
      )
    ).toBeNull();
  });

  it("a space's model reaches every person's turn in THAT space only", async () => {
    await setModelOverride(
      { kind: "space", workspaceId: WS_A },
      "openrouter/space-model",
      db
    );
    expect(await modelFor(ANN, WS_A)).toBe("openrouter/space-model");
    expect(await modelFor(BOB, WS_A, "researcher")).toBe(
      "openrouter/space-model"
    );
    expect(await modelFor(ANN, WS_B)).toBeNull();
    expect(await modelFor(ANN, null)).toBeNull();
  });

  it("a person's model beats the space's, in every space and pod-wide", async () => {
    await setModelOverride(
      { kind: "space", workspaceId: WS_A },
      "openrouter/space-model",
      db
    );
    await setModelOverride(
      { kind: "person", userId: ANN },
      "anthropic/person-model",
      db
    );
    expect(await modelFor(ANN, WS_A)).toBe("anthropic/person-model");
    expect(await modelFor(ANN, WS_B)).toBe("anthropic/person-model");
    expect(await modelFor(ANN, null)).toBe("anthropic/person-model");
    expect(await modelFor(BOB, WS_A)).toBe("openrouter/space-model");
  });

  it("removing the person's model falls back to the space's, then to the default", async () => {
    await setModelOverride(
      { kind: "space", workspaceId: WS_A },
      "openrouter/space-model",
      db
    );
    await setModelOverride(
      { kind: "person", userId: ANN },
      "anthropic/person-model",
      db
    );
    expect(await clearModelOverride({ kind: "person", userId: ANN }, db)).toBe(
      1
    );
    expect(await modelFor(ANN, WS_A)).toBe("openrouter/space-model");
    await clearModelOverride({ kind: "space", workspaceId: WS_A }, db);
    expect(await modelFor(ANN, WS_A)).toBeNull();
  });

  it("the person's own row for this agent in this space still wins, its other settings kept", async () => {
    await pg.exec(`
      INSERT INTO agent_configs (user_id, workspace_id, agent_type, prompt_append, max_steps_override)
      VALUES ('${ANN}', '${WS_A}', 'meta', 'Answer in French.', 7)
    `);
    await setModelOverride(
      { kind: "person", userId: ANN },
      "anthropic/person-model",
      db
    );
    // The agent row sets no model: the person's override fills it.
    expect(
      await loadAgentTurnOverrides(
        { userId: ANN, workspaceId: WS_A, agentType: "meta" },
        db
      )
    ).toEqual({
      modelOverride: "anthropic/person-model",
      promptAppend: "Answer in French.",
      extraToolIds: [],
      disabledToolIds: [],
      maxStepsOverride: 7,
    });
    await pg.exec(
      `UPDATE agent_configs SET model_override = 'openrouter/agent-pin' WHERE agent_type = 'meta'`
    );
    expect(await modelFor(ANN, WS_A)).toBe("openrouter/agent-pin");
    expect(await modelFor(ANN, WS_A, "researcher")).toBe(
      "anthropic/person-model"
    );
  });

  it("a preset row is never taken for an override", async () => {
    await pg.exec(`
      INSERT INTO agent_configs (user_id, workspace_id, agent_type, model_override, preset_key)
      VALUES ('${ANN}', NULL, '*', 'openrouter/preset-model', 'reviewer')
    `);
    expect(await modelFor(ANN, WS_A)).toBeNull();
    expect((await listModelOverrides(db)).people).toEqual([]);
  });
});

describe("the store pod admin writes", () => {
  it("setting twice keeps ONE row per target, with the newest model", async () => {
    await setModelOverride({ kind: "person", userId: ANN }, "a/one", db);
    await setModelOverride({ kind: "person", userId: ANN }, "a/two", db);
    await setModelOverride({ kind: "space", workspaceId: WS_A }, "s/one", db);
    await setModelOverride({ kind: "space", workspaceId: WS_A }, "s/two", db);
    const count = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM agent_configs`
    );
    expect(count.rows[0]!.n).toBe(2);
    expect(await modelFor(ANN, WS_A)).toBe("a/two");
    expect(await modelFor(BOB, WS_A)).toBe("s/two");
  });

  it("lists spaces, people and per-agent choices; clearing a choice clears only its model", async () => {
    await setModelOverride({ kind: "space", workspaceId: WS_A }, "s/m", db);
    await setModelOverride({ kind: "person", userId: BOB }, "p/m", db);
    await pg.exec(`
      INSERT INTO agent_configs (user_id, workspace_id, agent_type, model_override, prompt_append)
      VALUES ('${ANN}', '${WS_B}', 'researcher', 'r/m', 'Be brief.'),
             ('${ANN}', '${WS_A}', 'meta', NULL, 'No model here.')
    `);
    const listed = await listModelOverrides(db);
    expect(listed.spaces.map((s) => [s.workspaceId, s.modelId])).toEqual([
      [WS_A, "s/m"],
    ]);
    expect(listed.people.map((p) => [p.userId, p.modelId])).toEqual([
      [BOB, "p/m"],
    ]);
    expect(
      listed.agentChoices.map((a) => [
        a.userId,
        a.workspaceId,
        a.agentType,
        a.modelId,
      ])
    ).toEqual([[ANN, WS_B, "researcher", "r/m"]]);

    // An override row is not a per-agent choice: clearing by its id is refused.
    const spaceRow = await pg.query<{ id: string }>(
      `SELECT id FROM agent_configs WHERE user_id = '*'`
    );
    expect(await clearAgentChoiceModel(spaceRow.rows[0]!.id, db)).toBe(0);

    expect(await clearAgentChoiceModel(listed.agentChoices[0]!.id, db)).toBe(1);
    const kept = await pg.query<{
      model_override: string | null;
      prompt_append: string | null;
    }>(
      `SELECT model_override, prompt_append FROM agent_configs WHERE agent_type = 'researcher'`
    );
    expect(kept.rows[0]).toEqual({
      model_override: null,
      prompt_append: "Be brief.",
    });
    expect((await listModelOverrides(db)).agentChoices).toEqual([]);
  });
});
