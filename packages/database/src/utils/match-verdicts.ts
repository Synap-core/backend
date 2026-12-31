/**
 * The ONE answer to "what may this person do with a record they matched":
 *  - `none`: they may not READ it: nobody holds it, as far as they are
 *    concerned; they get their own record with its own signal;
 *  - `held`: they read it but may not CHANGE it directly: it IS the match;
 *    nothing is written on it and nothing new is made;
 *  - `own`: they may change it: matched and written as always.
 *
 * Reading is the registered entity read floor (`registerObjectRoomFloor`);
 * changing is `rowWriteRefusal`, the rule behind `assertWorkspaceWrite`. A
 * record they may not read that carries their own exact link (`ownLinked`) is
 * `held`, never a new copy at each run.
 *
 * Under a key's grant, `own` also needs the grant to allow the change
 * (`grant-change-check.ts`); otherwise it is `held`, never `none`.
 *
 * An agent answers as its person; an agent nobody owns reads nothing. No read
 * floor registered in this process THROWS: a match judged without it would
 * make a new record at every run. A failed read throws.
 */
import { and, eq, inArray } from "drizzle-orm";
import { entities } from "../schema/entities.js";
import { profiles } from "../schema/profiles.js";
import { projects } from "../schema/projects.js";
import { liveRelationWhere, relations } from "../schema/relations.js";
import { hasObjectRoomFloor, readableObjectIds } from "./channel-visibility.js";
import { BELONGS_TO_PROJECT } from "./entity-project-membership.js";
import { grantChangeCheck } from "./grant-change-check.js";
import { personOfOwner } from "./owner-person.js";
import { getRequestGrant } from "./request-write-context.js";
import { rowWriteRefusal } from "./row-write-access.js";

export type MatchVerdict = "own" | "held" | "none";

export class NoEntityReadFloorError extends Error {
  constructor() {
    super(
      "No entity read floor is registered in this process: a match cannot be judged"
    );
    this.name = "NoEntityReadFloorError";
  }
}

export async function matchVerdicts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  executor: any,
  asker: string,
  ids: readonly string[],
  opts: { ownLinked?: ReadonlySet<string> } = {}
): Promise<Map<string, MatchVerdict>> {
  const out = new Map<string, MatchVerdict>();
  const asked = [...new Set(ids)];
  if (asked.length === 0) return out;
  if (!hasObjectRoomFloor("entity")) throw new NoEntityReadFloorError();
  const grant = getRequestGrant();
  const grantAllows = grant ? grantChangeCheck() : undefined;

  const found = await personOfOwner(executor, asker);
  // An agent nobody owns reads nothing.
  const person = found === null ? null : (found ?? asker);
  const readable = person
    ? await readableObjectIds(executor, "entity", person, asked)
    : new Set<string>();

  for (const id of asked) {
    if (!readable.has(id))
      out.set(id, opts.ownLinked?.has(id) ? "held" : "none");
  }
  const shown = asked.filter((id) => readable.has(id));
  if (shown.length === 0 || !person) return out;

  const rows = await executor
    .select({
      id: entities.id,
      workspaceId: entities.workspaceId,
      userId: entities.userId,
      type: entities.type,
      slug: profiles.slug,
    })
    .from(entities)
    .leftJoin(profiles, eq(entities.profileId, profiles.id))
    .where(inArray(entities.id, shown));
  const filedIn = grant?.scopes.some((scope) => !!scope.projectIds)
    ? await projectsOf(executor, shown)
    : undefined;
  // One answer per space and per owner, however many records share them.
  const bySpace = new Map<string, Promise<boolean>>();
  const byOwner = new Map<string, Promise<boolean>>();
  const mayChange = (row: { workspaceId: string | null; userId: string }) => {
    const memo = row.workspaceId ? bySpace : byOwner;
    const key = row.workspaceId ?? row.userId;
    let answer = memo.get(key);
    if (!answer) {
      answer = rowWriteRefusal(executor, person, {
        workspaceId: row.workspaceId,
        ownerId: row.userId,
      }).then((refusal) => refusal === null);
      memo.set(key, answer);
    }
    return answer;
  };
  for (const row of rows as Array<{
    id: string;
    workspaceId: string | null;
    userId: string;
    type: string | null;
    slug: string | null;
  }>) {
    const allowed =
      !grant ||
      grantAllows!(grant, {
        id: row.id,
        kind: row.slug ?? row.type,
        workspaceId: row.workspaceId,
        projectIds: filedIn?.get(row.id) ?? null,
      });
    out.set(row.id, allowed && (await mayChange(row)) ? "own" : "held");
  }
  // A record gone meanwhile matches nothing.
  for (const id of shown) if (!out.has(id)) out.set(id, "none");
  return out;
}

/** The projects each record is filed in. */
async function projectsOf(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  executor: any,
  ids: readonly string[]
): Promise<Map<string, string[]>> {
  const filed = (await executor
    .select({
      entityId: relations.sourceEntityId,
      projectId: relations.targetEntityId,
    })
    .from(relations)
    .innerJoin(projects, eq(projects.id, relations.targetEntityId))
    .where(
      and(
        eq(relations.type, BELONGS_TO_PROJECT),
        inArray(relations.sourceEntityId, [...ids]),
        liveRelationWhere()
      )
    )) as Array<{ entityId: string; projectId: string }>;
  const out = new Map<string, string[]>();
  for (const { entityId, projectId } of filed) {
    out.set(entityId, [...(out.get(entityId) ?? []), projectId]);
  }
  return out;
}
