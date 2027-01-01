/**
 * The automation machine on a real Postgres (PGlite):
 *  - `setAutomationStatus` is a compare-and-set: a row that moved meanwhile is
 *    left as it is, and a move `AUTOMATION_TRANSITIONS` does not list (an
 *    archived automation paused) writes nothing;
 *  - a moved cron automation's slot Wait follows it, in the move's own
 *    transaction: armed on the way to active, ended on the way out;
 *  - `insertAutomation` gives a row its birth status from one decision: a
 *    person's approval activates (with its first cron slot), an agent's
 *    automation no person approved is born draft;
 *  - 0447's CHECK refuses a status no machine declares.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { inArray } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../schema/index.js";
import { ddlFor } from "./lifecycle-pglite.js";
import { setAutomationStatus } from "../automation-status.js";
import { insertAutomation } from "../../../utils/insert-automation.js";
import { registerWaitFactDoor } from "../../waits/waits-service.js";
import { historyWaitFactDoor } from "../../../testing/fact-doors.js";
import { pgliteTableDdl } from "../../../testing/pglite-table-ddl.js";
import {
  AUTOMATION_RUN_STATUSES,
  AUTOMATION_STATUSES,
  PLAYBOOK_STATUSES,
  STAGE_RUN_STATUSES,
} from "@synap-core/types/units";

const M0447 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../migrations/0447_machine_status_checks.sql"
  ),
  "utf8"
);

const BASELINE = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../migrations/0000_baseline_schema.sql"
  ),
  "utf8"
);

const M0499 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../migrations/0499_waits.sql"
  ),
  "utf8"
);

let pg: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- drizzle over PGlite
let db: any;
const WS = randomUUID();
const PERSON = { ownerId: "u-person", agentUserId: null };
const AGENT = { ownerId: "u-person", agentUserId: "u-agent" };

beforeAll(async () => {
  registerWaitFactDoor(historyWaitFactDoor);
  pg = new PGlite();
  await pg.exec(ddlFor(schema.automations as unknown as PgTable));
  await pg.exec(M0447);
  // The structure floor's class row (`@agent-builds-structure`, 0451): off
  // here, so an agent's create is never read further (`floor-switch.pglite`
  // drives the switched-on rows through the real resolver).
  await pg.exec(`CREATE TABLE governance_rules (
    posture text, -- 0536
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    principal_kind text NOT NULL, scope_kind text NOT NULL,
    target_kind text NOT NULL, target_pattern text NOT NULL,
    verdict text NOT NULL, created_by text, revoked_at timestamptz
  );`);
  // The insert reads the owner's zone for a cron row that names none
  // (`withCronTimezone`): "u-person" has no row, so it is UTC.
  await pg.exec(
    `CREATE TABLE users (id text PRIMARY KEY, timezone text NOT NULL DEFAULT 'UTC');`
  );
  // A cron automation's slot Wait, its dedup index and its history.
  await pg.exec(pgliteTableDdl(schema.waits as unknown as PgTable));
  await pg.exec(
    /CREATE UNIQUE INDEX IF NOT EXISTS "uq_waits_waiting"[\s\S]*?;/.exec(
      M0499
    )![0]
  );
  await pg.exec(pgliteTableDdl(schema.events as unknown as PgTable));
  db = drizzle(pg, { schema });
}, 120_000);
afterAll(async () => pg?.close());

async function row(status: string): Promise<string> {
  const r = await pg.query<{ id: string }>(
    `INSERT INTO automations (id, workspace_id, created_by, name, trigger_type, status)
     VALUES (gen_random_uuid(), $1, 'u-person', $2, 'manual', $3) RETURNING id`,
    [WS, `a-${randomUUID()}`, status]
  );
  return r.rows[0]!.id;
}
async function statusOf(id: string): Promise<string> {
  const r = await pg.query<{ status: string }>(
    `SELECT status FROM automations WHERE id = $1`,
    [id]
  );
  return r.rows[0]!.status;
}
const definition = (triggerType: "manual" | "cron") => ({
  workspaceId: WS,
  name: `n-${randomUUID()}`,
  triggerType,
  triggerConfig: triggerType === "cron" ? { expression: "0 9 * * *" } : {},
  flowDefinition: { nodes: [], edges: [] },
});

describe("setAutomationStatus", () => {
  it("moves a row that stands in `from`, with the caller's columns", async () => {
    const id = await row("active");
    const moved = await setAutomationStatus(db, {
      id,
      from: "active",
      to: "error",
      set: { errorMessage: "broke" },
    });
    expect(moved.map((r) => r.status)).toEqual(["error"]);
    const r = await pg.query<{ error_message: string }>(
      `SELECT error_message FROM automations WHERE id = $1`,
      [id]
    );
    expect(r.rows[0]!.error_message).toBe("broke");
  });

  it("keeps the reason of the last stop only", async () => {
    const id = await row("active");
    const reason = async () =>
      (
        await pg.query<{ error_message: string | null }>(
          `SELECT error_message FROM automations WHERE id = $1`,
          [id]
        )
      ).rows[0]!.error_message;
    await setAutomationStatus(db, {
      id,
      from: "active",
      to: "paused",
      set: { errorMessage: "why" },
    });
    expect(await reason()).toBe("why");
    await setAutomationStatus(db, { id, from: "paused", to: "active" });
    expect(await reason()).toBeNull();
    // A reason left on a live row is not taken for the next pause's.
    await pg.query(
      `UPDATE automations SET error_message = 'old' WHERE id = $1`,
      [id]
    );
    await setAutomationStatus(db, { id, from: "active", to: "paused" });
    expect(await reason()).toBeNull();
    // A pause for another reason keeps its own, whatever was left before.
    await pg.query(
      `UPDATE automations SET status = 'active', error_message = 'old' WHERE id = $1`,
      [id]
    );
    await setAutomationStatus(db, {
      id,
      from: "active",
      to: "paused",
      set: { errorMessage: "another" },
    });
    expect(await reason()).toBe("another");
  });

  it.each(["paused", "error"] as const)(
    "a person's save or pause keeps why the pod stopped it (%s)",
    async (stopped) => {
      const id = await row("active");
      await setAutomationStatus(db, {
        id,
        from: "active",
        to: stopped,
        set: { errorMessage: "why" },
      });
      await setAutomationStatus(db, { id, from: stopped, to: "paused" });
      await setAutomationStatus(db, { id, from: "paused", to: "paused" });
      const r = await pg.query<{ status: string; error_message: string }>(
        `SELECT status, error_message FROM automations WHERE id = $1`,
        [id]
      );
      expect(r.rows[0]).toEqual({ status: "paused", error_message: "why" });
    }
  );

  it("leaves a row that moved meanwhile as it is", async () => {
    const id = await row("paused");
    const moved = await setAutomationStatus(db, {
      id,
      from: "active",
      to: "error",
    });
    expect(moved).toEqual([]);
    expect(await statusOf(id)).toBe("paused");
  });

  it("never makes a move the transition table does not list", async () => {
    const id = await row("archived");
    const moved = await setAutomationStatus(db, {
      id,
      from: "archived",
      to: "paused",
    });
    expect(moved).toEqual([]);
    expect(await statusOf(id)).toBe("archived");
  });
});

describe("setAutomationStatus — a schedule's Wait follows the move", () => {
  async function schedule(
    status: string,
    nextRunAt: string | null
  ): Promise<string> {
    const r = await pg.query<{ id: string }>(
      `INSERT INTO automations (id, workspace_id, created_by, name, trigger_type, trigger_config, status, next_run_at)
       VALUES (gen_random_uuid(), $1, 'u-person', $2, 'cron', '{"expression":"0 9 * * *"}'::jsonb, $3, $4) RETURNING id`,
      [WS, `s-${randomUUID()}`, status, nextRunAt]
    );
    return r.rows[0]!.id;
  }
  const waitsOf = async (id: string) =>
    (
      await pg.query<{ state: string; slot: string; code: string | null }>(
        `SELECT state, "then"->'params'->>'slot' AS slot, outcome_code AS code
         FROM waits WHERE subject_id = $1 ORDER BY created_at`,
        [id]
      )
    ).rows;
  const SLOT = "2099-01-05T09:00:00.000Z";

  it("arms on the way to active, by id or by a set-based where", async () => {
    const one = await schedule("paused", SLOT);
    const many = await schedule("paused", SLOT);
    const manual = await row("paused");
    await setAutomationStatus(db, { id: one, from: "paused", to: "active" });
    await setAutomationStatus(db, {
      where: inArray(schema.automations.id, [many, manual]),
      from: "paused",
      to: "active",
    });
    for (const id of [one, many]) {
      expect(await waitsOf(id)).toEqual([
        { state: "waiting", slot: SLOT, code: null },
      ]);
    }
    expect(await waitsOf(manual)).toEqual([]);
  });

  it("gives an activated schedule that holds no slot its next one", async () => {
    const id = await schedule("paused", null);
    await setAutomationStatus(db, { id, from: "paused", to: "active" });
    const r = await pg.query<{ next_run_at: Date }>(
      `SELECT next_run_at FROM automations WHERE id = $1`,
      [id]
    );
    const next = r.rows[0]!.next_run_at;
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(next.getUTCHours()).toBe(9);
    expect(await waitsOf(id)).toEqual([
      { state: "waiting", slot: next.toISOString(), code: null },
    ]);
  });

  const slotOf = async (id: string) =>
    (
      await pg.query<{ next_run_at: Date }>(
        `SELECT next_run_at FROM automations WHERE id = $1`,
        [id]
      )
    ).rows[0]!.next_run_at;
  const PASSED = "2026-01-05T09:00:00.000Z";

  it.each(["paused", "error", "archived", "draft"] as const)(
    "restarted from %s after its slot passed, waits for the next one",
    async (from) => {
      const id = await schedule(from, PASSED);
      expect(
        await setAutomationStatus(db, { id, from, to: "active" })
      ).toHaveLength(1);
      const next = await slotOf(id);
      expect(next.getTime()).toBeGreaterThan(Date.now());
      expect((await waitsOf(id)).map((w) => w.slot)).toEqual([
        next.toISOString(),
      ]);
    }
  );

  it("said active again while it runs, keeps the slot the pod missed", async () => {
    const id = await schedule("active", PASSED);
    expect(
      await setAutomationStatus(db, { id, from: "active", to: "active" })
    ).toHaveLength(1);
    expect((await slotOf(id)).toISOString()).toBe(PASSED);
    expect((await waitsOf(id)).map((w) => w.slot)).toEqual([PASSED]);
  });

  it.each(["paused", "error", "archived"] as const)(
    "leaves no Wait to fire after a move to %s",
    async (to) => {
      const id = await schedule("paused", SLOT);
      await setAutomationStatus(db, { id, from: "paused", to: "active" });
      await setAutomationStatus(db, { id, from: "active", to });
      expect(await waitsOf(id)).toEqual([
        { state: "cancelled", slot: SLOT, code: "schedule_stopped" },
      ]);
    }
  );

  it("commits with the caller's transaction, or not at all", async () => {
    const id = await schedule("paused", SLOT);
    await expect(
      db.transaction(async (tx: typeof db) => {
        await setAutomationStatus(tx, { id, from: "paused", to: "active" });
        throw new Error("the caller failed");
      })
    ).rejects.toThrow("the caller failed");
    expect(await statusOf(id)).toBe("paused");
    expect(await waitsOf(id)).toEqual([]);
  });
});

describe("insertAutomation — the birth status", () => {
  it("a person's approval activates a cron automation with its first slot", async () => {
    const made = await insertAutomation(db, {
      values: definition("cron"),
      personApproved: true,
      owner: AGENT,
    });
    expect(made).toMatchObject({ status: "active", created: true });
    const r = await pg.query<{ status: string; next_run_at: Date | null }>(
      `SELECT status, next_run_at FROM automations WHERE id = $1`,
      [made!.id]
    );
    expect(r.rows[0]!.status).toBe("active");
    expect(r.rows[0]!.next_run_at).not.toBeNull();
  });

  it("an agent's automation no person approved is born draft, whatever it asked", async () => {
    const made = await insertAutomation(db, {
      values: definition("cron"),
      requested: "active",
      personApproved: false,
      owner: AGENT,
    });
    expect(made?.status).toBe("draft");
    expect(await statusOf(made!.id)).toBe("draft");
  });

  it("a person's own create keeps what it asked, draft when nothing", async () => {
    const asked = await insertAutomation(db, {
      values: definition("manual"),
      requested: "paused",
      personApproved: false,
      owner: PERSON,
    });
    const unstated = await insertAutomation(db, {
      values: definition("manual"),
      personApproved: false,
      owner: PERSON,
    });
    expect([asked?.status, unstated?.status]).toEqual(["paused", "draft"]);
  });
});

describe("0447", () => {
  it("spells each machine's declared set", async () => {
    const tables = {
      automations: AUTOMATION_STATUSES,
      automation_runs: AUTOMATION_RUN_STATUSES,
      playbooks: PLAYBOOK_STATUSES,
      session_stage_runs: STAGE_RUN_STATUSES,
    };
    const baseline = BASELINE.slice(BASELINE.indexOf("-- 0447:"));
    for (const sql of [M0447, baseline]) {
      for (const [table, declared] of Object.entries(tables)) {
        const block = sql.slice(sql.indexOf(`('${table}', `));
        const listed = /ARRAY\[([^\]]*)\]/
          .exec(block)![1]!
          .split(",")
          .map((w) => w.trim().replace(/'/g, ""));
        expect(listed, table).toEqual([...declared]);
      }
    }
  });

  it("validates the CHECK when no row holds a stray word", async () => {
    const c = await pg.query<{ convalidated: boolean }>(
      `SELECT convalidated FROM pg_constraint WHERE conname = 'automations_status_check'`
    );
    expect(c.rows).toEqual([{ convalidated: true }]);
  });

  it("refuses a status no machine declares", async () => {
    await expect(row("enabled")).rejects.toThrow(/automations_status_check/);
  });

  it("adds the CHECK NOT VALID, and says so, when old rows hold an undeclared word", async () => {
    const legacy = new PGlite();
    try {
      await legacy.exec(ddlFor(schema.automationRuns as unknown as PgTable));
      await legacy.query(
        `INSERT INTO automation_runs (automation_id, workspace_id, status)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'pending')`
      );
      await legacy.exec(M0447);
      const c = await legacy.query<{ convalidated: boolean }>(
        `SELECT convalidated FROM pg_constraint WHERE conname = 'automation_runs_status_check'`
      );
      expect(c.rows).toEqual([{ convalidated: false }]);
      await expect(
        legacy.query(
          `INSERT INTO automation_runs (automation_id, workspace_id, status)
           VALUES (gen_random_uuid(), gen_random_uuid(), 'pending')`
        )
      ).rejects.toThrow(/automation_runs_status_check/);
    } finally {
      await legacy.close();
    }
  });
});
