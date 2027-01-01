/**
 * THE SUB-PROJECT A GOAL TEMPLATE OPENS, through the REAL tRPC start, the REAL
 * project write and the REAL `track/create` approval, on PGlite.
 *
 * Rows rule out:
 *   - a home beside the chosen project, or without its spaces or its goal;
 *   - a second home for the same thing, and a goal put silently in a project
 *     that may only share the name;
 *   - a project left alone when the goal cannot be written;
 *   - an agent opening or picking a home with no yes, or a yes that did not
 *     show it; a yes given before another home was opened;
 *   - a space the person cannot use, told after the start or attached anyway;
 *   - a person let round the review their own project creates get.
 *
 * Governance is stubbed (what is not forced to review is granted): its own
 * suites prove it. Cannot see: two connections waiting on the project tree
 * (`project-parent-locks.live.test.ts`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  filed: [] as Array<{ data: Record<string, unknown> }>,
  owed: [] as Array<Record<string, unknown>>,
  projectCreate: "execute" as "execute" | "propose",
  /** Runs once, after every check and before the first transaction opens. */
  meanwhile: undefined as undefined | (() => Promise<unknown>),
  /** Runs once, right after the homes the person can see were read. */
  afterLook: undefined as undefined | (() => Promise<unknown>),
}));

vi.mock("../../projects/project-parent.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../projects/project-parent.js")>();
  return {
    ...actual,
    readProjectFamilies: async (
      ...args: Parameters<typeof actual.readProjectFamilies>
    ) => {
      const read = await actual.readProjectFamilies(...args);
      const act = h.afterLook;
      h.afterLook = undefined;
      await act?.();
      return read;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    getDb: async () => h.db,
    EventRepository: class {
      async append() {}
    },
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (args: {
    forcePropose?: boolean;
    data: Record<string, unknown>;
  }) => {
    if (!args.forcePropose) return { granted: true };
    h.filed.push(args);
    return {
      proposalId: `proposal-${h.filed.length}`,
      proposalType: "create",
      reviewUrl: "",
    };
  },
  previewPermissionDecision: async () => ({ decision: h.projectCreate }),
  proposedMessageFor: (_t: string, fallback: string) => fallback,
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: () => {} }));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (fact) =>
      h.owed.push(fact as unknown as Record<string, unknown>)
    ),
    dispatchOwed: async () => 0,
  };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { registerTrackExecutors } from "../../../routers/proposals/executors/track.js";
import { tracksRouter } from "../../../routers/tracks.js";
import { enrichProposalsForDisplay } from "../../../routers/proposals/display.js";
import { mergeProposalRevision } from "../../proposals/proposals-service.js";
import { GOAL_HOME_TAKE_BACK } from "../goal-home-words.js";
import { PROJECT_DEPTH_ERROR } from "../../projects/project-parent.js";

/** Edits every space but Content. */
const U = randomUUID();
/** Edits the project's space, sees Brand. */
const V = randomUUID();
/** Edits the project's space and Brand; cannot see Content. */
const X = randomUUID();
/** Reads the project's space and Brand; edits neither, so they ask. */
const M = randomUUID();
/** In no space here. */
const OUT = randomUUID();
const AGENT = randomUUID();
const W = randomUUID();
const BRAND = randomUUID();
const CONTENT = randomUUID();
/** Edited by U; nobody else sees it. */
const HIDDEN = randomUUID();
const TEMPLATE = randomUUID();

let client: PGlite;
const q = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
) => (await client.query<T>(sql, params)).rows;

const caller = (userId = U, agent = false) =>
  tracksRouter.createCaller({
    authenticated: true,
    userId,
    ...(agent ? { agentUserId: AGENT, isHubProtocol: true } : {}),
  } as never);

type StartInput = Parameters<ReturnType<typeof caller>["start"]>[0];
const start = (
  projectId: string,
  purpose: string,
  more: Partial<StartInput> = {},
  as = caller()
) =>
  as.start({ projectId, playbookId: TEMPLATE, params: { purpose }, ...more });

async function project(name: string, parentId?: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, slug, status) values ($1,$2,$3,$4,$5,'active')`,
    [id, U, W, name, id]
  );
  if (parentId) {
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state) values ($1,'project',$2,'project',$3,'serves','{"primary":true}'::jsonb,'active')`,
      [randomUUID(), id, parentId]
    );
  }
  return id;
}

/** The active sub-projects of a project, by name. */
const homesIn = (parentId: string) =>
  q<{ id: string; name: string; metadata: Record<string, unknown> }>(
    `select p.id, p.name, p.metadata from projects p join links l on l.from_id = p.id::text
      where l.link_type = 'serves' and l.to_id = $1 order by p.name`,
    [parentId]
  );
const goalsIn = (projectId: string) =>
  q<{ id: string; name: string; end_state: string }>(
    `select id, name, end_state from project_tracks where project_id = $1 order by name`,
    [projectId]
  );
const spacesOf = async (projectId: string) =>
  (
    await q<{ to_id: string }>(
      `select to_id from links where from_type = 'project' and from_id = $1 and link_type = 'uses'`,
      [projectId]
    )
  )
    .map((r) => r.to_id)
    .sort();

