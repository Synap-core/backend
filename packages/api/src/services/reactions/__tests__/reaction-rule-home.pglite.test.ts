/**
 * Where a declared reaction's rule is kept, and whose it is, on the real
 * tables: the space of the kind it moves records of, the person of a kind that
 * is theirs alone, and the whole pod only for a kind of the whole pod.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import type { ReactionDeclaration } from "@synap/jobs/utils/reactions.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { ruleHomeOf } from "../reaction-rule-home.js";

const SPACE = randomUUID();
const OWNER = randomUUID();
const PERSON = randomUUID();
const [IN_SPACE, THEIRS, OF_POD, SOURCE_END] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];

const POD = { kind: "pod" as const };

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Team', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [id, slug, space, person] of [
    [IN_SPACE, "in-space", SPACE, null],
    [THEIRS, "theirs", null, PERSON],
    [OF_POD, "of-pod", null, null],
    [SOURCE_END, "source-end", SPACE, null],
  ])
    await h.client!.query(
      `insert into profiles (id, slug, display_name, workspace_id, user_id) values ($1, $2, $2, $3, $4)`,
      [id, slug, space, person]
    );
});

/** A declared roll-up whose parent is `parent`, at the end `end`. */
const reaction = (
  parent: string,
  end: "target" | "source" = "target",
  via: Record<string, unknown> = {}
) =>
  ({
    id: "declared:rollup:r",
    title: "x",
    via: {
      link: "relation",
      relation: "part_of",
      parent: end,
      relationDefId: "r",
      sourceProfileId: end === "source" ? parent : SOURCE_END,
      targetProfileId: end === "target" ? parent : SOURCE_END,
      ...via,
    },
  }) as unknown as ReactionDeclaration;

describe("where a declared reaction's rule is kept", () => {
  it("in the space of the kind it moves records of, its owner's", async () => {
    expect(await ruleHomeOf(reaction(IN_SPACE), POD)).toEqual({
      scope: { kind: "workspace", workspaceId: SPACE },
      userId: OWNER,
    });
  });

  it("with the parent at the source end, it is that end's kind that counts", async () => {
    expect(await ruleHomeOf(reaction(IN_SPACE, "source"), POD)).toMatchObject({
      scope: { kind: "workspace", workspaceId: SPACE },
    });
    expect(await ruleHomeOf(reaction(OF_POD, "source"), POD)).toEqual({
      scope: POD,
      userId: null,
    });
  });

  it("a kind that is one person's own keeps its rule theirs alone", async () => {
    expect(await ruleHomeOf(reaction(THEIRS), POD)).toEqual({
      scope: { kind: "user" },
      userId: PERSON,
    });
  });

  it("the whole pod only for a kind of the whole pod", async () => {
    expect(await ruleHomeOf(reaction(OF_POD), POD)).toEqual({
      scope: POD,
      userId: null,
    });
  });

  it("a reaction with no parent kind to read keeps the scope it was given", async () => {
    const noParent = {
      id: "builtin:x",
      title: "x",
      via: { link: "subject" },
    } as unknown as ReactionDeclaration;
    expect(await ruleHomeOf(noParent, POD)).toEqual({
      scope: POD,
      userId: null,
    });
    expect(
      await ruleHomeOf(reaction(randomUUID()), POD) // a kind that is gone
    ).toEqual({ scope: POD, userId: null });
  });

  it("a rule already kept in a space is never widened", async () => {
    const inSpace = { kind: "workspace" as const, workspaceId: SPACE };
    expect(await ruleHomeOf(reaction(OF_POD), inSpace)).toEqual({
      scope: inSpace,
      userId: null,
    });
  });
});
