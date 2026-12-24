/**
 * The STATUS WRITE on a real Postgres (PGlite):
 *  - the columns move AND the read projection `properties[slug]` follows, in
 *    one statement;
 *  - an agent move is strict compare-and-set (stale ⇒ conflict, no write);
 *  - a human move with a stale belief WINS and says so (`staleExpected`,
 *    actual `from`);
 *  - an unknown option is refused; a no-op is `unchanged`;
 *  - a ROLE's status lands on its facet row, never on the entity.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { makeLifecyclePglite } from "./lifecycle-pglite.js";
import { declareLifecycle } from "../declare-lifecycle.js";
import {
  applyStatusMove,
  resolveStatusMoveTarget,
} from "../apply-status-move.js";
import { buildStoredConstraints } from "../../../utils/property-enum.js";
import * as schema from "../../../schema/index.js";

let h: Awaited<ReturnType<typeof makeLifecyclePglite>>;

let db: any;
let dealId: string;
let leadEntity: string;

const HUMAN = { kind: "human" as const, userId: "u1" };
const AGENT = { kind: "agent" as const, userId: "u1", agentUserId: "a1" };

async function kind(
  slug: string,
  propSlug: string,
  options: unknown[],
  role = false,
  /** Other properties the profile carries (a step wait's `refFrom`). */
  extra: string[] = []
) {
  const [p] = await db
    .insert(schema.profiles)
    .values({ slug, displayName: slug, profileKind: role ? "role" : "kind" })
    .returning();
  const [d] = await db
    .insert(schema.propertyDefs)
    .values({
      slug: propSlug,
      valueType: "string",
      profileId: p.id,
      constraints: buildStoredConstraints({ enumOptions: options }),
    })
    .returning();
  await db
    .insert(schema.profileProperties)
    .values({ profileId: p.id, propertyDefId: d.id });
  for (const slug of extra) {
    const [x] = await db
      .insert(schema.propertyDefs)
      .values({ slug, valueType: "string", profileId: p.id })
      .returning();
    await db
      .insert(schema.profileProperties)
      .values({ profileId: p.id, propertyDefId: x.id });
  }
  await declareLifecycle(db, { profileId: p.id, propertySlug: propSlug });
  return p.id as string;
}

async function entityRow(
  profileId: string,
  type: string,
  status: string | null
) {
  const [e] = await db
    .insert(schema.entities)
    .values({
      userId: "u1",
      profileId,
      type,
      status,
      properties: status ? { commercialStage: status, note: "keep" } : {},
    })
    .returning();
  return e.id as string;
}

async function target(entityId: string, role?: string) {
  const r = await resolveStatusMoveTarget(db, { entityId, role });
  if (!r.ok) throw new Error(r.reason);
  return r.target;
}

beforeAll(async () => {
  h = await makeLifecyclePglite();
  db = h.db;
  const deal = await kind("deal", "commercialStage", [
    { key: "draft", category: "open" },
    { key: "negotiating", category: "active" },
    { key: "won", category: "done", humanOnly: true },
    { key: "lost", category: "lost" },
  ]);
  dealId = await entityRow(deal, "deal", "draft");
  const person = await kind("person", "personState", [
    { key: "known", category: "open" },
  ]);
  const lead = await kind(
    "lead",
    "leadStage",
    [
      { key: "new", category: "open" },
      { key: "qualified", category: "done" },
    ],
    true
  );
  leadEntity = await entityRow(person, "person", null);
  await db.insert(schema.entityFacets).values({
    entityId: leadEntity,
    profileId: lead,
    userId: "u1",
    status: "new",
    properties: { leadStage: "new" },
  });
}, 120_000);
afterAll(async () => h?.pg.close());

async function row(id: string) {
  const [e] = await db
    .select()
    .from(schema.entities)
    .where(eq(schema.entities.id, id));
  return e;
}

