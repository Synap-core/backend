/**
 * A PERMISSION QUESTION FILES ITS OWN ACCESS REQUEST, and Allow closes the
 * questions that waited on it (plan 54c5b2d0 section 2, option A), through
 * the REAL services and router on PGlite (same stubs as
 * `routers/access-requests.pglite.test.ts`).
 *
 * Negative control: make `fileRequestForPermissionQuestions` return
 * undefined, or drop `closeQuestionsAllowedBy` from the router's
 * `onAllowed`, and the matching rows go red. The last block and "a question
 * that names another permission..." go red when what a question asked, what
 * the key holds, or which key asked stops being checked.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
  /** What each session's room was told. */
  lines: [] as { sessionId: string; line: string }[],
  /** The agent-limit governance check's answer (granted by default). */
  limitVerdict: "granted" as "granted" | "propose" | "deny",
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    EventRepository: class {
      async append() {
        return undefined;
      }
    },
  };
});

vi.mock("../playbooks/stage-child.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  roomLine: async (s: { id: string }, line: string) => {
    h.lines.push({ sessionId: s.id, line });
    return null;
  },
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (id: string) => h.admins.has(id),
  getPodAdminRole: async (id: string) => (h.admins.has(id) ? "admin" : null),
}));
const LIMIT_PROPOSAL = "00000000-0000-4000-8000-00000000aaaa";
const isLimitCheck = (o: { subjectType?: string; action?: string }) =>
  o.subjectType === "agent" && o.action === "updateCapabilities";
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (o: {
    subjectType?: string;
    action?: string;
  }) =>
    !isLimitCheck(o) || h.limitVerdict === "granted"
      ? { granted: true }
      : h.limitVerdict === "propose"
        ? { granted: false, proposalId: LIMIT_PROPOSAL }
        : { denied: true, reason: "Only a pod admin changes a limit." },
  previewPermissionDecision: async (o: {
    subjectType?: string;
    action?: string;
  }) =>
    !isLimitCheck(o) || h.limitVerdict === "granted"
      ? { decision: "execute" }
      : h.limitVerdict === "propose"
        ? { decision: "propose" }
        : { decision: "deny", reason: "Only a pod admin changes a limit." },
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  GrantRepository,
  runWithCallingKey,
  runWithNamedSession,
} from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { askAllowedRoomLine } from "@synap-core/types/ask";
import { accessRouter } from "../../routers/access.js";
import { noteAccessRefusal, resetRefusalWindow } from "./refusals.js";
import { readFileAskContext } from "../focus-sessions/file-ask-context.js";
import {
  accessRequestFoldedInto,
  fileAskList,
  mergedIntoAccessRequestBeforeFiling,
  mergedIntoAccessRequestMessage,
} from "../focus-sessions/file-ask-list.js";
import { projectOwedSlots } from "../focus-sessions/owed-outputs.js";
import { FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE } from "../focus-sessions/lifecycle-events.js";
import { oweSlotsAsked } from "../focus-sessions/slot-asked-event.js";
import {
  addOutputWireSchema,
  expectedOutputWireSchema,
  slotBlockerKeyWireSchema,
} from "../focus-sessions/update-session.js";
import {
  mergeOutcomesForStart,
  outcomeDeclarationsSchema,
} from "../focus-sessions/outcome-declarations.js";
import { FENCED_RAW_VERB_PERMISSIONS } from "../../access/grant-door-fence.js";
import {
  grantVocabulary,
  isGrantablePermission,
} from "../key-request-permissions.js";

const OWNER = "owner-p3";

const repo = () =>
  new GrantRepository(h.db as ConstructorParameters<typeof GrantRepository>[0]);