/** The request filed last, as the pod stores it. */
async function stored(
  person: string = U,
  data: Record<string, unknown> = h.filed.at(-1)!.data as never
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, agent_user_id, subject_user_id) values ($1,$2,'track',$3,'create','pending',$4::jsonb,$5,$5,$6)`,
    [
      id,
      W,
      data.id,
      JSON.stringify({ changeType: "create", data }),
      AGENT,
      person,
    ]
  );
  return id;
}
const rowOf = async (id: string) =>
  (
    await (h.db as ReturnType<typeof drizzle>)
      .select()
      .from(schema.proposals)
      .where(eq(schema.proposals.id, id))
  )[0]!;

/** Approve a request (the one filed last), through the real executor. */
async function approve(as: string = U, proposalId?: string) {
  const id = proposalId ?? (await stored());
  const row = await rowOf(id);
  return proposalExecRegistry.resolveExact("track/create")!.execute({
    proposal: row,
    userId: as,
    input: { proposalId: id },
    deps: {
      db: h.db,
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as never);
}

const setUses = (uses: string[]) =>
  q(
    `update playbooks set metadata = jsonb_set(metadata, '{goal,subProject,uses}', $1::jsonb) where id = $2`,
    [JSON.stringify(uses), TEMPLATE]
  );

beforeAll(async () => {
  registerTrackExecutors();
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  await client.exec(linksUniqueEdgeDdl());
  const db = drizzle(client, { schema });
  const open = db.transaction.bind(db);
  db.transaction = (async (...args: Parameters<typeof open>) => {
    const act = h.meanwhile;
    h.meanwhile = undefined;
    await act?.();
    return open(...args);
  }) as typeof db.transaction;
  h.db = db;
  for (const id of [U, V, X, M, OUT]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'n','human')`,
      [id, `${id}@example.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
  }
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1,$2,'a','agent',$3)`,
    [AGENT, `${AGENT}@example.test`, U]
  );
  for (const [id, name, slug, members] of [
    [
      W,
      "Builder",
      "builder",
      { [U]: "admin", [V]: "admin", [X]: "admin", [M]: "viewer" },
    ],
    [
      BRAND,
      "Brand",
      "brand-library",
      { [U]: "admin", [V]: "viewer", [X]: "admin", [M]: "viewer" },
    ],
    [CONTENT, "Content", "content-os", { [U]: "viewer" }],
    [HIDDEN, "Finance", "finance-os", { [U]: "admin" }],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, workspace_type, package_slug, settings) values ($1,$2,$3,'team',$4,'{}'::jsonb)`,
      [id, name, randomUUID(), slug]
    );
    for (const [userId, role] of Object.entries(members)) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), id, userId, role]
      );
    }
  }
  await q(
    `insert into playbooks (id, name, status, scope, version, workspace_id, created_by, stages, goal_template, params, criteria, metadata, subject_profile)
     values ($1,'Create a landing page','active','project',1,$2,$3,'[]'::jsonb,$4,$5::jsonb,$6::jsonb,$7::jsonb,'{}'::jsonb)`,
    [
      TEMPLATE,
      W,
      U,
      "A visitor of the {purpose} page can act on it.",
      JSON.stringify([
        {
          name: "purpose",
          type: "text",
          label: "What is the page for?",
          required: true,
        },
      ]),
      JSON.stringify([
        { key: "live", statement: "It is live.", check: { kind: "judge" } },
        { key: "clear", statement: "It is clear.", check: { kind: "human" } },
      ]),
      JSON.stringify({
        goal: {
          subProject: {
            name: "{project}: {purpose} page",
            uses: ["brand-library"],
          },
        },
      }),
    ]
  );
});

beforeEach(async () => {
  h.filed.length = 0;
  h.owed.length = 0;
  h.projectCreate = "execute";
  h.meanwhile = undefined;
  h.afterLook = undefined;
  await setUses(["brand-library"]);
});

describe("opening the home", () => {
  it("the sub-project opens in the chosen project, with its spaces and its goal", async () => {
    const synap = await project("Synap");
    const before = await caller().homePreview({
      projectId: synap,
      playbookId: TEMPLATE,
      params: { purpose: "Pricing" },
    });
    expect(before).toEqual({
      opens: {
        name: "Synap: Pricing page",
        inside: { id: synap, name: "Synap" },
      },
      existing: [],
      isHome: false,
      spaces: [{ id: BRAND, name: "Brand" }],
      unusableSpaces: [],
      takeBack: GOAL_HOME_TAKE_BACK,
    });
    expect(await homesIn(synap)).toEqual([]);

    const started = await start(synap, "Pricing");
    const [home, ...others] = await homesIn(synap);
    expect(others).toEqual([]);
    expect(home).toMatchObject({
      name: "Synap: Pricing page",
      metadata: {
        goalHome: { playbookId: TEMPLATE, answers: { purpose: "Pricing" } },
      },
    });
    expect(started).toMatchObject({
      status: "started",
      home: { projectId: home!.id, name: home!.name, opened: true },
      track: { projectId: home!.id },
    });
    expect(await spacesOf(home!.id)).toEqual([W, BRAND].sort());
    const [goal] = await goalsIn(home!.id);
    expect(goal).toMatchObject({
      name: "Create a landing page",
      end_state: "A visitor of the Pricing page can act on it.",
    });
    expect(await goalsIn(synap)).toEqual([]);
    expect(
      await q(
        `select principal_id, role from track_participants where track_id = $1`,
        [goal!.id]
      )
    ).toEqual([{ principal_id: U, role: "owner" }]);
    expect(
      h.owed
        .filter((f) => f.action === "create")
        .map((f) => f.subjectType)
        .sort()
    ).toEqual(["link", "link", "link", "link", "project", "track"]);
  });

  it("the project rules hold: too deep is refused, and nothing is written", async () => {
    const top = await project("Deep");
    const second = await project("Deep two", top);
    const third = await project("Deep three", second);
    const fourth = await project("Deep four", third);
    await expect(start(fourth, "Docs")).rejects.toThrow(PROJECT_DEPTH_ERROR);
    expect(await homesIn(fourth)).toEqual([]);
  });

  it("the goal cannot be written: no project, no link and no event are left", async () => {
    const synap = await project("Atomic");
    const count = async () =>
      q(
        `select (select count(*)::int from projects) as projects,
                (select count(*)::int from links) as links,
                (select count(*)::int from project_tracks) as goals,
                (select count(*)::int from event_outbox) as facts`
      );
    const before = await count();
    // The database refuses the goal, and says whether its project was written
    // before it: only then does the count below prove anything.
    await client.exec(`
      create function refuse_goal() returns trigger language plpgsql as $$
        begin
          if exists (
            select 1 from projects p join links l on l.from_id = p.id::text
             where p.id = new.project_id and l.link_type = 'uses'
          ) then
            raise exception 'refused after its project';
          end if;
          raise exception 'refused with no project';
        end $$;
      create trigger refuse_goal before insert on project_tracks
        for each row execute function refuse_goal();`);
    try {
      const said: string[] = [];
      let err: unknown = await start(synap, "Pricing").then(
        () => new Error("it started"),
        (e: unknown) => e
      );
      for (; err instanceof Error; err = err.cause) said.push(err.message);
      expect(said.join("\n")).toContain("refused after its project");
    } finally {
      await client.exec(
        `drop trigger refuse_goal on project_tracks; drop function refuse_goal();`
      );
    }
    expect(await count()).toEqual(before);
    // Nothing holds the name: the same start works.
    await start(synap, "Pricing");
    expect(await homesIn(synap)).toHaveLength(1);
  });
});

describe("the home that is already there", () => {
  it("the same template and answer: said first, then the person chooses", async () => {
    const synap = await project("Reuse");
    await start(synap, "Pricing");
    const [home] = await homesIn(synap);
    // Renamed since: it is still that home.
    await q(`update projects set name = 'The price page' where id = $1`, [
      home!.id,
    ]);

    await expect(start(synap, " pricing ")).rejects.toThrow(
      /A home may already be there: "The price page"/
    );
    expect(await homesIn(synap)).toHaveLength(1);
    expect(await goalsIn(home!.id)).toHaveLength(1);

    // Into it, as a second goal.
    expect(
      await start(synap, "Pricing", {
        name: "Second goal",
        home: { projectId: home!.id },
      })
    ).toMatchObject({ home: { projectId: home!.id, opened: false } });
    expect((await goalsIn(home!.id)).map((g) => g.name)).toEqual([
      "Create a landing page",
      "Second goal",
    ]);
    // Or a new one, under its own name.
    await start(synap, "Pricing", {
      home: { open: true, name: "Pricing for teams" },
    });
    expect((await homesIn(synap)).map((p) => p.name)).toEqual([
      "Pricing for teams",
      "The price page",
    ]);
    // A project that was not offered is not a home.
    await expect(
      start(synap, "Pricing", { home: { projectId: await project("Other") } })
    ).rejects.toThrow("is not a home of");
  });

  it("the chosen project is that home: the goal goes in it", async () => {
    const synap = await project("Inside");
    await start(synap, "Pricing");
    const [home] = await homesIn(synap);
    await q(`update projects set name = 'Synap' where id = $1`, [home!.id]);
    await start(home!.id, "Pricing", { name: "Second goal" });
    expect(await homesIn(home!.id)).toEqual([]);
    expect(await goalsIn(home!.id)).toHaveLength(2);
  });

  it("another answer is another home", async () => {
    const synap = await project("Two pages");
    await start(synap, "Pricing");
    await start(synap, "Launch");
    expect((await homesIn(synap)).map((p) => p.name)).toEqual([
      "Two pages: Launch page",
      "Two pages: Pricing page",
    ]);
  });

  it("only the same name: offered as such, never taken", async () => {
    const synap = await project("Namesake");
    const twin = await project("Namesake: Pricing page", synap);
    await expect(start(synap, "Pricing")).rejects.toThrow("only the same name");
    await expect(
      start(synap, "Pricing", { home: { open: true } })
    ).rejects.toThrow("has that name already");
    expect(await goalsIn(twin)).toEqual([]);
    expect(await homesIn(synap)).toHaveLength(1);
  });
});

describe("an agent's start", () => {
  it("is a request that shows the home and the goal, and writes both once approved", async () => {
    const synap = await project("Asked");
    expect(await start(synap, "Pricing", {}, caller(U, true))).toMatchObject({
      status: "proposed",
    });
    expect(await homesIn(synap)).toEqual([]);
    const request = await stored();
    const [shown] = await enrichProposalsForDisplay([await rowOf(request)], U);
    expect(shown!.review.summary).toBe(
      'Start "Create a landing page" and open the sub-project "Asked: Pricing page"'
    );
    const text = JSON.stringify(shown);
    expect(text).toContain(
      'Opens the sub-project \\"Asked: Pricing page\\" in \\"Asked\\", and the goal goes in it. It uses Brand.'
    );
    expect(text).toContain(GOAL_HOME_TAKE_BACK);
    expect(text).toContain("A visitor of the Pricing page can act on it.");
    expect(text).not.toContain('"home"');
    await approve(U, request);
    const [home] = await homesIn(synap);
    expect(home!.name).toBe("Asked: Pricing page");
    expect(await goalsIn(home!.id)).toHaveLength(1);
    expect(await spacesOf(home!.id)).toEqual([W, BRAND].sort());
  });

  it("into a home that exists: the request says which", async () => {
    const synap = await project("Asked again");
    await start(synap, "Pricing");
    const [home] = await homesIn(synap);
    expect(
      await start(
        synap,
        "Pricing",
        { name: "Second goal", home: { projectId: home!.id } },
        caller(U, true)
      )
    ).toMatchObject({ status: "proposed" });
    const request = await stored();
    const [shown] = await enrichProposalsForDisplay([await rowOf(request)], U);
    expect(shown!.review.summary).toBe(
      'Start "Second goal" in "Asked again: Pricing page"'
    );
    await approve(U, request);
    expect(await goalsIn(home!.id)).toHaveLength(2);
    expect(await homesIn(synap)).toHaveLength(1);
  });

  it("a home opened since: the yes writes nothing", async () => {
    const synap = await project("Late");
    await start(synap, "Pricing", {}, caller(U, true));
    await start(synap, "Pricing");
    const [home] = await homesIn(synap);
    await q(`update projects set name = 'The price page' where id = $1`, [
      home!.id,
    ]);
    await expect(approve()).rejects.toThrow("was opened since this was asked");
    expect(await homesIn(synap)).toHaveLength(1);
    expect(await goalsIn(home!.id)).toHaveLength(1);
  });

  it("an approver who cannot edit a space it uses: nothing is written", async () => {
    const synap = await project("Approver");
    await start(synap, "Pricing", {}, caller(U, true));
    await expect(approve(V)).rejects.toThrow(
      'This home uses spaces you cannot edit: "Brand".'
    );
    expect(await homesIn(synap)).toEqual([]);
  });
});

describe("a person who may only ask", () => {
  const peopleOf = (goalId: string) =>
    q<{ user_id: string; owner: string }>(
      `select t.user_id, p.principal_id as owner from project_tracks t
         join track_participants p on p.track_id = t.id and p.role = 'owner'
        where t.id = $1`,
      [goalId]
    );

  it("an editor's yes opens their goal and its home: both are theirs", async () => {
    const synap = await project("Only asked");
    await start(synap, "Pricing", {}, caller(U, true));
    const request = await stored(M);
    await approve(X, request);
    const [home] = await homesIn(synap);
    expect(
      await q(`select user_id from projects where id = $1`, [home!.id])
    ).toEqual([{ user_id: M }]);
    const [goal] = await goalsIn(home!.id);
    expect(await peopleOf(goal!.id)).toEqual([{ user_id: M, owner: M }]);
  });

  it("their request to reopen somebody's goal, on its owner's yes: still the owner's", async () => {
    const synap = await project("Again");
    const old = randomUUID();
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status) values ($1,$2,$3,'Grow','archived')`,
      [old, synap, U]
    );
    const ask = () =>
      stored(M, {
        id: randomUUID(),
        projectId: synap,
        name: "Grow",
        replacesTrackId: old,
      });
    // Neither its owner nor its judge: their yes does not reopen it.
    await expect(approve(X, await ask())).rejects.toThrow(
      "Only the owner or the judge"
    );
    expect(await goalsIn(synap)).toHaveLength(1);
    await approve(U, await ask());
    const again = (await goalsIn(synap)).find((g) => g.id !== old);
    expect(await peopleOf(again!.id)).toEqual([{ user_id: U, owner: U }]);
  });

  it("a goal reopened on its judge's yes is its person's again, unless they have left", async () => {
    const synap = await project("Judged");
    const gone = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'Gone','human')`,
      [gone, `${gone}@example.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), gone]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'viewer')`,
      [randomUUID(), W, gone]
    );
    const closed = async (name: string) => {
      const id = randomUUID();
      await q(
        `insert into project_tracks (id, project_id, user_id, name, status) values ($1,$2,$3,$4,'archived')`,
        [id, synap, gone, name]
      );
      for (const [person, role] of [
        [gone, "owner"],
        [X, "judge"],
      ])
        await q(
          `insert into track_participants (id, track_id, principal_kind, principal_id, role, decided_by) values ($1,$2,'person',$3,$4,$3)`,
          [randomUUID(), id, person, role]
        );
      return stored(M, {
        id: randomUUID(),
        projectId: synap,
        name,
        replacesTrackId: id,
      });
    };
    const [first, second] = [await closed("Grow"), await closed("Learn")];
    await approve(X, first);
    const again = (await goalsIn(synap)).filter((g) => g.name === "Grow");
    expect(again).toHaveLength(2);
    for (const g of again)
      expect(await peopleOf(g.id)).toEqual([{ user_id: gone, owner: gone }]);

    const left = "Its person has left. Start a new goal.";
    // The space, not the pod.
    await q(`delete from workspace_members where user_id = $1`, [gone]);
    await expect(approve(X, second)).rejects.toThrow(left);
    // The pod: what was shared with them does not count.
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'guest')`,
      [randomUUID(), synap, gone]
    );
    await q(`update pod_members set removed_at = now() where user_id = $1`, [
      gone,
    ]);
    await expect(approve(X, second)).rejects.toThrow(left);
    expect(
      (await goalsIn(synap)).filter((g) => g.name === "Learn")
    ).toHaveLength(1);
  });

  it("a reopening that changes what runs by itself takes its person's own yes", async () => {
    const synap = await project("Checked");
    const paid = (trackId: string, threshold = 2) => ({
      key: "paid",
      statement: "Invoices are paid",
      check: {
        kind: "capability",
        capability: "measure.check",
        params: {
          op: "lifecycle.board",
          params: { profileSlug: "invoice", column: "paid", trackId },
          threshold,
          comparator: "gte",
        },
      },
    });
    const clear = (statement = "It is clear.") => ({
      key: "clear",
      statement,
      check: { kind: "human" },
    });
    const ask = async (
      name: string,
      asked: (old: string) => Record<string, unknown>
    ) => {
      const old = randomUUID();
      await q(
        `insert into project_tracks (id, project_id, user_id, name, status, criteria) values ($1,$2,$3,$4,'archived',$5::jsonb)`,
        [old, synap, U, name, JSON.stringify([paid(old), clear()])]
      );
      await q(
        `insert into track_participants (id, track_id, principal_kind, principal_id, role, decided_by) values ($1,$2,'person',$3,'judge',$4)`,
        [randomUUID(), old, X, U]
      );
      return stored(M, {
        id: randomUUID(),
        projectId: synap,
        name,
        replacesTrackId: old,
        ...asked(old),
      });
    };
    const opened = async (name: string) =>
      (await goalsIn(synap)).filter((g) => g.name === name).length === 2;

    // As they were, or only what a person answers reworded: the judge's yes.
    await approve(
      X,
      await ask("As it was", (o) => ({ criteria: [paid(o), clear()] }))
    );
    expect(await opened("As it was")).toBe(true);
    await approve(
      X,
      await ask("Reworded", (o) => ({
        criteria: [paid(o), clear("It is plain.")],
      }))
    );
    expect(await opened("Reworded")).toBe(true);

    for (const [name, asked] of [
      ["Changed", (o: string) => ({ criteria: [paid(o, 1), clear()] })],
      [
        "Added",
        (o: string) => ({
          criteria: [paid(o), clear(), { ...paid(o), key: "again" }],
        }),
      ],
      ["Taken off", () => ({})],
      [
        "Looped",
        (o: string) => ({ criteria: [paid(o), clear()], loop: { on: true } }),
      ],
    ] as const) {
      const request = await ask(name, asked);
      await expect(approve(X, request), name).rejects.toThrow(
        "Only its person can approve new automatic checks."
      );
      expect(await opened(name), name).toBe(false);
      await approve(U, request);
      expect(await opened(name), name).toBe(true);
    }
  });

  it("somebody who cannot open the project, or a space the home uses: nothing, whoever says yes", async () => {
    const synap = await project("Outside");
    await start(synap, "Pricing", {}, caller(U, true));
    await expect(approve(U, await stored(OUT))).rejects.toThrow(
      "is not in this space"
    );
    await setUses(["brand-library", "finance-os"]);
    await start(synap, "Pricing", {}, caller(U, true));
    await expect(approve(U, await stored(M))).rejects.toThrow(
      "the person who asked cannot open"
    );
    expect(await homesIn(synap)).toEqual([]);
    // Moved out of their sight since they asked, in no space at all.
    const kept = randomUUID();
    await q(
      `insert into projects (id, user_id, name, slug, status) values ($1::uuid,$2,'Kept',$1::text,'active')`,
      [kept, U]
    );
    const outside = await stored(OUT, {
      id: randomUUID(),
      projectId: kept,
      name: "Grow",
    });
    await q(`update proposals set workspace_id = null where id = $1`, [
      outside,
    ]);
    await expect(approve(U, outside)).rejects.toThrow("Project not found");
    expect(await goalsIn(kept)).toEqual([]);
  });
});