describe("applyStatusMove", () => {
  it("moves the column AND the read projection, keeping other properties", async () => {
    const r = await applyStatusMove(db, {
      target: await target(dealId),
      expectedFrom: "draft",
      to: "negotiating",
      actor: AGENT,
      sessionId: null,
    });
    expect(r.status).toBe("moved");
    if (r.status !== "moved") return;
    expect(r.transition).toMatchObject({
      from: "draft",
      to: "negotiating",
      fromCategory: "open",
      category: "active",
      property: "commercialStage",
      role: null,
      staleExpected: false,
      agentUserId: "a1",
    });
    const e = await row(dealId);
    expect(e.status).toBe("negotiating");
    expect(e.statusCategory).toBe("active");
    expect(e.properties).toEqual({
      commercialStage: "negotiating",
      note: "keep",
    });
  });

  it("a move a rule caused carries its cause on the transition", async () => {
    const r = await applyStatusMove(db, {
      target: await target(dealId),
      to: "won",
      actor: { kind: "system", userId: "u1" },
      cause: {
        reactionId: "rule-1",
        transitionId: "t-src",
        chainId: "t-src",
        depth: 1,
      },
    });
    expect(r.status).toBe("moved");
    if (r.status !== "moved") return;
    expect(r.transition.cause).toEqual({
      reactionId: "rule-1",
      transitionId: "t-src",
      chainId: "t-src",
      depth: 1,
    });
    const back = await applyStatusMove(db, {
      target: await target(dealId),
      to: "negotiating",
      actor: { kind: "system", userId: "u1" },
    });
    expect(back.status === "moved" && "cause" in back.transition).toBe(false);
  });

  it("an agent with a stale belief gets a conflict and writes nothing", async () => {
    const r = await applyStatusMove(db, {
      target: await target(dealId),
      expectedFrom: "draft",
      to: "lost",
      actor: AGENT,
    });
    expect(r).toEqual({
      status: "conflict",
      expectedFrom: "draft",
      actual: "negotiating",
    });
    expect((await row(dealId)).status).toBe("negotiating");
  });

  it("an agent loses a race between its read and its write", async () => {
    const t = await target(dealId); // read: negotiating
    await db
      .update(schema.entities)
      .set({ status: "draft" })
      .where(eq(schema.entities.id, dealId)); // someone moved it meanwhile
    const r = await applyStatusMove(db, {
      target: t,
      to: "lost",
      actor: AGENT,
    });
    expect(r.status).toBe("conflict");
    expect((await row(dealId)).status).toBe("draft");
  });

  it("an approval replay (strict) never overwrites a newer move, even as a person", async () => {
    const r = await applyStatusMove(db, {
      target: await target(dealId),
      expectedFrom: "negotiating",
      to: "won",
      actor: HUMAN,
      strict: true,
    });
    expect(r).toEqual({
      status: "conflict",
      expectedFrom: "negotiating",
      actual: "draft",
    });
    expect((await row(dealId)).status).toBe("draft");
  });

  it("a human move with a stale belief wins and records the actual from", async () => {
    const r = await applyStatusMove(db, {
      target: await target(dealId),
      expectedFrom: "negotiating",
      to: "won",
      actor: HUMAN,
    });
    expect(r.status).toBe("moved");
    if (r.status !== "moved") return;
    expect(r.transition.from).toBe("draft");
    expect(r.transition.staleExpected).toBe(true);
    expect((await row(dealId)).statusCategory).toBe("done");
  });

  it("refuses an unknown option; a move to the current value is unchanged", async () => {
    const t = await target(dealId);
    expect(
      (await applyStatusMove(db, { target: t, to: "closed", actor: HUMAN }))
        .status
    ).toBe("refused");
    expect(
      await applyStatusMove(db, { target: t, to: "won", actor: HUMAN })
    ).toEqual({ status: "unchanged", current: "won" });
  });

  it("a role's status lands on the facet row, never on the entity", async () => {
    const t = await target(leadEntity, "lead");
    expect(t.facetId).toBeTruthy();
    const r = await applyStatusMove(db, {
      target: t,
      expectedFrom: "new",
      to: "qualified",
      actor: HUMAN,
      lensWorkspaceId: "11111111-1111-4111-8111-111111111111",
    });
    expect(r.status).toBe("moved");
    if (r.status !== "moved") return;
    expect(r.transition.role).toBe("lead");
    expect(r.transition.workspaceId).toBe(
      "11111111-1111-4111-8111-111111111111"
    );
    const [f] = await db
      .select()
      .from(schema.entityFacets)
      .where(eq(schema.entityFacets.id, t.facetId));
    expect(f.status).toBe("qualified");
    expect(f.statusCategory).toBe("done");
    expect(f.properties).toEqual({ leadStage: "qualified" });
    expect((await row(leadEntity)).status).toBeNull();
  });
});