async function addUser(
  id: string,
  fields: {
    userType?: string;
    agentType?: string | null;
    hostUserId?: string | null;
    createdBy?: string | null;
    name?: string;
  } = {}
) {
  await h.client!.query(
    `insert into users (id, email, name, user_type, agent_type, host_user_id,
       created_by_user_id, agent_metadata)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      `${id}@pod.test`,
      fields.name ?? id,
      fields.userType ?? "human",
      fields.agentType ?? null,
      fields.hostUserId ?? null,
      fields.createdBy ?? null,
      JSON.stringify({ capabilities: ["entity.create"] }),
    ]
  );
}

async function addKey(userId: string, name: string, linked = OWNER) {
  const id = randomUUID();
  await h.client!.query(
    `insert into api_keys
       (id, user_id, linked_user_id, key_name, key_prefix, key_hash, key_type,
        scope, is_active, usage_count, created_at)
     values ($1, $2, $3, $4, 'synap_user_', $5, 'user_pat',
        '{hub-protocol.read,hub-protocol.write}', true, 0, now())`,
    [id, userId, linked, name, `hash-${id}`]
  );
  return id;
}

async function grant(keyId: string, principal: string, permissions: string[]) {
  await repo().attach({
    apiKeyId: keyId,
    principalUserId: principal,
    onBehalfOf: OWNER,
    permissions,
    workspaceIds: null,
    expiresAt: null,
    createdBy: OWNER,
    clientId: null,
  });
}

async function openRequests(keyId: string) {
  return (
    await h.client!.query<{ id: string; permissions: string[] }>(
      `select id, permissions from access_requests
       where api_key_id = $1 and status = 'open'`,
      [keyId]
    )
  ).rows;
}

/** A fresh Mac (computer) hosting claude-code, both owned by OWNER. */
async function world() {
  const mac = `mac-${randomUUID()}`;
  const agent = `agent-${randomUUID()}`;
  await addUser(mac, {
    userType: "agent",
    agentType: "machine",
    createdBy: OWNER,
    name: "Mac",
  });
  await addUser(agent, {
    userType: "agent",
    agentType: "claude-code",
    hostUserId: mac,
    createdBy: OWNER,
    name: "claude-code",
  });
  const macKey = await addKey(mac, "Mac worker");
  const agentKey = await addKey(agent, "claude-code@Mac");
  await grant(macKey, mac, ["entity.read", "entity.create"]);
  await grant(agentKey, agent, ["entity.read", "entity.create"]);
  const device = randomUUID();
  await h.client!.query(
    `insert into devices (id, owner_user_id, belongs_to, kind, name,
       principal_user_id, connection, capability_reports, labels)
     values ($1, $2, 'person', 'computer', 'Mac', $3, '{"mode":"manual"}',
       '{}', '{}')`,
    [device, OWNER, mac]
  );
  return { mac, agent, macKey, agentKey, device };
}

const permissionQuestion = (
  extra: Partial<ExpectedOutput> = {}
): ExpectedOutput =>
  ({
    kind: "decision",
    label: "Look at the health page for me",
    owner: "human",
    blockedReason: "permission",
    blockerKey: "health.read",
    why: "The key cannot read health.",
    ask: {
      mode: "choose",
      options: [{ label: "Allow health.read" }, { label: "Skip it" }],
    },
    ...extra,
  }) as ExpectedOutput;

const owedCards = (slots: ExpectedOutput[]) =>
  projectOwedSlots({
    id: "s1",
    goal: "g",
    status: "active",
    workspaceId: null,
    projectId: null,
    expectedOutputs: slots,
  } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index if not exists access_requests_open_key_uidx
       on access_requests (api_key_id) where status = 'open';
     create unique index if not exists access_refusals_key_set_uidx
       on access_refusals (api_key_id, permissions_key);`
  );
  await addUser(OWNER);
});

beforeEach(() => {
  resetRefusalWindow();
  h.limitVerdict = "granted";
});

