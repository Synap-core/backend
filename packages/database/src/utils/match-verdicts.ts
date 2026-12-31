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
 * An agent answers as its person; an agent nobody owns reads nothing. No read
 * floor registered in this process THROWS: a match judged without it would
 * make a new record at every run. A failed read throws.
 */
import { inArray } from "drizzle-orm";
import { entities } from "../schema/entities.js";
import { hasObjectRoomFloor, readableObjectIds } from "./channel-visibility.js";
import { personOfOwner } from "./owner-person.js";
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
    })
    .from(entities)
    .where(inArray(entities.id, shown));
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
  }>) {
    out.set(row.id, (await mayChange(row)) ? "own" : "held");
  }
  // A record gone meanwhile matches nothing.
  for (const id of shown) if (!out.has(id)) out.set(id, "none");
  return out;
}