/**
 * A STEP WAIT is stamped on the move (status-first PR-H): moving INTO a step
 * that declares `waits` carries `transition.wait` — the step's kind (else the
 * one map table's, from `on`), its `on`, and who its `refFrom` names (a
 * role's facet value first) — in the outbox too. A step with no wait stamps
 * none.
 */
describe("applyStatusMove — the step wait", () => {
  it("stamps the target step's declared wait, and none for a step without one", async () => {
    const quote = await kind(
      "quote",
      "quoteStage",
      [
        { key: "draft", category: "open" },
        {
          key: "sent",
          category: "active",
          waits: {
            on: "person",
            waitKind: "their_reply",
            refFrom: "contactId",
          },
        },
        { key: "chasing", category: "active", waits: { on: "external" } },
        { key: "accepted", category: "done" },
      ],
      false,
      ["contactId"]
    );
    const [e] = await db
      .insert(schema.entities)
      .values({
        userId: "u1",
        profileId: quote,
        type: "quote",
        status: "draft",
        properties: { quoteStage: "draft", contactId: "person-42" },
      })
      .returning();
    const sent = await applyStatusMove(db, {
      target: await target(e.id),
      expectedFrom: "draft",
      to: "sent",
      actor: AGENT,
    });
    expect(sent.status).toBe("moved");
    if (sent.status !== "moved") return;
    expect(sent.transition.wait).toEqual({
      waitKind: "their_reply",
      on: "person",
      ref: "person-42",
    });
    // The outbox row (what the event and the hold reads carry) has it too.
    const [owed] = await db
      .select()
      .from(schema.lifecycleTransitionOutbox)
      .where(
        eq(
          schema.lifecycleTransitionOutbox.transitionId,
          sent.transition.transitionId
        )
      );
    expect(owed.transition.wait).toEqual(sent.transition.wait);

    // No waitKind declared: the one map table's, from `on`; no refFrom, no ref.
    const chasing = await applyStatusMove(db, {
      target: await target(e.id),
      expectedFrom: "sent",
      to: "chasing",
      actor: AGENT,
    });
    if (chasing.status !== "moved") throw new Error(chasing.status);
    expect(chasing.transition.wait).toEqual({
      waitKind: "vendor",
      on: "external",
    });

    const done = await applyStatusMove(db, {
      target: await target(e.id),
      expectedFrom: "chasing",
      to: "accepted",
      actor: HUMAN,
    });
    if (done.status !== "moved") throw new Error(done.status);
    expect("wait" in done.transition).toBe(false);
  });

  it("a role's step reads its refFrom off the facet first", async () => {
    const person = await kind("contact", "contactState", [
      { key: "known", category: "open" },
    ]);
    const buyer = await kind(
      "buyer",
      "buyerStage",
      [
        { key: "new", category: "open" },
        {
          key: "offered",
          category: "active",
          waits: { on: "person", refFrom: "ownerId" },
        },
      ],
      true,
      ["ownerId"]
    );
    const [e] = await db
      .insert(schema.entities)
      .values({
        userId: "u1",
        profileId: person,
        type: "contact",
        status: null,
        properties: { ownerId: "on-the-entity" },
      })
      .returning();
    await db.insert(schema.entityFacets).values({
      entityId: e.id,
      profileId: buyer,
      userId: "u1",
      status: "new",
      properties: { buyerStage: "new", ownerId: "on-the-facet" },
    });
    const r = await applyStatusMove(db, {
      target: await target(e.id, "buyer"),
      expectedFrom: "new",
      to: "offered",
      actor: HUMAN,
    });
    if (r.status !== "moved") throw new Error(r.status);
    expect(r.transition.wait).toEqual({
      waitKind: "answer",
      on: "person",
      ref: "on-the-facet",
    });
  });
});

