/**
 * W1d — the write gate enforces the calling key's grant.
 *
 * Driven through the REAL `checkPermissionOrPropose` inside `runWithGrant`
 * (what the three key-auth doors enter), on PGlite with every @synap/database
 * table, so the kind of an EXISTING entity is read from the database — the
 * request key is never taken from the caller.
 *
 * Each row rules out one wrong implementation:
 *  - the kind ignored          → "update a task with a knowledge-only grant" passes;
 *  - the action ignored        → "delete with a read+update grant" passes;
 *  - the workspace set ignored → "write in another workspace" passes;
 *  - denial turned into a proposal → result carries proposalId, not denied.
 *
 * NOT COVERED: what happens AFTER the grant permits (RBAC, governance ladder) —
 * pinned by the permission-check suites. This file only asserts the grant rung.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { grantOfScope, runWithGrant } from "@synap/database";
import type { GrantScope } from "@synap/governance-policy/grants";
import { checkPermissionOrPropose } from "./permission-check.js";
import {
  FENCED_KEY_NEVER_FILES,
  grantRequestForWrite,
  grantWriteDenial,
  namedPermissionPermits,
} from "./grant-write-check.js";

const WS = randomUUID();
const OTHER_WS = randomUUID();
const KNOWLEDGE = randomUUID();
const TASK = randomUUID();
const KNOWLEDGE_PROFILE = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    return `"${c.name}" ${type}${key}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await h.client!.query(
    `insert into profiles (id, slug) values ($1, 'knowledge')`,
    [KNOWLEDGE_PROFILE]
  );
  await h.client!.query(
    `insert into entities (id, type, profile_id, user_id, workspace_id)
     values ($1, 'note', $2, 'human-1', $3), ($4, 'task', null, 'human-1', $3)`,
    [KNOWLEDGE, KNOWLEDGE_PROFILE, WS, TASK]
  );
});

const write = (
  grant: GrantScope,
  over: Partial<Parameters<typeof checkPermissionOrPropose>[0]>
) =>
  runWithGrant(grantOfScope(grant), () =>
    checkPermissionOrPropose({
      userId: "human-1",
      workspaceId: WS,
      subjectType: "entity",
      action: "update",
      data: { id: KNOWLEDGE },
      ...over,
    } as Parameters<typeof checkPermissionOrPropose>[0])
  );

const denial = async (p: Promise<unknown>) => {
  const r = (await p) as { denied?: boolean; reason?: string };
  return r.denied === true && /grant does not allow/.test(r.reason ?? "")
    ? r.reason
    : null;
};

describe("the write gate enforces the key's grant (W1d)", () => {
  it("derives the kind of an existing entity from the database (profile slug first)", async () => {
    expect(
      await grantRequestForWrite({
        subjectType: "entity",
        action: "update",
        workspaceId: WS,
        data: { id: KNOWLEDGE },
      })
    ).toMatchObject({
      subject: "entity",
      qualifier: "knowledge",
      entityId: KNOWLEDGE,
    });
    expect(
      (
        await grantRequestForWrite({
          subjectType: "entity",
          action: "update",
          data: { entityId: TASK },
        })
      ).qualifier
    ).toBe("task");
  });

  it("denies a write on a kind the grant does not cover", async () => {
    const reason = await denial(
      write({ permissions: ["entity.knowledge"] }, { data: { id: TASK } })
    );
    expect(reason).toContain("entity.task.update");
  });

  it("denies an action the grant does not cover", async () => {
    expect(
      await denial(
        write(
          { permissions: ["entity.knowledge.read", "entity.knowledge.update"] },
          { action: "delete" }
        )
      )
    ).not.toBeNull();
  });

  it("denies a write outside the grant's workspaces", async () => {
    expect(
      await denial(
        write(
          { permissions: ["entity"], workspaceIds: [WS] },
          { workspaceId: OTHER_WS }
        )
      )
    ).not.toBeNull();
  });

  it("denies everything for a revoked/expired grant (deny-all)", async () => {
    expect(await denial(write({ permissions: [] }, {}))).not.toBeNull();
  });

  // A session is granted as `session` (catalog, reads); its write door is
  // `focus_session`. Rules out the two spellings never meeting.
  it("session.create permits starting a session; session.read does not", async () => {
    const start = {
      subjectType: "focus_session",
      action: "create",
      data: {},
    } as const;
    expect(
      (await grantRequestForWrite({ ...start, workspaceId: WS })).subject
    ).toBe("session");
    const allowed = await write(
      { permissions: ["session.create"] },
      start
    ).catch(() => ({}));
    expect(await denial(Promise.resolve(allowed))).toBeNull();
    expect(
      await denial(write({ permissions: ["session.read"] }, start))
    ).toContain('"session.create"');
  });

  // Founder decision 2026-10-11: a bare subject is read/create/update/delete
  // only. Rules out the prefix rule letting `entity` restore or `session`
  // grant a capability.
  it("a bare subject never covers a gate verb; naming it does", async () => {
    expect(
      await denial(write({ permissions: ["entity"] }, { action: "restore" }))
    ).toContain("entity.knowledge.restore");
    const named = await write(
      { permissions: ["entity.*.restore"] },
      { action: "restore" }
    ).catch(() => ({}));
    expect(await denial(Promise.resolve(named))).toBeNull();
    expect(
      await denial(
        write(
          { permissions: ["session"] },
          { subjectType: "focus_session", action: "grant_capability", data: {} }
        )
      )
    ).toContain('"session.grant_capability"');
  });

  it("does NOT deny on the grant rung when the grant permits the write", async () => {
    const r = await write(
      { permissions: ["entity.knowledge.update"], workspaceIds: [WS] },
      {}
    ).catch(() => ({}));
    expect(await denial(Promise.resolve(r))).toBeNull();
  });

  // Founder decision 1 (2026-10-26): a status move is an ordinary update.
  // Rules out: the gate still requiring `transition` named; the fold dropping
  // grants minted naming the door; the fold reaching past update.
  it("a status move needs update on the kind, or the door named", async () => {
    const move = { action: "transition", data: { id: TASK } } as const;
    for (const permissions of [
      ["entity.task.update"],
      ["entity.task"],
      ["entity.task.transition"],
      ["entity.transition"],
    ]) {
      const r = await write({ permissions }, move).catch(() => ({}));
      expect(await denial(Promise.resolve(r)), permissions.join()).toBeNull();
    }
    for (const permissions of [
      ["entity.task.read"],
      ["entity.knowledge.update"],
    ])
      expect(await denial(write({ permissions }, move))).toContain(
        "entity.task.update"
      );
  });
});

// Intent actions (decision 2A, 2026-10-28): a capability run is checked on the
// INTENT it serves — `capability.<intent>.run` — named by the door from the
// verb it resolved, never by the caller. Rules out: the intent ignored (one
// intent's grant runs another), the workspace ignored, an intent grant
// opening the raw provider proxy (a run with no intent), and an existing
// `capability.run` grant no longer matching.
describe("a capability run is checked on its intent", () => {
  const run = (intent?: string, workspaceId: string = WS) => ({
    subjectType: "capability",
    action: "run",
    workspaceId,
    data: intent ? { intent } : {},
  });
  const keyOf = (permissions: string[]) =>
    grantOfScope({ permissions, workspaceIds: [WS] });

  it("names the intent as the request's qualifier", async () => {
    expect(await grantRequestForWrite(run("publish_post"))).toMatchObject({
      subject: "capability",
      qualifier: "publish_post",
      action: "run",
      workspaceId: WS,
    });
  });

  it("capability.<intent>.run permits that intent, in its workspaces only", async () => {
    const key = keyOf(["capability.publish_post.run"]);
    expect(await grantWriteDenial(run("publish_post"), key)).toBeNull();
    expect(await grantWriteDenial(run("send_message"), key)).toContain(
      '"capability.send_message.run"'
    );
    expect(
      await grantWriteDenial(run("publish_post", OTHER_WS), key)
    ).not.toBeNull();
    expect(await grantWriteDenial(run(), key)).toContain('"capability.run"');
  });

  it("only a run is qualified: a create's body intent is never the key", async () => {
    const key = keyOf(["capability.publish_post.create"]);
    expect(
      await grantWriteDenial({ ...run("publish_post"), action: "create" }, key)
    ).toContain('"capability.create"');
  });

  it("an existing capability.run grant still permits every run", async () => {
    const key = keyOf(["capability.run"]);
    for (const intent of ["publish_post", "send_message", undefined])
      expect(await grantWriteDenial(run(intent), key), intent).toBeNull();
  });
});

describe("round 2: a session's blocker release is a write of that session", () => {
  // The AI preset's link and session verbs: it may link and update sessions,
  // never delete a link (`@synap-core/types/grants` presets).
  const aiLike = grantOfScope({
    permissions: ["link.create", "session.create", "session.update"],
    workspaceIds: [WS],
  });
  const release = (namedWs: string | null | undefined) => ({
    subjectType: "link",
    action: "delete",
    workspaceId: WS,
    data: {},
    ...(namedWs !== undefined
      ? {
          namedPermission: {
            subject: "session",
            action: "update",
            workspaceId: namedWs,
          },
        }
      : {}),
  });

  it("without the session's write grant named, the agent key is refused link.delete (the round-2 refusal)", async () => {
    expect(await grantWriteDenial(release(undefined), aiLike)).toContain(
      '"link.delete"'
    );
  });

  it("with it named, session.update in the session's space permits the release", async () => {
    expect(await grantWriteDenial(release(WS), aiLike)).toBeNull();
  });

  it("but not in a space the key is not pinned to, nor for a key that may not update sessions", async () => {
    expect(await grantWriteDenial(release(OTHER_WS), aiLike)).not.toBeNull();
    const readOnly = grantOfScope({
      permissions: ["link.create", "session.read"],
      workspaceIds: [WS],
    });
    expect(await grantWriteDenial(release(WS), readOnly)).not.toBeNull();
  });
});

// Decision 15d8816a: a key limited to spaces never files a skill, an
// automation or a playbook, on ANY door. Review 8a3cf0d7: the capture plan
// refused them, but the direct tools (`synap_create_skill`, `_automation`,
// `_playbook` and their updates, Hub REST) pass the gate's rung 0, which let a
// fenced key whose grant names the act in its space through. Rules out: the
// refusal living in the plan only; a pinned `*` or a named pattern letting it
// through; the refusal reaching an unfenced key or another act.
describe("a key limited to spaces never files a skill, an automation or a playbook", () => {
  const SUBJECTS = ["skill", "automation", "playbook"] as const;
  const REFUSED =
    /^A key limited to spaces cannot file an? (skill|automation|playbook):/;
  const fenced = (permissions: string[]) =>
    grantOfScope({ permissions, workspaceIds: [WS] });

  const FILED = [
    ["skill", "create"],
    ["skill", "update"],
    ["automation", "create"],
    ["automation", "update"],
    ["playbook", "create"],
  ] as const;

  it("refuses the create, and the change of a skill or an automation, whatever the grant holds in its space", async () => {
    for (const [subjectType, action] of FILED)
      for (const permissions of [
        ["*"],
        [`${subjectType}`],
        [`${subjectType}.${action}`],
      ]) {
        const reason = await grantWriteDenial(
          { subjectType, action, workspaceId: WS },
          fenced(permissions)
        );
        expect(reason, `${subjectType}.${action} ${permissions}`).toMatch(
          REFUSED
        );
        expect(reason).toBe(FENCED_KEY_NEVER_FILES[subjectType]);
      }
  });

  it("refuses it at the write gate every direct door passes, never as a proposal", async () => {
    for (const subjectType of SUBJECTS) {
      const r = (await runWithGrant(fenced(["*"]), () =>
        checkPermissionOrPropose({
          userId: "human-1",
          workspaceId: WS,
          subjectType,
          action: "create",
          data: {},
        } as Parameters<typeof checkPermissionOrPropose>[0])
      )) as { denied?: boolean; reason?: string; proposalId?: string };
      expect(r.denied, subjectType).toBe(true);
      expect(r.reason).toMatch(REFUSED);
      expect(r.proposalId).toBeUndefined();
    }
  });

  // A pod app edits a step of a playbook in its own space with the
  // `playbook.update` the person gave it by name (site-crm, Content Studio).
  it("leaves a playbook's change to the grant: in its space with playbook.update, never beyond", async () => {
    const edit = { subjectType: "playbook", action: "update", workspaceId: WS };
    expect(
      await grantWriteDenial(edit, fenced(["playbook.update"]))
    ).toBeNull();
    expect(
      await grantWriteDenial(
        { ...edit, workspaceId: OTHER_WS },
        fenced(["playbook.update"])
      )
    ).toContain('"playbook.update"');
  });

  // The AI preset's shape: limited in what it may do, pinned to no space.
  // Founder, 17 Dec 2026: it holds these inside the pod (`ai-preset.tripwire`).
  it("leaves a key limited in what it may do but pinned to no space to the grant", async () => {
    const preset = grantOfScope({
      permissions: ["skill.create", "automation.update", "playbook.create"],
    });
    for (const [subjectType, action] of [
      ["skill", "create"],
      ["automation", "update"],
      ["playbook", "create"],
    ] as const)
      expect(
        await grantWriteDenial(
          { subjectType, action, workspaceId: WS },
          preset
        ),
        `${subjectType}.${action}`
      ).toBeNull();
  });

  it("leaves an unbounded key, and a fenced key's other acts, to the grant", async () => {
    const full = grantOfScope({ permissions: ["*"] });
    for (const subjectType of SUBJECTS)
      expect(
        await grantWriteDenial(
          { subjectType, action: "create", workspaceId: WS },
          full
        )
      ).toBeNull();
    expect(
      await grantWriteDenial(
        { subjectType: "playbook", action: "run", workspaceId: WS },
        fenced(["playbook.run"])
      )
    ).toBeNull();
    expect(
      await grantWriteDenial(
        {
          subjectType: "entity",
          action: "create",
          workspaceId: WS,
          data: { profileSlug: "task" },
        },
        fenced(["*"])
      )
    ).toBeNull();
  });
});

// The POD PLACE (decision 097415a5, plan 1f943464 §5): an app's writes may
// reach the rows in NO space through a scope pinned to `[NO_SPACE_ID]`, alone.
// Each row rules out one wrong outcome:
//  - a create the gate places in no space passes; one in a space the app was
//    not given (B) is refused (the pod place is no space);
//  - an UPDATE whose door names no space is checked where the row LIVES (its
//    stored space): a person stored in B is refused, though "no space" would
//    have matched the pod place (the stored-row fix; its control is the fix
//    reverted, `writeSpaceOf`);
//  - the pod place never makes a space nor installs a package, even when a
//    (hand-made) pod-place scope names the act: null there means "a new
//    space" (`namedPermissionPermits`);
//  - it never files a playbook (the fence holds: `fencedFilingDenial`).
describe("the pod place: writes in no space, never beyond", () => {
  const NIL = "00000000-0000-0000-0000-000000000000";
  const PERSON_PROFILE = randomUUID();
  const PERSON_IN_B = randomUUID();
  const PERSON_IN_POD = randomUUID();
  const PERSON = ["entity.person.create", "entity.person.update"];
  const app = (podPlace: readonly string[], inA: readonly string[]) => ({
    clientId: "app_pod_place",
    scopes: [
      { permissions: [...podPlace], workspaceIds: [NIL] },
      { permissions: [...inA], workspaceIds: [WS] },
    ],
  });
  const grant = app(PERSON, PERSON);

  beforeAll(async () => {
    await h.client!.query(
      `insert into profiles (id, slug) values ($1, 'person')`,
      [PERSON_PROFILE]
    );
    await h.client!.query(
      `insert into entities (id, type, profile_id, user_id, workspace_id)
       values ($1, 'person', $3, 'human-1', $4), ($2, 'person', $3, 'human-1', null)`,
      [PERSON_IN_B, PERSON_IN_POD, PERSON_PROFILE, OTHER_WS]
    );
  });

  const create = (workspaceId: string | null) => ({
    subjectType: "entity",
    action: "create",
    workspaceId,
    data: { profileSlug: "person" },
  });

  it("creates a person in no space; refused in a space it was not given", async () => {
    expect(await grantWriteDenial(create(null), grant)).toBeNull();
    expect(await grantWriteDenial(create(WS), grant)).toBeNull();
    expect(await grantWriteDenial(create(OTHER_WS), grant)).toContain(
      '"entity.person.create"'
    );
    // Control: without the pod-place scope, no space is no place it holds.
    expect(
      await grantWriteDenial(create(null), app([], PERSON))
    ).not.toBeNull();
  });

  it("an update whose door names no space is checked where the row lives", async () => {
    const update = (id: string, workspaceId?: string | null) => ({
      subjectType: "entity",
      action: "update",
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      data: { id },
    });
    // Stored in B: refused, whether the door left the space out or said null.
    expect((await grantRequestForWrite(update(PERSON_IN_B))).workspaceId).toBe(
      OTHER_WS
    );
    expect(await grantWriteDenial(update(PERSON_IN_B), grant)).toContain(
      '"entity.person.update"'
    );
    expect(
      await grantWriteDenial(update(PERSON_IN_B, null), grant)
    ).not.toBeNull();
    // Stored in no space: the pod place holds it.
    expect(await grantWriteDenial(update(PERSON_IN_POD), grant)).toBeNull();
    // A row it cannot find is unknown, never "no space".
    expect(await grantWriteDenial(update(randomUUID()), grant)).not.toBeNull();
  });

  it("never makes a space nor installs a package, even a pod-place scope naming it", async () => {
    const named = (subject: string, action: string) => ({
      subject,
      action,
      workspaceId: null,
    });
    // As stored, and as a hand-made scope that names the act (storage refuses
    // one, `GrantRepository.attachMany`): the pod place never holds it.
    for (const [subject, action] of [
      ["workspace", "create"],
      ["package", "install"],
    ] as const) {
      expect(namedPermissionPermits(grant, named(subject, action))).toBe(false);
      const forged = app([`${subject}.${action}`], []);
      expect(namedPermissionPermits(forged, named(subject, action))).toBe(
        false
      );
    }
  });

  it("never files a playbook in no space", async () => {
    const playbook = {
      subjectType: "playbook",
      action: "create",
      workspaceId: null,
    };
    expect(await grantWriteDenial(playbook, grant)).not.toBeNull();
    expect(await grantWriteDenial(playbook, app(["playbook.create"], []))).toBe(
      FENCED_KEY_NEVER_FILES.playbook
    );
  });
});
