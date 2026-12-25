/**
 * What a person's roles answer, read from the stored rows, against what the
 * fixed table said before: every role × every governed act on a record, for a
 * person, for an agent acting for them, and for what runs by itself. The
 * answers may only differ where somebody changed one.
 */
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  GOVERNED_WRITE_DOORS,
  requiredPermissionFor,
} from "@synap/governance-policy";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import * as schema from "../schema/index.js";
import { pgliteSchemaDdl } from "../../../api/src/__tests__/pglite-ddl.js";
import {
  agentRoleCap,
  hasRolePermission,
  verifyPermission,
  type UserRole,
} from "./permissions.js";
import { SEAT_ACTS, seatActOf, type SeatAct } from "./role-answers.js";

const SPACE = randomUUID();
const POD = randomUUID();
const pg = new PGlite();
const statements: string[] = [];
const db = drizzle(pg, {
  schema,
  logger: { logQuery: (text) => void statements.push(text) },
});
const q = (sql: string, p: unknown[] = []) => pg.query(sql, p);

const ROLES: UserRole[] = ["owner", "admin", "editor", "viewer"];
type InPod = "owner" | "admin" | "member" | null;

/** Somebody with a seat in the space and a place in the pod, or without. */
async function person(space: UserRole | null, inPod: InPod): Promise<string> {
  const id = randomUUID();
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    id,
    `${id}@x.test`,
  ]);
  if (space)
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, id, space]
    );
  if (inPod)
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, $3)`,
      [randomUUID(), id, inPod]
    );
  if (inPod === "owner" || inPod === "admin")
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), POD, id, inPod]
    );
  return id;
}
const answersOf = (role: string, answers: Record<string, string>) =>
  q(
    `update grant_roles set answers = answers || $2::jsonb where held_as = $1`,
    [role, JSON.stringify(answers)]
  );
const ask = (userId: string, act: SeatAct, asAgent = false) =>
  verifyPermission({
    db,
    userId,
    workspace: { id: SPACE },
    requiredPermission: "write",
    act,
    asAgent,
  });

let ddl: string;
beforeAll(() => {
  ddl = pgliteSchemaDdl([
    schema.users,
    schema.apiKeys,
    schema.workspaces,
    schema.workspaceMembers,
    schema.podMembers,
    schema.grantRoles,
  ]);
});
beforeEach(async () => {
  await pg.exec(`drop schema public cascade; create schema public;`);
  await pg.exec(ddl);
  for (const [id, slug] of [
    [SPACE, null],
    [POD, POD_ADMIN_SYSTEM_SLUG],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Space', 'o', $2, '{}')`,
      [id, slug]
    );
}, 60_000);

/**
 * Every governed write on a record: through the gate, or (a capture, an
 * import, a merge) filed by its own door.
 */
