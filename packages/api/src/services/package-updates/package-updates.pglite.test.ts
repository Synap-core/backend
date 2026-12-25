/**
 * Package updates on PGlite, through the REAL `skills.update` door: the plan,
 * the apply with a choice per field, the receipt, History and Undo. Only
 * governance (a stub that proposes for an agent and grants a person), audit,
 * side effects and the catalog lookup are stubbed.
 *
 * The case is facecam-edit as the founder's pod held it on 29 Oct: the
 * catalog rewrote the skill (12 158 → 21 199 characters) and the pod had
 * added one paragraph ("Invisible cuts") that the catalog also added, word
 * for word (`__fixtures__/`, the real bodies).
 *
 * Pinned:
 *  - the plan reads `both` for that body, offers the merge (no overlap) and
 *    recommends the catalog's text, which equals the merge;
 *  - PARITY: a field the plan calls `updates` is exactly a field the
 *    reconcile's dry run would update (one comparator), or a manual field it
 *    holds for a person (an agent template's `wake`);
 *  - a person's apply lands through the door, advances the baseline and the
 *    version, and writes one receipt; Undo restores the text, after which the
 *    field reads as the pod's own;
 *  - "Keep mine" changes no text but advances the baseline (D4);
 *  - an agent's apply is a proposal and writes nothing;
 *  - a moved catalog answers CONFLICT; a `both` field with no choice is refused;
 *  - the start-up reconcile files an `automatic` receipt that Undo takes back;
 *  - Undo refuses when the field changed again since.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  catalogs: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
  };
});
// Governance stub: an agent's write is proposed, a person's is granted.
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async (opts: { agentUserId?: string }) =>
    opts.agentUserId
      ? { proposalId: "11111111-1111-4111-8111-111111111111" }
      : { allowed: true }
  ),
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../skills/skill-write-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertMayChangeSkill: async () => undefined,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => {},
}));
vi.mock("../capabilities/marketplace-install.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookupCatalogEntry: async (_kind: string, slug: string) =>
    h.catalogs[slug] ?? null,
}));
vi.mock(
  "../capabilities/official-catalog-trust.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    admitOfficialDefinition: async () => ({ admitted: true }),
  })
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import {
  HELD_FOR_A_PERSON,
  reconcileStandaloneConfigsToTemplates,
} from "../capabilities/reconcile-standalone-configs-to-templates.js";
import { readMarketSource } from "../capabilities/market-source.js";
import type { Context } from "../../types/context.js";
import { getPackageUpdatePlan, listPackageUpdates } from "./plan.js";
import { applyPackageUpdate, undoPackageUpdate } from "./apply.js";
import {
  listPackageUpdateReceipts,
  recordPackageUpdateReceipt,
} from "./receipts.js";
import { assertMayDetach, receiptsFor } from "./whose-update.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const BASE = fixture("facecam-edit.base.md");
const CATALOG = fixture("facecam-edit.catalog.md");
const LIVE_29_OCT = fixture("facecam-edit.live-29oct.md");

const OWNER = randomUUID();
const AGENT = randomUUID();
const FACE = randomUUID(); // facecam-edit: both changed
const SAME = randomUUID(); // facecam-copy: the pod already took the catalog's text
const UPD = randomUUID(); // notes-skill: body updates, description stays yours
const AGT = randomUUID(); // hermes (agent template): tried updates, wake held

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" ||
      c.name === "updated_at" ||
      c.name === "timestamp"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function insertSkill(
  id: string,
  name: string,
  body: string,
  description: string,
  source: Record<string, unknown>
) {
  await q(
    `insert into skills (id, user_id, workspace_id, name, description, kind, scope, body, execution_mode, approved, metadata)
     values ($1,$2,null,$3,$4,'instruction','user',$5,'sync',true,$6::jsonb)`,
    [
      id,
      OWNER,
      name,
      description,
      body,
      JSON.stringify({ marketSource: source }),
    ]
  );
}

async function skill(id: string) {
  const { rows } = await q(
    `select body, description, metadata from skills where id = $1`,
    [id]
  );
  return rows[0] as {
    body: string;
    description: string;
    metadata: Record<string, unknown>;
  };
}

const person = (): Context =>
  ({
    db,
    authenticated: true,
    userId: OWNER,
    workspaceId: null,
    workspaceRole: "owner",
  }) as unknown as Context;
const agent = (): Context =>
  ({ ...person(), agentUserId: AGENT }) as unknown as Context;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from skills; delete from events; delete from agent_templates;`
  );
  const installed = (body: string, description = "Cuts face-camera takes") => ({
    packageVersion: "h-7ee4a9",
    installedAt: "2026-10-13T00:00:00.000Z",
    baseline: { body, description },
  });
  await insertSkill(
    FACE,
    "Face-camera editing",
    LIVE_29_OCT,
    "Cuts face-camera takes",
    {
      packageSlug: "facecam-edit",
      ...installed(BASE),
    }
  );
  await insertSkill(
    SAME,
    "Face-camera editing",
    CATALOG,
    "Cuts face-camera takes",
    {
      packageSlug: "facecam-copy",
      ...installed(BASE),
    }
  );
  await insertSkill(UPD, "Notes", "old notes", "my words", {
    packageSlug: "notes-skill",
    packageVersion: "h-1",
    installedAt: "2026-10-13T00:00:00.000Z",
    baseline: { body: "old notes", description: "catalog words" },
  });
  const wake = (args: string[]) => ({
    program: "hermes",
    args,
    params: { prompt: { type: "text", required: true } },
  });
  const hermesFields = {
    name: "Hermes Agent",
    harness: "hermes",
    aliases: [],
    worker: true,
    tried: true,
    detect: null,
    wake: wake(["chat", "-q", "{prompt}"]),
    practices: { skills: [] },
  };
  await q(
    `insert into agent_templates (id, slug, name, harness, aliases, worker, tried, detect, wake, practices, metadata)
     values ($1,'hermes',$2,$3,$4::jsonb,$5,$6,null,$7::jsonb,$8::jsonb,$9::jsonb)`,
    [
      AGT,
      hermesFields.name,
      hermesFields.harness,
      JSON.stringify(hermesFields.aliases),
      hermesFields.worker,
      hermesFields.tried,
      JSON.stringify(hermesFields.wake),
      JSON.stringify(hermesFields.practices),
      JSON.stringify({
        marketSource: {
          packageSlug: "hermes",
          packageVersion: "h-1",
          installedAt: "2026-11-01T00:00:00.000Z",
          baseline: hermesFields,
        },
      }),
    ]
  );
  const facecam = {
    source: "https://cp.example",
    version: "h-587c06",
    name: "Face-camera editing",
    definition: {
      skill: {
        name: "Face-camera editing",
        body: CATALOG,
        description: "Cuts face-camera takes",
      },
    },
  };
  h.catalogs = {
    "facecam-edit": facecam,
    "facecam-copy": facecam,
    hermes: {
      source: "https://cp.example",
      version: "h-2",
      name: "Hermes Agent",
      definition: {
        name: "Hermes Agent",
        agent: {
          harness: "hermes",
          worker: true,
          tried: false,
          wake: wake(["chat", "-Q", "{prompt}"]),
        },
      },
    },
    "notes-skill": {
      source: "https://cp.example",
      version: "h-2",
      name: "Notes",
      definition: {
        skill: {
          name: "Notes",
          body: "new notes",
          description: "catalog words",
        },
      },
    },
  };
});

const fieldOf = async (slug: string, key: string) => {
  const plan = await getPackageUpdatePlan(slug);
  return plan.rows[0]!.fields.find((f) => f.key === key)!;
};

describe("the update plan", () => {
  it("facecam-edit on 29 Oct: both changed, the merge equals the catalog's text", async () => {
    const plan = await getPackageUpdatePlan("facecam-edit");
    expect(plan).toMatchObject({
      installedVersion: "h-7ee4a9",
      latestVersion: "h-587c06",
      counts: { updates: 0, yours: 0, both: 1, same: 1 },
      needs: "choice",
    });
    const body = plan.rows[0]!.fields.find((f) => f.key === "body")!;
    expect(body).toMatchObject({
      state: "both",
      label: "Instructions",
      overlap: false,
    });
    expect(body.merged).toBe(CATALOG);
    expect(plan.recommended).toEqual({ [`${FACE}:body`]: "catalog" });
  });

  it("a pod that already took the catalog's text reads same", async () => {
    expect((await fieldOf("facecam-copy", "body")).state).toBe("same");
  });

  it("the list groups by what each update needs", async () => {
    const list = await listPackageUpdates();
    const bySlug = Object.fromEntries(list.updates.map((u) => [u.slug, u]));
    expect(bySlug["facecam-edit"]).toMatchObject({
      needs: "choice",
      reviewUrl: "/open/update/facecam-edit",
    });
    expect(bySlug["facecam-copy"]!.needs).toBe("nothing");
    expect(bySlug["notes-skill"]).toMatchObject({
      needs: "review",
      counts: { updates: 1, yours: 1, both: 0, same: 0 },
    });
    expect(list.unreadable).toEqual([]);
  });

  it("a package missing from the catalog is unreadable, never 'nothing waiting'", async () => {
    delete h.catalogs["notes-skill"];
    const list = await listPackageUpdates();
    expect(list.unreadable.map((u) => u.slug)).toEqual(["notes-skill"]);
  });

  it("PARITY: `updates` in the plan ⇔ updated by the reconcile's dry run, or held for a person", async () => {
    const report = await reconcileStandaloneConfigsToTemplates({
      dryRun: true,
    });
    const reconciled = new Set<string>();
    for (const e of report.updated) {
      const m = /would update: \[(.*)\]/.exec(e.reason);
      for (const f of m![1]!.split(",")) reconciled.add(`${e.id}:${f}`);
    }
    // A manual field the pass never applies on its own still waits in the
    // plan, for a person's apply.
    const held = new Set<string>();
    for (const e of report.skipped) {
      if (!e.reason.startsWith(`${HELD_FOR_A_PERSON}: [`)) continue;
      const m = /\[(.*)\]$/.exec(e.reason);
      for (const f of m![1]!.split(",")) held.add(`${e.id}:${f}`);
    }
    const planned = new Set<string>();
    for (const slug of [
      "facecam-edit",
      "facecam-copy",
      "notes-skill",
      "hermes",
    ]) {
      for (const row of (await getPackageUpdatePlan(slug)).rows) {
        for (const f of row.fields) {
          if (f.state === "updates") planned.add(`${row.rowId}:${f.key}`);
        }
      }
    }
    expect(planned.size).toBeGreaterThan(0); // non-vacuity
    // tried is a person's; so is wake here: this fixture is not an official
    // template, and the same-program split only frees an official one.
    expect([...held].sort()).toEqual([`${AGT}:tried`, `${AGT}:wake`]);
    expect([...planned].sort()).toEqual([...reconciled, ...held].sort());
  });
});

describe("apply, receipt and undo", () => {
  it("a person takes the catalog's text: it lands, the version advances, Undo restores", async () => {
    const res = await applyPackageUpdate(person(), {
      slug: "facecam-edit",
      expectedVersion: "h-587c06",
      choices: { [`${FACE}:body`]: "catalog" },
    });
    expect(res.status).toBe("applied");
    const receipt = res.status === "applied" ? res.receipt! : null!;
    expect(receipt).toMatchObject({
      source: "person",
      slug: "facecam-edit",
      appliedBy: { id: OWNER },
    });
    expect(
      (await listPackageUpdateReceipts({ slug: "facecam-edit" }))[0]!.appliedBy
    ).toEqual({ id: OWNER, name: null });
    expect(receipt.changes).toEqual([
      {
        rowKind: "skill",
        rowId: FACE,
        field: "body",
        before: LIVE_29_OCT,
        after: CATALOG,
      },
    ]);

    const row = await skill(FACE);
    expect(row.body).toBe(CATALOG);
    const source = readMarketSource(row.metadata)!;
    expect(source.packageVersion).toBe("h-587c06");
    expect(source.baseline.body).toBe(CATALOG);
    expect(
      (await listPackageUpdates()).updates.map((u) => u.slug)
    ).not.toContain("facecam-edit");

    const history = await listPackageUpdateReceipts({ slug: "facecam-edit" });
    expect(history.map((r) => r.id)).toEqual([receipt.id]);

    const undone = await undoPackageUpdate(person(), receipt.id);
    expect(undone.status).toBe("applied");
    expect((await skill(FACE)).body).toBe(LIVE_29_OCT);
    // The restored text is the pod's own edit now, not an update waiting.
    expect((await fieldOf("facecam-edit", "body")).state).toBe("yours");
    const [after] = await listPackageUpdateReceipts({ slug: "facecam-edit" });
    expect(after!.undoneAt).not.toBeNull();
    await expect(undoPackageUpdate(person(), receipt.id)).rejects.toMatchObject(
      {
        code: "CONFLICT",
      }
    );
  });

  it("Keep mine changes no text, and the catalog's becomes the starting point (D4)", async () => {
    const res = await applyPackageUpdate(person(), {
      slug: "facecam-edit",
      expectedVersion: "h-587c06",
      choices: { [`${FACE}:body`]: "mine" },
    });
    expect(res).toEqual({ status: "applied", receipt: null });
    const row = await skill(FACE);
    expect(row.body).toBe(LIVE_29_OCT);
    const source = readMarketSource(row.metadata)!;
    expect(source.baseline.body).toBe(CATALOG);
    expect(source.packageVersion).toBe("h-587c06");
    expect((await fieldOf("facecam-edit", "body")).state).toBe("yours");
  });

  it("a no to what the catalog alone changed keeps the text, is not asked again, and can be taken back", async () => {
    const answer = (choice: "mine" | "catalog") =>
      applyPackageUpdate(person(), {
        slug: "notes-skill",
        expectedVersion: "h-2",
        choices: { [`${UPD}:body`]: choice },
      });
    const waits = async () =>
      (await listPackageUpdates()).updates
        .filter((u) => u.needs !== "nothing")
        .map((u) => u.slug);
    expect(await waits()).toContain("notes-skill");
    await answer("mine");
    expect((await skill(UPD)).body).toBe("old notes");
    expect(await waits()).not.toContain("notes-skill");
    expect(await fieldOf("notes-skill", "body")).toMatchObject({
      state: "yours",
      saidNo: true,
    });
    // An edit nobody was asked about is not a no.
    expect(await fieldOf("notes-skill", "description")).not.toHaveProperty(
      "saidNo"
    );
    await answer("catalog");
    expect((await skill(UPD)).body).toBe("new notes");
    expect((await fieldOf("notes-skill", "body")).state).toBe("same");
  });

  it("an agent's apply is a proposal and writes nothing", async () => {
    const res = await applyPackageUpdate(agent(), {
      slug: "facecam-edit",
      expectedVersion: "h-587c06",
      choices: { [`${FACE}:body`]: "catalog" },
    });
    expect(res).toEqual({
      status: "proposed",
      proposalIds: ["11111111-1111-4111-8111-111111111111"],
    });
    expect((await skill(FACE)).body).toBe(LIVE_29_OCT);
    expect(await listPackageUpdateReceipts()).toEqual([]);
  });

  it("a moved catalog answers CONFLICT and writes nothing", async () => {
    await expect(
      applyPackageUpdate(person(), {
        slug: "facecam-edit",
        expectedVersion: "h-7ee4a9",
        choices: { [`${FACE}:body`]: "catalog" },
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await skill(FACE)).body).toBe(LIVE_29_OCT);
  });

  it("a field both sides changed needs a choice", async () => {
    await expect(
      applyPackageUpdate(person(), {
        slug: "facecam-edit",
        expectedVersion: "h-587c06",
        choices: {},
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a start writes nothing of it; an operator's own pass lands it with their receipt, and Undo takes it back", async () => {
    await reconcileStandaloneConfigsToTemplates({
      ids: [UPD],
      receipt: { source: "automatic" },
    });
    expect((await skill(UPD)).body).toBe("old notes");
    expect(await listPackageUpdateReceipts({ slug: "notes-skill" })).toEqual(
      []
    );
    await reconcileStandaloneConfigsToTemplates({
      ids: [UPD],
      receipt: { source: "person", userId: person().userId as string },
    });
    const row = await skill(UPD);
    expect(row.body).toBe("new notes");
    expect(row.description).toBe("my words");

    const [receipt] = await listPackageUpdateReceipts({ slug: "notes-skill" });
    expect(receipt).toMatchObject({
      source: "person",
      fromVersion: "h-1",
      toVersion: "h-2",
      changes: [
        {
          rowKind: "skill",
          rowId: UPD,
          field: "body",
          before: "old notes",
          after: "new notes",
        },
      ],
      undoneAt: null,
    });

    await undoPackageUpdate(person(), receipt!.id);
    expect((await skill(UPD)).body).toBe("old notes");
    expect((await fieldOf("notes-skill", "body")).state).toBe("yours");
  });

  it("Undo refuses when the field changed again since, and writes nothing", async () => {
    const res = await applyPackageUpdate(person(), {
      slug: "notes-skill",
      expectedVersion: "h-2",
      choices: {},
    });
    const receipt = res.status === "applied" ? res.receipt! : null!;
    await q(`update skills set body = 'edited later' where id = $1`, [UPD]);
    await expect(undoPackageUpdate(person(), receipt.id)).rejects.toMatchObject(
      {
        code: "CONFLICT",
      }
    );
    expect((await skill(UPD)).body).toBe("edited later");
  });
});

describe("what is not this person's to update", () => {
  const OTHER = randomUUID();
  const THEIRS = randomUUID();
  const SPACE = randomUUID();
  const source = (packageSlug: string, baseline: object) => ({
    packageSlug,
    packageVersion: "h-1",
    installedAt: "2026-10-13T00:00:00.000Z",
    baseline,
  });
  const theirSkill = async (slug: string) => {
    await insertSkill(
      THEIRS,
      "Private notes",
      "old notes",
      "catalog words",
      source(slug, { body: "old notes", description: "catalog words" })
    );
    await q(`update skills set user_id = $1 where id = $2`, [OTHER, THEIRS]);
  };
  const asOwner = { userId: OWNER };

  it("one of somebody else's in the same package: counted, never shown, never written", async () => {
    await theirSkill("notes-skill");
    const list = await listPackageUpdates(asOwner);
    expect(list.waitingForOthers).toBe(1);
    const plan = await getPackageUpdatePlan("notes-skill", asOwner);
    expect(plan.rows.map((r) => r.rowId)).toEqual([UPD]);
    expect(plan.waitingForOthers).toBe(1);
    expect(JSON.stringify([list, plan])).not.toContain("Private notes");

    const done = await applyPackageUpdate(person(), {
      slug: "notes-skill",
      expectedVersion: "h-2",
      choices: {},
    });
    expect(done).toMatchObject({
      status: "applied",
      receipt: { slug: "notes-skill" },
    });
    expect((await skill(UPD)).body).toBe("new notes");
    expect((await skill(THEIRS)).body).toBe("old notes");
  });

  describe("its own person, who is no pod admin", () => {
    const own = { userId: OTHER, own: true as const };
    const them = () => ({ ...person(), userId: OTHER }) as Context;
    const yes = (ctx: Context) =>
      applyPackageUpdate(
        ctx,
        { slug: "notes-skill", expectedVersion: "h-2", choices: {} },
        own
      );
    beforeEach(() => theirSkill("notes-skill"));

    it("reads and accepts the update of theirs on the same page, and of nothing else", async () => {
      const list = await listPackageUpdates(own);
      expect(list.updates.map((u) => u.slug)).toEqual(["notes-skill"]);
      expect(list.installed.map((p) => p.slug)).toEqual(["notes-skill"]);
      expect(list).toMatchObject({ parts: [], unreadable: [] });
      expect(list.waitingForOthers).toBeUndefined();
      const plan = await getPackageUpdatePlan("notes-skill", own);
      expect(plan.rows.map((r) => r.rowId)).toEqual([THEIRS]);
      expect(plan.waitingForOthers).toBeUndefined();

      expect((await yes(them())).status).toBe("applied");
      expect((await skill(THEIRS)).body).toBe("new notes");
      expect((await skill(UPD)).body).toBe("old notes");
      expect((await listPackageUpdates(own)).updates).toEqual([]);
    });

    it.each(["facecam-edit", "hermes"])(
      "%s, which is not theirs: neither opened nor accepted",
      async (slug) => {
        await expect(getPackageUpdatePlan(slug, own)).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
        await expect(
          applyPackageUpdate(
            them(),
            { slug, expectedVersion: "h-2", choices: {} },
            own
          )
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      }
    );

    it("their agent does not accept for them", async () => {
      await expect(
        yes({ ...them(), agentUserId: AGENT } as unknown as Context)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await skill(THEIRS)).body).toBe("old notes");
    });

    it("their receipt is theirs to read and undo, and shows a pod admin nothing", async () => {
      const done = await yes(them());
      if (done.status !== "applied") throw new Error("not applied");
      const id = done.receipt!.id;
      expect((await receiptsFor(own)).map((r) => r.id)).toEqual([id]);
      expect(await receiptsFor(asOwner)).toEqual([]);
      await undoPackageUpdate(them(), id, own);
      expect((await skill(THEIRS)).body).toBe("old notes");
    });

    it("somebody else's receipt is neither read nor undone", async () => {
      const done = await applyPackageUpdate(person(), {
        slug: "notes-skill",
        expectedVersion: "h-2",
        choices: {},
      });
      if (done.status !== "applied") throw new Error("not applied");
      expect(await receiptsFor(own)).toEqual([]);
      await expect(
        undoPackageUpdate(them(), done.receipt!.id, own)
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await receiptsFor(asOwner)).map((r) => r.id)).toEqual([
        done.receipt!.id,
      ]);
    });

    it.each([
      ["a renderer, for the whole pod", "renderer-bundle", "synap-renderers"],
      ["an agent program", "agent", AGT],
      ["an item that is not theirs any more", "skill", UPD],
    ])(
      "an admin's yes to %s is not theirs to undo once they are none",
      async (_what, rowKind, rowId) => {
        const receipt = await recordPackageUpdateReceipt({
          slug: "x",
          kind: rowKind,
          name: "X",
          fromVersion: "h-1",
          toVersion: "h-2",
          userId: OTHER,
          source: "person",
          changes: [
            {
              rowKind,
              rowId,
              rowName: "X",
              field: "version",
              before: "h-1",
              after: "h-2",
            },
          ] as never,
        });
        await expect(
          undoPackageUpdate(them(), receipt!.id, own)
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      }
    );

    it("their agent does not undo for them", async () => {
      const done = await yes(them());
      if (done.status !== "applied") throw new Error("not applied");
      await expect(
        undoPackageUpdate(
          { ...them(), agentUserId: AGENT } as unknown as Context,
          done.receipt!.id,
          own
        )
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await skill(THEIRS)).body).toBe("new notes");
    });

    it("stops the updates of theirs, and of no other", async () => {
      await expect(
        assertMayDetach(own, { kind: "skill", id: THEIRS })
      ).resolves.toBeUndefined();
      for (const item of [
        { kind: "skill", id: UPD },
        { kind: "agent", id: AGT },
      ])
        await expect(assertMayDetach(own, item)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
    });
  });

  it("only somebody else's: no update is listed or opened, and its number is told", async () => {
    h.catalogs["their-skill"] = {
      ...h.catalogs["notes-skill"],
      name: "Their skill",
    };
    await theirSkill("their-skill");
    const list = await listPackageUpdates(asOwner);
    expect(list.updates.map((u) => u.slug)).not.toContain("their-skill");
    expect(list.installed.map((p) => p.slug)).not.toContain("their-skill");
    expect(list.waitingForOthers).toBe(1);
    await expect(
      getPackageUpdatePlan("their-skill", asOwner)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an automation in a private space: counted, and an operator's own pass leaves it", async () => {
    await q(
      `insert into automations (id, workspace_id, created_by, name, description, trigger_type, trigger_config, flow_definition, status, metadata) values ($1,$2,$3,'Private digest','old','cron','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'active',$4::jsonb)`,
      [
        THEIRS,
        SPACE,
        OTHER,
        JSON.stringify({
          marketSource: source("digest", { description: "old" }),
        }),
      ]
    );
    h.catalogs.digest = {
      source: "https://cp.example",
      version: "h-2",
      name: "Digest",
      definition: {
        automations: [{ name: "Private digest", description: "new" }],
      },
    };
    const list = await listPackageUpdates(asOwner);
    expect(list.waitingForOthers).toBe(1);
    expect(JSON.stringify(list)).not.toContain("Private digest");

    const report = await reconcileStandaloneConfigsToTemplates({
      packageSlugs: ["digest"],
      receipt: { source: "person", userId: OWNER },
    });
    expect(report.updated).toEqual([]);
    expect(JSON.stringify(report)).not.toContain("Private digest");
    const { rows } = await q(`select description from automations`);
    expect(rows).toEqual([{ description: "old" }]);
    await q(`delete from automations`);
  });
});