describe("each half of an approved start, on its own", () => {
  const LEFT = "Its person has left. Start a new goal.";

  /** Somebody new: in the pod, and in the project's space with a `role`. */
  async function somebody(role?: "viewer" | "admin"): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'S','human')`,
      [id, `${id}@example.test`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
    if (role) await seat(id, role);
    return id;
  }
  const seat = (id: string, role: string) =>
    q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), W, id, role]
    );
  const unseat = (id: string) =>
    q(`delete from workspace_members where user_id = $1`, [id]);

  /** A closed goal in `projectId`, and a request to reopen it. */
  async function reopening(
    projectId: string,
    p: { person: string; owner: string; judge?: string; by: string }
  ): Promise<string> {
    const old = randomUUID();
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status) values ($1,$2,$3,'Grow','archived')`,
      [old, projectId, p.person]
    );
    for (const [id, role] of [
      [p.owner, "owner"],
      ...(p.judge ? [[p.judge, "judge"]] : []),
    ])
      await q(
        `insert into track_participants (id, track_id, principal_kind, principal_id, role, decided_by) values ($1,$2,'person',$3,$4,$5)`,
        [randomUUID(), old, id, role, p.owner]
      );
    return stored(p.by, {
      id: randomUUID(),
      projectId,
      name: "Grow",
      replacesTrackId: old,
    });
  }

  it("somebody who left the pod does not get the goal of their own project back", async () => {
    const theirs = await somebody();
    const kept = randomUUID();
    await q(
      `insert into projects (id, user_id, name, slug, status) values ($1,$2,'Their own',$3,'active')`,
      [kept, theirs, kept]
    );
    // In no space: whether they may open the project says nothing about it.
    const p = { person: theirs, owner: theirs, by: theirs };
    await approve(theirs, await reopening(kept, p));
    expect(await goalsIn(kept)).toHaveLength(2);
    await q(`delete from project_tracks where project_id = $1`, [kept]);

    const request = await reopening(kept, p);
    await q(`update pod_members set removed_at = now() where user_id = $1`, [
      theirs,
    ]);
    await expect(approve(theirs, request)).rejects.toThrow(LEFT);
    expect(await goalsIn(kept)).toHaveLength(1);
  });

  it("a goal recorded for one person and owned by another needs both of them", async () => {
    const synap = await project("Two people");
    const person = await somebody("viewer");
    const owner = await somebody("viewer");
    const request = await reopening(synap, { person, owner, judge: X, by: M });
    for (const one of [person, owner]) {
      await unseat(one);
      await expect(approve(X, request)).rejects.toThrow(LEFT);
      expect(await goalsIn(synap)).toHaveLength(1);
      await seat(one, "viewer");
    }
    await approve(X, request);
    expect(await goalsIn(synap)).toHaveLength(2);
  });

  it("a goal recorded for an agent comes back as its person's", async () => {
    const synap = await project("An agent's");
    const request = await reopening(synap, {
      person: AGENT,
      owner: U,
      judge: X,
      by: M,
    });
    await approve(X, request);
    expect(
      await q(
        `select user_id from project_tracks where project_id = $1 and status <> 'archived'`,
        [synap]
      )
    ).toEqual([{ user_id: U }]);
  });

  it("a record the person who asked cannot open does not become their goal", async () => {
    const synap = await project("From a record");
    const from = async (space: string, title: string) => {
      const entityId = randomUUID();
      await q(
        `insert into entities (id, user_id, workspace_id, type, title) values ($1,$2,$3,'goal',$4)`,
        [entityId, U, space, title]
      );
      return stored(M, {
        id: randomUUID(),
        projectId: synap,
        name: title,
        fromEntity: { entityId, kind: "goal", title, ended: null },
      });
    };
    await expect(approve(U, await from(HIDDEN, "Hidden"))).rejects.toThrow(
      "you can open"
    );
    expect(await goalsIn(synap)).toEqual([]);
    await approve(U, await from(W, "Shown"));
    expect(await goalsIn(synap)).toMatchObject([{ name: "Shown" }]);
  });

  it("nor does a goal advance a space the person who asked cannot open", async () => {
    const synap = await project("With a pillar");
    const advancing = async (space: string, name: string) => {
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state) values ($1,'project',$2,'workspace',$3,'uses','{}'::jsonb,'active')`,
        [randomUUID(), synap, space]
      );
      return stored(M, {
        id: randomUUID(),
        projectId: synap,
        name,
        pillars: [{ workspaceId: space }],
      });
    };
    await expect(approve(U, await advancing(HIDDEN, "Hidden"))).rejects.toThrow(
      "is not a pillar of the goal's project"
    );
    expect(await goalsIn(synap)).toEqual([]);
    await approve(U, await advancing(BRAND, "Shown"));
    expect(await goalsIn(synap)).toMatchObject([{ name: "Shown" }]);
  });

  it("a plain goal is not started on the yes of somebody who may only read there", async () => {
    const synap = await project("Plain");
    const request = await stored(U, {
      id: randomUUID(),
      projectId: synap,
      name: "Grow",
    });
    await expect(approve(M, request)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await goalsIn(synap)).toEqual([]);
    await approve(X, request);
    expect(await goalsIn(synap)).toHaveLength(1);
  });
});

describe("two people at the same moment", () => {
  it("one home: the second goal goes into the first one's", async () => {
    const synap = await project("Race");
    h.meanwhile = () => start(synap, "Pricing");
    const second = await start(
      synap,
      "Pricing",
      { name: "The second goal" },
      caller(X)
    );
    const [home, ...others] = await homesIn(synap);
    expect(others).toEqual([]);
    expect(second).toMatchObject({
      status: "started",
      home: { projectId: home!.id, opened: false },
    });
    expect((await goalsIn(home!.id)).map((g) => g.name)).toEqual([
      "Create a landing page",
      "The second goal",
    ]);
  });

  it("opened right after the look at what is there: still one home", async () => {
    const synap = await project("Race between");
    h.afterLook = () => start(synap, "Pricing");
    const second = await start(
      synap,
      "Pricing",
      { name: "The second goal" },
      caller(X)
    );
    const homes = await homesIn(synap);
    expect(homes).toHaveLength(1);
    expect(second).toMatchObject({
      home: { projectId: homes[0]!.id, opened: false },
    });
    expect(await goalsIn(homes[0]!.id)).toHaveLength(2);
  });

  it("an approval, opened right after the look: still one home", async () => {
    const synap = await project("Yes between");
    await start(synap, "Pricing", {}, caller(U, true));
    const one = await stored();
    await start(synap, "Pricing", { name: "Second" }, caller(U, true));
    const two = await stored();
    h.afterLook = () => approve(X, one);
    await approve(U, two);
    const homes = await homesIn(synap);
    expect(homes).toHaveLength(1);
    expect(await goalsIn(homes[0]!.id)).toHaveLength(2);
  });

  it("a project that only took the name: nothing is started in it or beside it", async () => {
    const synap = await project("Race of names");
    let twin = "";
    h.afterLook = async () => {
      twin = await project("Race of names: Pricing page", synap);
    };
    await expect(start(synap, "Pricing", {}, caller(X))).rejects.toThrow(
      "at the same moment"
    );
    expect((await homesIn(synap)).map((p) => p.id)).toEqual([twin]);
    expect(await goalsIn(twin)).toEqual([]);
  });

  it("two approvals: one home, both requests closed", async () => {
    const synap = await project("Race of yes");
    await start(synap, "Pricing", {}, caller(U, true));
    const one = await stored();
    await start(synap, "Pricing", { name: "Second" }, caller(U, true));
    const two = await stored();
    h.meanwhile = () => approve(X, one);
    await approve(U, two);
    const homes = await homesIn(synap);
    expect(homes).toHaveLength(1);
    expect(await goalsIn(homes[0]!.id)).toHaveLength(2);
    for (const id of [one, two])
      expect((await rowOf(id)).status).toBe("approved");
  });

  it("the first one's home is out of sight: nothing is started, nothing is named", async () => {
    const synap = await project("Race unseen");
    h.meanwhile = async () => {
      await start(synap, "Pricing");
      await q(
        `update projects set workspace_id = null, name = 'Private page' where name = 'Race unseen: Pricing page'`
      );
    };
    const err = await start(synap, "Pricing", {}, caller(X)).then(
      () => null,
      (e: Error) => e
    );
    expect(err!.message).toContain("at the same moment");
    expect(err!.message).not.toContain("Private");
    expect(await homesIn(synap)).toHaveLength(1);
  });
});

describe("what a reader of the request may be told", () => {
  it("spaces out of their sight are a number, in the request and in the refusal", async () => {
    const synap = await project("Reader");
    await setUses(["brand-library", "finance-os"]);
    await start(synap, "Pricing", {}, caller(U, true));
    const id = await stored();
    const row = await rowOf(id);
    // Stored: ids only.
    expect(JSON.stringify(row.data)).not.toContain("Finance");
    const read = async (userId: string) =>
      JSON.stringify(await enrichProposalsForDisplay([row], userId));
    expect(await read(U)).toContain("It uses Brand and Finance.");
    expect(await read(X)).toContain("It uses Brand and 1 you cannot see.");
    expect(await read(X)).not.toContain("Finance");
    const err = await approve(X, id).then(
      () => null,
      (e: Error) => e
    );
    expect(err!.message).toContain("spaces you cannot edit: 1 you cannot see.");
    expect(await homesIn(synap)).toEqual([]);
  });

  it("a reviewer's edit never drops the sub-project they read in words", async () => {
    const synap = await project("Revised");
    await start(synap, "Pricing", {}, caller(U, true));
    const id = await stored();
    const [shown] = await enrichProposalsForDisplay([await rowOf(id)], U);
    const { home } = h.filed.at(-1)!.data;
    const read = (shown!.request as { data: Record<string, unknown> }).data;
    expect(read.home).toBeUndefined();
    await mergeProposalRevision({
      proposalId: id,
      actorId: U,
      actingAgentUserId: AGENT,
      patch: {
        kind: "envelope",
        fields: { data: { ...read, name: "A better name" } },
      },
    } as never);
    const { data } = (await rowOf(id)).data as {
      data: Record<string, unknown>;
    };
    expect(data).toMatchObject({ name: "A better name", home });
    expect(data.subProject).toBeUndefined();
  });
});

describe("a home that has ended", () => {
  it("is said, and opens again with the goal or gives way to a new one", async () => {
    const synap = await project("Ended");
    await start(synap, "Pricing");
    const [home] = await homesIn(synap);
    await q(`update projects set status = 'archived' where id = $1`, [
      home!.id,
    ]);
    await expect(start(synap, "Pricing")).rejects.toThrow(
      /"Ended: Pricing page" \([^)]*, archived\).*opens an ended one again/
    );
    // An agent is given the same choice, and files nothing by itself.
    await expect(start(synap, "Pricing", {}, caller(U, true))).rejects.toThrow(
      "Ask the person"
    );
    expect(h.filed).toEqual([]);

    // A new one, which may take the ended one's name.
    await start(synap, "Pricing", { home: { open: true } });
    expect(await homesIn(synap)).toHaveLength(2);
    // Or that one, open again.
    const status = async () =>
      (
        await q<{ status: string }>(
          `select status from projects where id = $1`,
          [home!.id]
        )
      )[0]!.status;
    await start(synap, "Pricing", {
      name: "Second goal",
      home: { projectId: home!.id },
    });
    expect(await status()).toBe("active");

    // The same through an agent's request.
    await q(`update projects set status = 'completed' where id = $1`, [
      home!.id,
    ]);
    await start(
      synap,
      "Pricing",
      { name: "Third goal", home: { projectId: home!.id } },
      caller(U, true)
    );
    expect(await status()).toBe("completed");
    await approve();
    expect(await status()).toBe("active");
    expect(await goalsIn(home!.id)).toHaveLength(3);
  });
});

describe("an ended home someone else owns", () => {
  it("is not offered: the start, the preview and the yes say who can open it", async () => {
    const synap = await project("Theirs");
    await start(synap, "Pricing");
    const [home] = await homesIn(synap);
    await q(`update users set name = 'Ada' where id = $1`, [U]);
    await q(`update projects set status = 'archived' where id = $1`, [
      home!.id,
    ]);
    const said = await start(synap, "Pricing", {}, caller(X)).then(
      () => "it started",
      (e: Error) => e.message
    );
    expect(said).toContain("archived, only Ada can open it again");
    expect(said).not.toContain("home.projectId");
    expect(said).toContain("home.open: true");
    const seen = await caller(X).homePreview({
      projectId: synap,
      playbookId: TEMPLATE,
      params: { purpose: "Pricing" },
    });
    expect(seen!.existing).toMatchObject([
      { id: home!.id, status: "archived", onlyReopenedBy: "Ada" },
    ]);
    const into = { name: "Second goal", home: { projectId: home!.id } };
    const refusal = 'Only Ada can open "Theirs: Pricing page" again';
    await expect(start(synap, "Pricing", into, caller(X))).rejects.toThrow(
      refusal
    );
    // The owner's agent asks; another editor's yes cannot do it either.
    await start(synap, "Pricing", into, caller(U, true));
    const request = await stored();
    await expect(approve(X, request)).rejects.toThrow(refusal);
    expect(await goalsIn(home!.id)).toHaveLength(1);
    await approve(U, request);
    expect(await goalsIn(home!.id)).toHaveLength(2);
  });
});

describe("an approval that could not be closed", () => {
  it("is closed by the next try, which writes nothing twice", async () => {
    const synap = await project("Retry");
    await start(synap, "Pricing", {}, caller(U, true));
    const id = await stored();
    await client.exec(`
      create function refuse_close() returns trigger language plpgsql as
        $$ begin raise exception 'close failed'; end $$;
      create trigger refuse_close before update on proposals
        for each row execute function refuse_close();`);
    try {
      await expect(approve(U, id)).rejects.toThrow();
    } finally {
      await client.exec(
        `drop trigger refuse_close on proposals; drop function refuse_close();`
      );
    }
    expect((await rowOf(id)).status).toBe("pending");
    await approve(U, id);
    expect((await rowOf(id)).status).toBe("approved");
    const homes = await homesIn(synap);
    expect(homes).toHaveLength(1);
    expect(await goalsIn(homes[0]!.id)).toHaveLength(1);
  });
});

describe("a space the goal needs", () => {
  it("that the person cannot use is said before the start, and never attached", async () => {
    const synap = await project("Spaces");
    await setUses(["brand-library", "content-os", "never-installed"]);
    await expect(start(synap, "Pricing")).rejects.toThrow(
      /Content Os \(you cannot edit it\); Never Installed \(it is not installed/i
    );
    expect(await homesIn(synap)).toEqual([]);

    await start(synap, "Pricing", { home: { withoutSpaces: true } });
    const [home] = await homesIn(synap);
    expect(await spacesOf(home!.id)).toEqual([W, BRAND].sort());
  });
});

describe("a person whose project creates are reviewed", () => {
  it("is reviewed here too", async () => {
    const synap = await project("Reviewed");
    h.projectCreate = "propose";
    expect(await start(synap, "Pricing")).toMatchObject({
      status: "proposed",
    });
    expect(await homesIn(synap)).toEqual([]);
  });
});