async function sessionWith(slots: ExpectedOutput[]): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into focus_sessions (id, user_id, expected_outputs) values ($1, $2, $3::jsonb)`,
    [id, OWNER, JSON.stringify(slots)]
  );
  return id;
}

/** The `slot_asked` fact the asking agent's write leaves (no key = an old one). */
async function askedBy(
  agentUserId: string,
  sessionId: string,
  label: string,
  apiKeyId?: string
) {
  await h.client!.query(
    `insert into events (id, timestamp, type, subject_id, subject_type, data)
     values ($1, now(), $2, $3, 'focus_session', $4::jsonb)`,
    [
      randomUUID(),
      FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE,
      sessionId,
      JSON.stringify({
        sessionId,
        expectedLabel: label,
        blockedReason: "permission",
        askedByAgentUserId: agentUserId,
        ...(apiKeyId ? { askedByApiKeyId: apiKeyId } : {}),
      }),
    ]
  );
}

const read = (keyId: string, sessionId: string, slots: ExpectedOutput[]) =>
  runWithCallingKey(keyId, () =>
    readFileAskContext({ userId: OWNER, sessionId, slots })
  );

async function slotsOf(sessionId: string): Promise<ExpectedOutput[]> {
  const [row] = (
    await h.client!.query<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows;
  return row!.expected_outputs;
}

/**
 * Every permission the pod's doors check by name, read from their SOURCE: the
 * fence's door constructors (`NARROWED`, `READS`, `PERSON`), the `permits`
 * calls and the `missing: [...]` a refusal names.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const DIRS = ["access", "routers/hub-protocol/rest", "routers/mcp/tools"];

function permissionsCheckedByName(): string[] {
  const found = new Set<string>();
  for (const dir of DIRS)
    for (const file of readdirSync(join(SRC, dir))) {
      if (!file.endsWith(".ts") || file.includes(".test.")) continue;
      const src = readFileSync(join(SRC, dir, file), "utf8").replace(
        /^\s*(?:\/\/|\/?\*).*$/gm,
        ""
      );
      for (const m of src.matchAll(
        /\bNARROWED\(\s*"(\w+)",\s*(?:\[[^\]]*\]|\w+)(?:,\s*"(\w+)")?/g
      ))
        found.add(`${m[1]}.${m[2] ?? "read"}`);
      for (const m of src.matchAll(/\bPERSON\(\s*"(\w+)"/g))
        found.add(`${m[1]}.read`);
      for (const m of src.matchAll(/\bREADS\(([^)]*)\)/g))
        for (const s of m[1]!.matchAll(/"(\w+)"/g)) found.add(`${s[1]}.read`);
      for (const m of src.matchAll(
        /\bpermits\(\w+,\s*\{\s*subject: "(\w+)",\s*action: "(\w+)"/g
      ))
        found.add(`${m[1]}.${m[2]}`);
      for (const m of src.matchAll(/\bmissing: \["([\w.]+)"\]/g))
        found.add(m[1]!);
    }
  return [...found].sort();
}

describe("a permission question files its own request (step 1)", () => {
  it("an unrefused key + a structured permission files ONE request and the question joins it", async () => {
    const w = await world();
    const q = permissionQuestion();
    const ctx = await read(w.agentKey, await sessionWith([]), [q]);
    const [open] = await openRequests(w.agentKey);
    expect(open?.permissions).toEqual(["health.read"]);
    expect(ctx.openAccessRequestId).toBe(open!.id);
    const after = fileAskList([], [q], {
      door: "output_mutations",
      context: ctx,
    });
    expect(accessRequestFoldedInto(after[0])).toBe(open!.id);
    // Reachability: the person's one card is the request, not the question.
    expect(owedCards(after)).toEqual([]);
  });

  it("through the wire: every slot door takes a permission name, and the parsed outcome files its request", async () => {
    const w = await world();
    const wire = JSON.parse(JSON.stringify(permissionQuestion()));
    expect(expectedOutputWireSchema.parse(wire).blockerKey).toBe("health.read");
    expect(addOutputWireSchema.parse(wire).blockerKey).toBe("health.read");
    const { expectedOutputs } = mergeOutcomesForStart({
      outcomes: outcomeDeclarationsSchema.parse([wire]),
    });
    const ctx = await read(w.agentKey, await sessionWith([]), expectedOutputs!);
    const [open] = await openRequests(w.agentKey);
    expect(open?.permissions).toEqual(["health.read"]);
    expect(ctx.openAccessRequestId).toBe(open!.id);
  });

  it("the wire takes every permission the pod grants, and no malformed name", () => {
    const names = [
      ...Object.values(FENCED_RAW_VERB_PERMISSIONS),
      ...permissionsCheckedByName(),
      ...[...grantVocabulary()].flatMap(([subject, verbs]) =>
        ["read", ...verbs].map((verb) => `${subject}.${verb}`)
      ),
      "entity.*.update",
      "entity.public-contract.read",
      "not_connected",
    ];
    expect(
      names.filter((n) => !slotBlockerKeyWireSchema.safeParse(n).success)
    ).toEqual([]);
    for (const bad of ["*", "health.", "Health.read", "a.b.c.d", "no token"])
      expect(slotBlockerKeyWireSchema.safeParse(bad).success).toBe(false);
  });

  it("every permission a door's source checks by name is one a question may name", async () => {
    // Read from the SOURCE, never from the list under test.
    const checked = permissionsCheckedByName();
    expect(checked).toEqual(
      expect.arrayContaining(["chat.stream", "package.install", "agent.read"])
    );
    expect(checked.filter((p) => !isGrantablePermission(p))).toEqual([]);
    const w = await world();
    await read(w.agentKey, await sessionWith([]), [
      permissionQuestion({ blockerKey: "chat.stream" }),
    ]);
    expect((await openRequests(w.agentKey))[0]?.permissions).toEqual([
      "chat.stream",
    ]);
  });

  it("an ordinary blocker name, a bare subject or a typo is no permission: nothing filed, the question stays the person's card", async () => {
    const w = await world();
    const session = await sessionWith([]);
    for (const blockerKey of [
      "no_token",
      "not_connected",
      "entity",
      "health",
      "entity.note",
      "entitty.read",
    ]) {
      const q = permissionQuestion({ blockerKey });
      const ctx = await read(w.agentKey, session, [q]);
      expect(ctx.openAccessRequestId, blockerKey).toBeUndefined();
      expect(
        owedCards(
          fileAskList([], [q], { door: "output_mutations", context: ctx })
        )
      ).toHaveLength(1);
    }
    expect(await openRequests(w.agentKey)).toEqual([]);
  });

  it("the agent's reply is true when the question filed the request: no refusal, no promised re-run", async () => {
    const w = await world();
    const q = permissionQuestion();
    const ctx = await read(w.agentKey, await sessionWith([]), [q]);
    const [merged] = mergedIntoAccessRequestBeforeFiling(
      [],
      fileAskList([], [q], { door: "output_mutations", context: ctx })
    );
    const said = mergedIntoAccessRequestMessage(merged!);
    expect(said).toContain(ctx.openAccessRequestId);
    expect(said).not.toContain("session was refused");
    expect(said).not.toContain("If this is an automation's run");
    expect(said).toContain("Only an automation whose run was refused");
  });

  it("a second question for the same key joins that request, never a second one", async () => {
    const w = await world();
    const first = await read(w.agentKey, await sessionWith([]), [
      permissionQuestion(),
    ]);
    const second = await read(w.agentKey, await sessionWith([]), [
      permissionQuestion({ label: "Another look", blockerKey: "agent.read" }),
    ]);
    const rows = await openRequests(w.agentKey);
    expect(rows).toHaveLength(1);
    expect([...rows[0]!.permissions].sort()).toEqual([
      "agent.read",
      "health.read",
    ]);
    expect(second.openAccessRequestId).toBe(first.openAccessRequestId);
  });

  it("files nothing for a prose-only question, an invalid or full-access name, or a permission the key already holds", async () => {
    const w = await world();
    const session = await sessionWith([]);
    for (const q of [
      permissionQuestion({ blockerKey: undefined }),
      permissionQuestion({ blockerKey: "needs the health page" }),
      permissionQuestion({ blockerKey: "*" }),
      // `entity.read` is held: nothing to grant (the refusal was about where).
      permissionQuestion({ blockerKey: "entity.read" }),
    ]) {
      const ctx = await read(w.agentKey, session, [q]);
      expect(ctx.openAccessRequestId).toBeUndefined();
      expect(
        owedCards(
          fileAskList([], [q], { door: "output_mutations", context: ctx })
        )
      ).toHaveLength(1);
    }
    expect(await openRequests(w.agentKey)).toEqual([]);
  });

  it("leaves a question with real choices alone", async () => {
    const w = await world();
    const q = permissionQuestion({
      ask: {
        mode: "choose",
        options: [
          { label: "Allow health.read" },
          { label: "Use the summary instead" },
          { label: "Skip it" },
        ],
      },
    } as never);
    const ctx = await read(w.agentKey, await sessionWith([]), [q]);
    expect(ctx.openAccessRequestId).toBeUndefined();
    expect(await openRequests(w.agentKey)).toEqual([]);
  });

  it("files nothing when no key asks (a person in the app)", async () => {
    const w = await world();
    const ctx = await readFileAskContext({
      userId: OWNER,
      sessionId: await sessionWith([]),
      slots: [permissionQuestion()],
    });
    expect(ctx.openAccessRequestId).toBeUndefined();
    expect(await openRequests(w.agentKey)).toEqual([]);
  });
});

const refuse = (keyId: string, sessionId: string, permissions: string[]) =>
  runWithNamedSession(sessionId, () =>
    noteAccessRefusal({ keyId, permissions, door: "a_door" })
  );

describe("a question joins only a request that asks what it names", () => {
  it("a question that names another permission than the session was refused gets it asked; one with choices stays a card", async () => {
    const w = await world();
    const s = await sessionWith([]);
    await refuse(w.agentKey, s, ["document.update"]);
    const [open] = await openRequests(w.agentKey);
    expect(open!.permissions).toEqual(["document.update"]);

    // Real choices: nothing filed, and never folded into the other request.
    const choices = await read(w.agentKey, s, [
      permissionQuestion({
        ask: {
          mode: "choose",
          options: [{ label: "a" }, { label: "b" }, { label: "c" }],
        },
      } as never),
    ]);
    expect(choices.openAccessRequestId).toBeUndefined();
    // No name: it is about what this session was refused.
    const unnamed = await read(w.agentKey, s, [
      permissionQuestion({ blockerKey: undefined }),
    ]);
    expect(unnamed.openAccessRequestId).toBe(open!.id);
    expect((await openRequests(w.agentKey))[0]!.permissions).toEqual([
      "document.update",
    ]);

    const ctx = await read(w.agentKey, s, [permissionQuestion()]);
    const rows = await openRequests(w.agentKey);
    expect(rows).toHaveLength(1);
    expect([...rows[0]!.permissions].sort()).toEqual([
      "document.update",
      "health.read",
    ]);
    expect(ctx.openAccessRequestId).toBe(rows[0]!.id);
  });

  it("refusal first: a question on something that is no permission never joins the refusal's request", async () => {
    const w = await world();
    const s = await sessionWith([]);
    await refuse(w.agentKey, s, ["agent.read"]);
    for (const blockerKey of ["repo_access", "*"]) {
      const q = permissionQuestion({ label: "GitHub repo access", blockerKey });
      const ctx = await read(w.agentKey, s, [q]);
      expect(ctx.openAccessRequestId, blockerKey).toBeUndefined();
      expect(
        owedCards(
          fileAskList([], [q], { door: "output_mutations", context: ctx })
        )
      ).toHaveLength(1);
    }
    expect((await openRequests(w.agentKey))[0]!.permissions).toEqual([
      "agent.read",
    ]);
  });

  it("a permission in its short spelling is a name too: never taken for the session's refusal", async () => {
    const w = await world();
    const s = await sessionWith([]);
    await refuse(w.agentKey, s, ["document.update"]);
    const ctx = await read(w.agentKey, s, [
      permissionQuestion({ blockerKey: "entity.update" }),
    ]);
    const [open] = await openRequests(w.agentKey);
    expect([...open!.permissions].sort()).toEqual([
      "document.update",
      "entity.*.update",
    ]);
    expect(ctx.openAccessRequestId).toBe(open!.id);
  });

  it("a question on a permission the key holds never rides along with another one", async () => {
    const w = await world();
    await grant(w.macKey, w.mac, ["agent.read"]);
    await grant(w.agentKey, w.agent, ["agent.read"]);
    const ctx = await read(w.agentKey, await sessionWith([]), [
      permissionQuestion(),
      permissionQuestion({ label: "Read it there", blockerKey: "agent.read" }),
    ]);
    expect(ctx.openAccessRequestId).toBeUndefined();
    expect(await openRequests(w.agentKey)).toEqual([]);
  });
});

describe("Allow closes the questions that waited on it (step 2)", () => {
  // The health permission has the pod-admin role as its floor (decider.ts): only an
  // admin allows it, so the person allowing in this suite is one.
  beforeAll(() => {
    h.admins.add(OWNER);
  });

  // A hosted agent's key never holds more than its computer's (the clip).
  // Attaching REPLACES the key's grants: name what the computer held before.
  const holdsHealth = (w: { macKey: string; mac: string }) =>
    grant(w.macKey, w.mac, ["entity.read", "entity.create", "health.read"]);

  const allow = async (
    id: string,
    levels?: Record<string, string>,
    by: string = OWNER
  ) => {
    const { requests } = accessRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: by,
      session: { identity: { id: by } },
    } as never);
    const read = await requests.get({ id });
    return requests.allow({
      id,
      shown: {
        permissions: read.lines.map((l) => l.permission),
        computer: [...(read.preview?.ceilingRaise?.permissions ?? [])],
      },
      ...(levels ? { levels: levels as never } : {}),
    });
  };

  it("closes the key's open question for that permission, with a receipt; not another permission, another key, or a question with choices", async () => {
    const w = await world();
    await holdsHealth(w);
    const other = await world();
    const mine = permissionQuestion();
    const otherPermission = permissionQuestion({
      label: "Read the agents",
      blockerKey: "agent.read",
    });
    const withChoices = permissionQuestion({
      label: "Which way for health?",
      ask: {
        mode: "choose",
        options: [{ label: "a" }, { label: "b" }, { label: "c" }],
      },
    } as never);
    const s = await sessionWith([mine, otherPermission, withChoices]);
    for (const q of [mine, otherPermission, withChoices])
      await askedBy(w.agent, s, q.label, w.agentKey);
    // Another key's agent asked the same permission in its own session.
    const foreign = await sessionWith([permissionQuestion()]);
    await askedBy(other.agent, foreign, mine.label, other.agentKey);
    // The request that asks only `health.read`.
    await read(w.agentKey, await sessionWith([]), [mine]);
    const [open] = await openRequests(w.agentKey);
    expect(open!.permissions).toEqual(["health.read"]);

    await allow(open!.id);

    const slots = await slotsOf(s);
    expect(slots.find((x) => x.label === mine.label)).toMatchObject({
      retiredReason: "resolved",
      resolvedBy: { ref: `access_request:${open!.id}`, to: "allowed" },
    });
    expect(
      slots.find((x) => x.label === otherPermission.label)?.retiredAt
    ).toBeUndefined();
    expect(
      slots.find((x) => x.label === withChoices.label)?.retiredAt
    ).toBeUndefined();
    expect((await slotsOf(foreign))[0]?.retiredAt).toBeUndefined();
  });

  it("leaves open a question that names no permission, posed where the key was refused nothing", async () => {
    const w = await world();
    await holdsHealth(w);
    const unnamed = permissionQuestion({ blockerKey: undefined });
    const s = await sessionWith([unnamed]);
    await askedBy(w.agent, s, unnamed.label, w.agentKey);
    await read(w.agentKey, await sessionWith([]), [permissionQuestion()]);
    const [open] = await openRequests(w.agentKey);
    await allow(open!.id);
    expect((await slotsOf(s))[0]?.retiredAt).toBeUndefined();
  });

  it("an Allow its computer's limit would cut back is refused, so the question stays", async () => {
    const w = await world();
    const q = permissionQuestion();
    const s = await sessionWith([q]);
    await askedBy(w.agent, s, q.label, w.agentKey);
    await read(w.agentKey, await sessionWith([]), [q]);
    const [open] = await openRequests(w.agentKey);
    // Refused, not "allowed" and then cut back: the request stays open too.
    await expect(allow(open!.id)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect((await openRequests(w.agentKey)).map((r) => r.id)).toEqual([
      open!.id,
    ]);
    expect((await slotsOf(s))[0]?.retiredAt).toBeUndefined();
  });

  it("Allow less: closes only what the key now holds", async () => {
    const w = await world();
    await grant(w.macKey, w.mac, ["agent.read"]);
    const got = permissionQuestion({
      label: "Read the agents",
      blockerKey: "agent.read",
    });
    const notGot = permissionQuestion({
      label: "Update the page",
      blockerKey: "document.update",
    });
    const s = await sessionWith([got, notGot]);
    for (const q of [got, notGot])
      await askedBy(w.agent, s, q.label, w.agentKey);
    // No name, in a session refused both: one of them is still refused.
    const unnamed = await sessionWith([
      permissionQuestion({ blockerKey: undefined }),
    ]);
    await refuse(w.agentKey, unnamed, ["agent.read"]);
    await refuse(w.agentKey, unnamed, ["document.update"]);
    const [open] = await openRequests(w.agentKey);
    expect([...open!.permissions].sort()).toEqual([
      "agent.read",
      "document.update",
    ]);

    await allow(open!.id, { agents: "see" });

    const slots = await slotsOf(s);
    expect(slots.find((x) => x.label === got.label)).toMatchObject({
      retiredReason: "resolved",
    });
    expect(
      slots.find((x) => x.label === notGot.label)?.retiredAt
    ).toBeUndefined();
    expect((await slotsOf(unnamed))[0]?.retiredAt).toBeUndefined();
  });

  it("question first: a later refusal's Allow never closes a question on something that is no permission", async () => {
    const w = await world();
    await grant(w.macKey, w.mac, [
      "entity.read",
      "entity.create",
      "agent.read",
    ]);
    const repo = permissionQuestion({
      label: "GitHub repo access",
      blockerKey: "repo_access",
    });
    const unnamed = permissionQuestion({
      label: "Let me see the agents",
      blockerKey: undefined,
    });
    const s = await sessionWith([repo, unnamed]);
    for (const q of [repo, unnamed])
      await askedBy(w.agent, s, q.label, w.agentKey);
    await refuse(w.agentKey, s, ["agent.read"]);
    const [open] = await openRequests(w.agentKey);

    await allow(open!.id);

    const slots = await slotsOf(s);
    expect(
      slots.find((x) => x.label === repo.label)?.retiredAt
    ).toBeUndefined();
    // The Allow did land: the question about that refusal closed.
    expect(slots.find((x) => x.label === unnamed.label)).toMatchObject({
      retiredReason: "resolved",
    });
  });

  it("an unnamed question stays when its refusal was seen again in a later session", async () => {
    const w = await world();
    await grant(w.macKey, w.mac, ["agent.read"]);
    const s = await sessionWith([
      permissionQuestion({ blockerKey: undefined }),
    ]);
    await refuse(w.agentKey, s, ["document.update"]);
    await refuse(w.agentKey, s, ["agent.read"]);
    // The same refusal elsewhere: its row now names that session, not `s`.
    resetRefusalWindow();
    await refuse(w.agentKey, await sessionWith([]), ["document.update"]);
    const [open] = await openRequests(w.agentKey);

    await allow(open!.id, { agents: "see" });

    expect((await slotsOf(s))[0]?.retiredAt).toBeUndefined();
  });

  it("an admin allows a member's agent: the member's room never says they allowed it", async () => {
    const ADMIN = "admin-p3";
    await addUser(ADMIN);
    h.admins.add(ADMIN);
    h.admins.delete(OWNER);
    try {
      const w = await world();
      await holdsHealth(w);
      const q = permissionQuestion();
      const s = await sessionWith([q]);
      await h.client!.query(
        `update focus_sessions set channel_id = $2 where id = $1`,
        [s, randomUUID()]
      );
      await askedBy(w.agent, s, q.label, w.agentKey);
      await read(w.agentKey, await sessionWith([]), [q]);
      const [open] = await openRequests(w.agentKey);

      await allow(open!.id, undefined, ADMIN);

      expect((await slotsOf(s))[0]).toMatchObject({
        retiredReason: "resolved",
      });
      const told = h.lines.filter((l) => l.sessionId === s);
      expect(told.map((l) => l.line).join()).toContain(q.label);
      for (const { line } of told) expect(line).not.toMatch(/\byou\b/i);
      const fr = askAllowedRoomLine(q.label, "x", { locale: "fr" });
      expect(fr).not.toMatch(/\bvous\b/i);
    } finally {
      h.admins.add(OWNER);
    }
  });

  it("the same agent's other key: its question stays, and so does one whose key is not on file", async () => {
    const w = await world();
    await holdsHealth(w);
    const keyB = await addKey(w.agent, "claude-code, second key");
    await grant(keyB, w.agent, ["entity.read", "entity.create"]);
    const q = permissionQuestion();
    const [byA, byB, unknown] = [
      await sessionWith([q]),
      await sessionWith([q]),
      await sessionWith([q]),
    ];
    await askedBy(w.agent, byA, q.label, w.agentKey);
    await askedBy(w.agent, byB, q.label, keyB);
    await askedBy(w.agent, unknown, q.label);
    await read(w.agentKey, await sessionWith([]), [q]);
    const [open] = await openRequests(w.agentKey);

    await allow(open!.id);

    expect((await slotsOf(byA))[0]).toMatchObject({
      retiredReason: "resolved",
    });
    expect((await slotsOf(byB))[0]?.retiredAt).toBeUndefined();
    expect((await slotsOf(unknown))[0]?.retiredAt).toBeUndefined();
  });

  it("the asking write records its key on the fact the close reads", async () => {
    const w = await world();
    const q = permissionQuestion();
    const s = await sessionWith([q]);
    const [owed] = await runWithCallingKey(w.agentKey, () =>
      oweSlotsAsked(h.db as never, {
        userId: OWNER,
        sessionId: s,
        before: [],
        after: [q],
        agentUserId: w.agent,
      })
    );
    const [row] = (
      await h.client!.query<{ payload: { data: Record<string, unknown> } }>(
        `select payload from event_outbox where id = $1`,
        [owed!.id]
      )
    ).rows;
    expect(row!.payload.data).toMatchObject({
      askedByAgentUserId: w.agent,
      askedByApiKeyId: w.agentKey,
    });
  });

  it("closes a question of a session the key was refused in, even with no name on it", async () => {
    const w = await world();
    await holdsHealth(w);
    const s = await sessionWith([
      permissionQuestion({ blockerKey: undefined }),
    ]);
    await runWithNamedSession(s, () =>
      noteAccessRefusal({
        keyId: w.agentKey,
        permissions: ["health.read"],
        door: "synap_get_health",
      })
    );
    const [open] = await openRequests(w.agentKey);
    await allow(open!.id);
    expect((await slotsOf(s))[0]).toMatchObject({ retiredReason: "resolved" });
  });
});
