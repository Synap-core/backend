/**
 * THE RECORD of a skill opened to every space: who did, when, and the space
 * each thing came from, which is what the undo puts back. Kept in the event
 * log under a type of its own (`skill.reach.recorded`), written with the move.
 * No general read returns it: this file is its one reader, for a pod admin and
 * for the person who may undo it.
 */
import { randomUUID } from "node:crypto";
import {
  and,
  db,
  desc,
  eq,
  getWorkspaceMembership,
  inArray,
  memberWorkspaceIds,
  skills,
  users,
  workspaces,
} from "@synap/database";
import {
  EVENTS_EPOCH,
  readEvents,
  SKILL_REACH_RECORD_TYPE,
} from "@synap/database/read-events";
import { oweEvent } from "@synap/events";

import { isPodAdmin } from "../../utils/workspace-role.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = typeof db | Tx;

/** A thing that moved, and the space it left (null: it was pod-wide). */
export interface Moved {
  id: string;
  home: string | null;
}

export interface OpenedRecord {
  did: "opened" | "undone";
  skill: Moved & { scope: string | null };
  /** The spaces that had the skill before. */
  spaces: string[];
  containers: Moved[];
  tools: Moved[];
  servers: Moved[];
  keys: Moved[];
  /** Everything the capability held then, moved or not. */
  parts: string[];
  /** `shared`: the opening itself shared it with its space. */
  siblings: Array<{
    id: string;
    home: string;
    scope: string | null;
    shared: boolean;
  }>;
}

/** Owed in the move's own transaction; dispatch it once committed. */
export const recordReach = (
  tx: Tx,
  p: { userId: string; record: OpenedRecord }
) =>
  oweEvent(tx, {
    id: randomUUID(),
    at: new Date(),
    type: SKILL_REACH_RECORD_TYPE,
    subjectType: "skill",
    action: "update",
    subjectId: p.record.skill.id,
    userId: p.userId,
    data: { ...p.record },
    source: "system",
    delivery: "log",
  });

export interface Opened {
  record: OpenedRecord;
  by: string;
  at: Date;
}

/** The skill's last opening, unless it was undone since. */
export async function lastOpening(
  reader: Reader,
  skillId: string
): Promise<Opened | null> {
  const since =
    EVENTS_EPOCH; /* read-guard: one skill's own rows, however old */
  const [last] = await readEvents(
    { types: [SKILL_REACH_RECORD_TYPE], since },
    (ev) =>
      reader
        .select({ record: ev.c.data, by: ev.c.userId, at: ev.c.timestamp })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.subjectType, "skill"),
            eq(ev.c.subjectId, skillId)
          )
        )
        .orderBy(desc(ev.c.timestamp))
        .limit(1)
  );
  if (!last) return null;
  const record = last.record as unknown as OpenedRecord;
  return record.did === "opened" ? { ...last, record } : null;
}

/**
 * Who may undo it: whoever could open it, judged today. The owner of every
 * space something left or that had the skill; for a person's own skill, that
 * person too. One that no space had is that person's, or a pod admin's.
 */
export async function mayUndoOpening(
  reader: Reader,
  opened: Opened,
  p: { userId: string; skillOwnerId: string | null }
): Promise<boolean> {
  const { record } = opened;
  if (record.skill.scope === "user" && p.skillOwnerId !== p.userId)
    return false;
  if (opened.by === p.userId) return true;
  const homes = new Set(
    [
      record.skill,
      ...record.containers,
      ...record.tools,
      ...record.servers,
      ...record.siblings,
    ]
      .flatMap((m) => m.home ?? [])
      .concat(record.spaces)
  );
  for (const home of homes)
    if (
      (await getWorkspaceMembership(reader, home, p.userId))?.role !== "owner"
    )
      return false;
  return (
    homes.size > 0 ||
    record.skill.scope === "user" ||
    (await isPodAdmin(p.userId))
  );
}

export interface SkillOpening {
  skillName: string;
  at: Date;
  by: { id: string; name: string | null };
  /** It was one person's own skill. */
  own: boolean;
  /** The spaces that had it, by name: only those the reader is in. */
  spaces: Array<{ id: string; name: string }>;
  /** How many more there are, which the reader is not in. */
  privateSpaces: number;
  mayUndo: boolean;
}

/** What the skill's page says of it; null for one that may not know, too. */
export async function readSkillOpening(p: {
  skillId: string;
  userId: string;
}): Promise<SkillOpening | null> {
  const [skill] = await db
    .select({ name: skills.name, scope: skills.scope, ownerId: skills.userId })
    .from(skills)
    .where(eq(skills.id, p.skillId))
    .limit(1);
  if (skill?.scope !== "pod") return null;
  const opened = await lastOpening(db, p.skillId);
  if (!opened) return null;
  const mayUndo = await mayUndoOpening(db, opened, {
    userId: p.userId,
    skillOwnerId: skill.ownerId,
  });
  if (!mayUndo && !(await isPodAdmin(p.userId))) return null;
  const { spaces } = opened.record;
  const known = spaces.length
    ? await db
        .select({ id: workspaces.id, name: workspaces.name })
        .from(workspaces)
        .where(
          and(
            inArray(workspaces.id, spaces),
            inArray(workspaces.id, memberWorkspaceIds(p.userId))
          )
        )
    : [];
  const [by] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, opened.by))
    .limit(1);
  return {
    skillName: skill.name,
    at: opened.at,
    by: { id: opened.by, name: by?.name ?? null },
    own: opened.record.skill.scope === "user",
    spaces: known,
    privateSpaces: spaces.length - known.length,
    mayUndo,
  };
}