/**
 * THE APPROVER ACTS (founder, 17 Nov 2026): a move applied by approving an
 * agent's proposal names the person who approved it, so what it sets off acts
 * as them; the agent stays the proposer. A move with no proposal names no
 * approver, so an agent's direct write keeps acting as the agent.
 */
describe("applyStatusMove — who approved it", () => {
  it("an approved replay names its approver and keeps the agent; a direct move names none", async () => {
    const pact = await kind("pact", "pactStage", [
      { key: "open", category: "open" },
      { key: "agreed", category: "active" },
      { key: "signed", category: "done" },
    ]);
    const [e] = await db
      .insert(schema.entities)
      .values({
        userId: "u1",
        profileId: pact,
        type: "pact",
        status: "open",
        properties: { pactStage: "open" },
      })
      .returning();

    const direct = await applyStatusMove(db, {
      target: await target(e.id),
      expectedFrom: "open",
      to: "agreed",
      actor: AGENT,
      // An approver with no proposal is not an approval: ignored.
      approvedBy: "approver-1",
    });
    if (direct.status !== "moved") throw new Error(direct.status);
    expect(direct.transition.agentUserId).toBe("a1");
    expect(direct.transition).not.toHaveProperty("approvedBy");

    const approved = await applyStatusMove(db, {
      target: await target(e.id),
      expectedFrom: "agreed",
      to: "signed",
      actor: AGENT,
      strict: true,
      proposalId: "22222222-2222-4222-8222-222222222222",
      approvedBy: "approver-1",
    });
    if (approved.status !== "moved") throw new Error(approved.status);
    expect(approved.transition).toMatchObject({
      actorKind: "agent",
      agentUserId: "a1",
      approvedBy: "approver-1",
      proposalId: "22222222-2222-4222-8222-222222222222",
    });
    // The owed event (what the fan-out replays) carries it too.
    const [owed] = await db
      .select()
      .from(schema.lifecycleTransitionOutbox)
      .where(
        eq(
          schema.lifecycleTransitionOutbox.transitionId,
          approved.transition.transitionId
        )
      );
    expect(owed.transition).toMatchObject({ approvedBy: "approver-1" });
  });
});

describe("the space a move's fact names (THE rule, finding #2126)", () => {
  const HOME = "44444444-4444-4444-8444-444444444444";
  const LENS = "55555555-5555-4555-8555-555555555555";

  it("a pod-wide record homed in a space: its move names the HOME, never the mover's lens", async () => {
    const chore = await kind("chore", "choreState", [
      { key: "todo", category: "open" },
      { key: "doing", category: "active" },
    ]);
    const [e] = await db
      .insert(schema.entities)
      .values({
        userId: "u1",
        profileId: chore,
        type: "chore",
        status: "todo",
        homeWorkspaceId: HOME,
        properties: { choreState: "todo" },
      })
      .returning();
    for (const lens of [LENS, null]) {
      const r = await applyStatusMove(db, {
        target: await target(e.id),
        to: lens ? "doing" : "todo",
        actor: HUMAN,
        lensWorkspaceId: lens,
      });
      if (r.status !== "moved") throw new Error(r.status);
      expect(r.transition.workspaceId).toBe(HOME);
    }
  });

  it("an un-homed pod-wide record still takes the mover's lens (the trigger hop)", async () => {
    const errand = await kind("errand", "errandState", [
      { key: "todo", category: "open" },
      { key: "doing", category: "active" },
    ]);
    const id = await entityRow(errand, "errand", "todo");
    const r = await applyStatusMove(db, {
      target: await target(id),
      to: "doing",
      actor: HUMAN,
      lensWorkspaceId: LENS,
    });
    if (r.status !== "moved") throw new Error(r.status);
    expect(r.transition.workspaceId).toBe(LENS);
  });
});