const WRITES = Object.keys(GOVERNED_WRITE_DOORS)
  .filter((key) => /^(entity|facet)\//.test(key))
  .map((key) => {
    const [subjectType, action] = key.split("/") as [string, string];
    return { key, subjectType, action };
  });

describe("nobody's rights move", () => {
  it("each governed write on a record is a seat's act, but deleting for good", () => {
    const unanswered = WRITES.filter((w) => !seatActOf(w)).map((w) => w.key);
    expect(unanswered).toEqual(["entity/purge"]);
    expect(
      seatActOf({
        subjectType: "entity",
        action: "update",
        data: { toWorkspaceId: SPACE },
      })
    ).toBe("record.move");
    expect(seatActOf({ subjectType: "document", action: "update" })).toBeNull();
  });

  it.each(
    ROLES.flatMap((role) =>
      (["owner", "admin", "member", null] as InPod[]).map(
        (inPod) => [role, inPod] as const
      )
    )
  )("%s in the space, %s in the pod", async (role, inPod) => {
    const userId = await person(role, inPod);
    for (const write of WRITES) {
      const act = seatActOf(write);
      if (!act) continue;
      const needs = requiredPermissionFor(write.action);
      // A person, and what runs by itself in their name.
      const own = await ask(userId, act);
      expect(own.allowed, write.key).toBe(hasRolePermission(role, needs));
      expect(own.answer, write.key).not.toBe("never");
      expect(own.role).toBe(role);
      // Their agent, never more than an editor.
      const agents = await ask(userId, act, true);
      expect(agents.allowed, `agent ${write.key}`).toBe(
        hasRolePermission(agentRoleCap(role), needs)
      );
    }
  });

  it.each(["owner", "admin", "member", null] as InPod[])(
    "no seat in the space, %s in the pod: not a member, as before",
    async (inPod) => {
      const userId = await person(null, inPod);
      for (const act of SEAT_ACTS)
        expect(await ask(userId, act)).toMatchObject({
          allowed: false,
          reason: "User is not a member of this workspace",
        });
    }
  );
});

describe("a changed answer", () => {
  it("of the pod's Teammate holds in every space, also for who runs one; not for somebody outside the pod", async () => {
    await answersOf("pod:teammate", { "record.delete": "asks_first" });
    const [runsIt, guest, admin] = [
      await person("owner", "member"),
      await person("owner", null),
      await person("owner", "admin"),
    ];
    expect((await ask(runsIt, "record.delete")).answer).toBe("asks_first");
    expect((await ask(runsIt, "record.change")).answer).toBe("goes_ahead");
    expect((await ask(guest, "record.delete")).answer).toBe("goes_ahead");
    expect((await ask(admin, "record.delete")).answer).toBe("goes_ahead");
  });

  it("of the person's role in the pod holds for their agent, asked as itself or through them", async () => {
    const userId = await person("editor", "member");
    const agentId = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, 'agent@x.test', 'agent', $2)`,
      [agentId, userId]
    );
    expect((await ask(agentId, "record.change")).answer).toBe("goes_ahead");
    await answersOf("pod:teammate", { "record.change": "asks_first" });
    expect((await ask(agentId, "record.change")).answer).toBe("asks_first");
    expect((await ask(userId, "record.change", true)).answer).toBe(
      "asks_first"
    );
  });

  it("a project does not go with a named act", async () => {
    const userId = await person("editor", "member");
    await expect(
      verifyPermission({
        db,
        userId,
        workspace: { id: SPACE },
        project: { ids: [randomUUID()] },
        requiredPermission: "write",
        act: "record.change",
      })
    ).rejects.toThrow(/do not go together/);
  });

  it("the stricter of the two holds, and never is never", async () => {
    await answersOf("pod:teammate", { "record.change": "goes_ahead" });
    await answersOf("space:editor", { "record.change": "never" });
    const userId = await person("editor", "member");
    expect(await ask(userId, "record.change")).toMatchObject({
      allowed: false,
      answer: "never",
    });
  });
});

describe("when the answers cannot be read", () => {
  it("a missing built-in row refuses, and never falls back", async () => {
    await q(`delete from grant_roles where held_as = 'space:editor'`);
    const [editor, owner] = [
      await person("editor", null),
      await person("owner", null),
    ];
    await expect(ask(editor, "record.change")).rejects.toThrow(
      /"space:editor" may do could not be read/
    );
    // An owner's answers are fixed: a pod cannot be locked this way.
    expect((await ask(owner, "record.delete")).allowed).toBe(true);
  });

  it("an answer that is no answer allows nothing", async () => {
    await answersOf("space:editor", { "record.change": "perhaps" });
    const userId = await person("editor", null);
    expect((await ask(userId, "record.change")).answer).toBe("never");
  });
});

it("asks the database once, as the fixed table did", async () => {
  const userId = await person("editor", "member");
  await ask(userId, "record.change");
  const count = async (run: () => Promise<unknown>) => {
    statements.length = 0;
    await run();
    return statements.length;
  };
  const before = await count(() =>
    verifyPermission({
      db,
      userId,
      workspace: { id: SPACE },
      requiredPermission: "write",
    })
  );
  expect(await count(() => ask(userId, "record.change"))).toBe(before);
});
