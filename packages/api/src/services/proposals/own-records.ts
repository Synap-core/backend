/**
 * WHOSE OWN RECORDS A REQUEST TOUCHES — read at filing, so a request about
 * records only their owner reads is that person's alone
 * (`personal-proposal-targets.ts`, @synap/database): nobody else reads its
 * content, nobody else decides it, so its result is written as theirs.
 *
 * Every id the request or one of its operations names is judged, by ONE
 * function ({@link ownerAloneNow}): who else reads that thing NOW, by its own
 * read rule, whatever space the request names.
 *  - a thing that exists (a record or a file, a document, a session, a
 *    project, a view, a relation, a role, a channel, an artifact; a track
 *    through its project): its owner's when it lies in no space and nobody
 *    but its owner reads it; one in a space, or one a role, a project or its
 *    home space shares, is read by others and leaves the request as it was.
 *    An owner that is an agent stands for its person; an agent with no
 *    person owns nothing alone, so the pod's admins decide as for any other;
 *  - a thing that exists and cannot be judged (a missing or foreign id): the
 *    asker's, in a space too;
 *  - a new thing: its space's when it is made in one, else the asker's;
 *  - configuration (a skill, a kind, a personality, a rule…, in a plan the
 *    operations named in {@link CONFIG_OPS}) is NOT a private thing: one a
 *    person owns (their own skill, kind or personality, read from its row)
 *    is theirs; any other, a new one, or one that cannot be read is the
 *    space's, in no space the admins' to decide, never the asker's alone.
 *    Any other operation names what it touches, or is the asker's.
 *
 * One person's own things make the whole request theirs. The own things of
 * more than one person make it nobody's to approve (`SEVERAL_PEOPLE`): only
 * refused, as approving would write half of it for each.
 *
 * All the ids of one request are read together: one read per kind of thing,
 * one for the people, and one statement per kind for who reads them
 * (`readersAmong`, the door `readByAll` asks, `utils/read-by-all.ts`).
 *
 * Returns the person, `SEVERAL_PEOPLE`, `null` when every part is read by
 * others (nobody's alone), or `undefined` when the request is not one this
 * reads. A failed read throws: the filing door files it unread (its
 * person's).
 */

import {
  artifacts,
  channels,
  db,
  documents,
  entities,
  entityFacets,
  eq,
  focusSessions,
  inArray,
  mayTouchOwnRecords,
  ne,
  personalities,
  personsOfOwners,
  profiles,
  skills,
  drizzleSql,
  projects,
  projectTracks,
  relations,
  SEVERAL_PEOPLE,
  users,
  views,
  type SQL,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { readersAmong } from "../../utils/read-by-all.js";

type Reader = Pick<typeof db, "select">;

/**
 * Plan operations that change the pod's CONFIGURATION, not a record: they
 * are the space's. Every other operation names what it touches
 * ({@link ID_FIELDS}), or is its asker's, so an operation this list does not
 * know is never taken for nobody's.
 */
const CONFIG_OPS = new Set([
  "create_skill",
  "create_automation",
  "create_rule",
  "create_playbook",
  "create_workspace",
  "define_kind",
  "declare_lifecycle",
  "create_cell",
  "bind_renderer",
  "update_skill",
  "update_automation",
  "update_rule",
  "update_playbook",
]);

/** Plan operations that make something new (named ids aside). */
const CREATE_OPS = new Set([
  "create_entity",
  "create_relation",
  "create_link",
  "create_view",
  "create_session",
  "create_document",
  "create_project",
  "create_track",
]);

/**
 * The kinds of things a request can name, with their owner and space: the
 * access registry's `ownerPrivate` tables (a file is a record). Who reads one
 * is asked through `readersAmong`, by the same kind.
 */
const KINDS_OF = {
  entity: {
    table: entities,
    owner: entities.userId,
    space: entities.workspaceId,
  },
  document: {
    table: documents,
    owner: documents.userId,
    space: documents.workspaceId,
  },
  relation: {
    table: relations,
    owner: relations.userId,
    space: relations.workspaceId,
  },
  facet: {
    table: entityFacets,
    owner: entityFacets.userId,
    space: entityFacets.workspaceId,
  },
  session: {
    table: focusSessions,
    owner: focusSessions.userId,
    space: focusSessions.workspaceId,
  },
  project: {
    table: projects,
    owner: projects.userId,
    space: projects.workspaceId,
  },
  view: { table: views, owner: views.userId, space: views.workspaceId },
  channel: {
    table: channels,
    owner: channels.userId,
    space: channels.workspaceId,
  },
  artifact: {
    table: artifacts,
    owner: artifacts.userId,
    space: artifacts.workspaceId,
  },
} as const;

/** Each kind's table as one plain shape: a read over any kind is typed once. */
const KINDS = KINDS_OF as Record<
  keyof typeof KINDS_OF,
  {
    table: PgTable & { id: AnyPgColumn };
    owner: AnyPgColumn;
    space: AnyPgColumn;
  }
>;

/**
 * Configuration that may be one person's own, with its owner and when it is
 * theirs. A setting is never a private thing: one that is not a person's own,
 * or cannot be read, is the admins' to decide, never the asker's alone.
 */
const SETTINGS_OF = {
  skill: {
    table: skills,
    owner: skills.userId,
    ownersOnly: drizzleSql<boolean>`${skills.scope} = 'user'`,
  },
  profile: {
    table: profiles,
    owner: profiles.userId,
    ownersOnly: drizzleSql<boolean>`${profiles.scope} = 'user'`,
  },
  personality: {
    table: personalities,
    owner: personalities.ownerUserId,
    ownersOnly: drizzleSql<boolean>`${personalities.scope} = 'person'`,
  },
} as const;
const SETTINGS = SETTINGS_OF as Record<
  keyof typeof SETTINGS_OF,
  {
    table: PgTable & { id: AnyPgColumn };
    owner: AnyPgColumn;
    ownersOnly: SQL<boolean>;
  }
>;
export type SettingKind = keyof typeof SETTINGS;

/** A setting a request names. */
interface SettingRef {
  kind: SettingKind;
  id: string;
}

/** A kind of thing a request can name; a track is read through its project. */
export type NamedKind = keyof typeof KINDS | "track";

/** A thing a request names. */
export interface ThingRef {
  kind: NamedKind;
  id: string;
}

/**
 * What one thing is, read now: one person's alone (`own`), read by others
 * or nobody's alone (`shared`), or not found (`unread`).
 */
export type ThingReading = "shared" | "unread" | { own: string };

/**
 * One part of a request: a thing it names (read with the others), a new
 * thing (its space's when made in one), the space's own (configuration or a
 * new thing filed for a space), or a thing that cannot be judged (the
 * asker's).
 */
type Part =
  { ref: ThingRef } | { setting: SettingRef } | "new" | "space" | "unread";

const keyOf = (r: ThingRef | SettingRef) => `${r.kind}:${r.id}`;

/** The request kinds that name a thing of their own kind. */
const TARGET_KINDS: Record<string, NamedKind> = {
  entity: "entity",
  document: "document",
  relation: "relation",
  focus_session: "session",
  project: "project",
  view: "view",
  whiteboard: "view",
  channel: "channel",
  artifact: "artifact",
  track: "track",
};

/**
 * The fields a payload or an operation names an EXISTING thing with, and
 * its kind: each is judged where it is now (a list field names several).
 */
const ID_FIELDS: Record<string, NamedKind> = {
  entityId: "entity",
  existingEntityId: "entity",
  toEntityId: "entity",
  subjectEntityId: "entity",
  sourceEntityId: "entity",
  targetEntityId: "entity",
  winnerId: "entity",
  loserId: "entity",
  fromId: "entity",
  toId: "entity",
  entityIds: "entity",
  evidenceEntityIds: "entity",
  sessionId: "session",
  fromSessionId: "session",
  toSessionId: "session",
  parentSessionId: "session",
  blockedBySessionIds: "session",
  projectId: "project",
  existingProjectId: "project",
  trackId: "track",
  toTrackId: "track",
  parentGoalId: "track",
  blockedByTrackIds: "track",
  viewId: "view",
  documentId: "document",
};

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/** A named thing, or "unread" when the id is not one. */
function named(kind: NamedKind, id: unknown): Part {
  const v = str(id);
  return v && isUuid(v) ? { ref: { kind, id: v } } : "unread";
}

/** A named setting, or the space's when the id is not one. */
function setting(kind: SettingKind, id: unknown): Part {
  const v = str(id);
  return v && isUuid(v) ? { setting: { kind, id: v } } : "space";
}

/**
 * Whose each setting is: `{ own }` for a person's own (an agent owner stands
 * for its person), `"space"` for any other or one not found.
 */
export async function settingOwners(
  refs: readonly SettingRef[],
  reader: Reader = db
): Promise<Map<string, { own: string } | "space">> {
  const out = new Map<string, { own: string } | "space">();
  const owned = new Map<string, string>();
  for (const kind of Object.keys(SETTINGS) as SettingKind[]) {
    const ids = [
      ...new Set(refs.filter((r) => r.kind === kind).map((r) => r.id)),
    ];
    const t = SETTINGS[kind];
    for (let i = 0; i < ids.length; i += 500) {
      const rows = (await reader
        .select({ id: t.table.id, owner: t.owner, mine: t.ownersOnly })
        .from(t.table)
        .where(inArray(t.table.id, ids.slice(i, i + 500)))) as Array<{
        id: string;
        owner: string | null;
        mine: boolean;
      }>;
      for (const row of rows)
        if (row.mine && row.owner)
          owned.set(keyOf({ kind, id: row.id }), row.owner);
    }
  }
  const personOf = await personsOfOwners(reader, [...owned.values()]);
  for (const r of refs) {
    const owner = owned.get(keyOf(r));
    const person = owner ? personOf.get(owner) : undefined;
    out.set(keyOf(r), person ? { own: person } : "space");
  }
  return out;
}

/** Is this setting one person's own (the judgment {@link settingOwners} makes)? */
export async function isOwnSetting(
  kind: SettingKind,
  id: string,
  reader: Reader = db
): Promise<boolean> {
  const ref = { kind, id };
  return (await settingOwners([ref], reader)).get(keyOf(ref)) !== "space";
}

/** Every existing thing an object names in {@link ID_FIELDS}. */
function namedIn(o: Record<string, unknown>): Part[] {
  const parts: Part[] = [];
  for (const [field, kind] of Object.entries(ID_FIELDS)) {
    const v = o[field];
    if (Array.isArray(v)) parts.push(...v.map((id) => named(kind, id)));
    else if (str(v) !== undefined) parts.push(named(kind, v));
  }
  return parts;
}

/** A new thing filed for a space others read? */
function filedForASpace(p: Record<string, unknown>): boolean {
  return [
    p.resolvedWorkspaceId,
    p.resolvedHomeWorkspaceId,
    p.homeWorkspaceId,
    p.targetWorkspaceId,
    p.workspaceId,
  ].some((v) => str(v) !== undefined);
}

/** A new thing: its space's when filed for one, else a new private one. */
function newPart(p: Record<string, unknown>): Part {
  return filedForASpace(p) ? "space" : "new";
}

/**
 * WHO ELSE READS IT NOW, for any ids of any known kinds, by each thing's own
 * read rule: `{ own }` when only its owner reads it (an agent owner stands
 * for its person), `"shared"` when it lies in a space, somebody else reads
 * it, or its owner stands for no person (an agent nobody owns: the pod's
 * admins decide it), `"unread"` when it does not exist. One read per kind,
 * one for the people, one statement per kind for who reads, whatever the
 * count.
 */
export async function ownerAloneNow(
  refs: readonly ThingRef[],
  reader: Reader = db
): Promise<Map<string, ThingReading>> {
  const out = new Map<string, ThingReading>();
  const byKind = new Map<keyof typeof KINDS, Map<string, string[]>>();
  const ask = (kind: keyof typeof KINDS, id: string, key: string) => {
    const ids = byKind.get(kind) ?? new Map<string, string[]>();
    ids.set(id, [...(ids.get(id) ?? []), key]);
    byKind.set(kind, ids);
  };

  // A track is its project's.
  const tracks = refs.filter((r) => r.kind === "track" && isUuid(r.id));
  const projectOf = new Map<string, string>();
  for (let i = 0; i < tracks.length; i += 500) {
    const rows = await reader
      .select({ id: projectTracks.id, projectId: projectTracks.projectId })
      .from(projectTracks)
      .where(
        inArray(
          projectTracks.id,
          tracks.slice(i, i + 500).map((t) => t.id)
        )
      );
    for (const r of rows) if (r.projectId) projectOf.set(r.id, r.projectId);
  }

  for (const r of refs) {
    const key = keyOf(r);
    out.set(key, "unread");
    if (!isUuid(r.id)) continue;
    if (r.kind === "track") {
      const project = projectOf.get(r.id);
      if (project) ask("project", project, key);
    } else ask(r.kind, r.id, key);
  }

  // Where each thing lies, and whose it is.
  const lone = new Map<keyof typeof KINDS, Map<string, string>>();
  for (const [kind, ids] of byKind) {
    const t = KINDS[kind];
    const all = [...ids.keys()];
    for (let i = 0; i < all.length; i += 500) {
      const rows = (await reader
        .select({ id: t.table.id, owner: t.owner, space: t.space })
        .from(t.table)
        .where(inArray(t.table.id, all.slice(i, i + 500)))) as Array<{
        id: string;
        owner: string | null;
        space: string | null;
      }>;
      for (const row of rows) {
        const id = String(row.id);
        if (!row.owner) continue;
        if (row.space) {
          for (const key of ids.get(id) ?? []) out.set(key, "shared");
        } else {
          lone.set(kind, (lone.get(kind) ?? new Map()).set(id, row.owner));
        }
      }
    }
  }
  if (lone.size === 0) return out;

  // The people, once; an owner stands for its person.
  const people = (
    await reader
      .select({ id: users.id })
      .from(users)
      .where(ne(users.userType, "agent"))
  ).map((u) => u.id);
  const owners = [...lone.values()].flatMap((m) => [...m.values()]);
  const personOf = await personsOfOwners(reader, owners);

  for (const [kind, owned] of lone) {
    const readers = await readersAmong(kind, [...owned.keys()], people, reader);
    for (const [id, owner] of owned) {
      const person = personOf.get(owner);
      const others = [...(readers.get(id) ?? [])].filter(
        (p) => p !== person && p !== owner
      );
      const reading: ThingReading =
        !person || others.length > 0 ? "shared" : { own: person };
      for (const key of byKind.get(kind)?.get(id) ?? []) out.set(key, reading);
    }
  }
  return out;
}

/** The record a role is on. */
async function facetRecord(
  reader: Reader,
  p: Record<string, unknown>
): Promise<Part> {
  if (str(p.entityId)) return named("entity", p.entityId);
  const facetId = str(p.facetId);
  if (!facetId || !isUuid(facetId)) return "unread";
  const [row] = await reader
    .select({ entityId: entityFacets.entityId })
    .from(entityFacets)
    .where(eq(entityFacets.id, facetId))
    .limit(1);
  return row ? named("entity", row.entityId) : "unread";
}

/** One plan operation's parts: what it names, and what it makes. */
function opParts(op: Record<string, unknown>): Part[] {
  const kind = String(op.op ?? "");
  if (kind === "bind_renderer") {
    // Configuration; an existing view it names is judged. A playbook is
    // never one person's own (pod-wide or its space's).
    const target = obj(op.target);
    return target?.kind === "view" && str(target.id)
      ? [named("view", target.id)]
      : ["space"];
  }
  // An existing setting is judged by its own row; the rest is the space's.
  if (kind === "update_skill") return [setting("skill", op.skillId)];
  if (kind === "declare_lifecycle" && str(op.profileId)) {
    return [setting("profile", op.profileId)];
  }
  if (CONFIG_OPS.has(kind)) return ["space"];
  const names = namedIn(op);
  if (CREATE_OPS.has(kind)) {
    // A record it takes rather than makes is only that record.
    if (kind === "create_entity" && str(op.existingEntityId)) return names;
    if (kind === "create_project" && str(op.existingProjectId)) return names;
    return [newPart(op), ...names];
  }
  // An update or a removal names what it touches; one that names nothing,
  // or an operation this list does not know, is its asker's.
  return names.length > 0 ? names : ["unread"];
}

/**
 * The operations as they will be APPLIED: a revision writes the top list,
 * so it is read before the copy kept in `data.data`.
 */
function operationsOf(
  data: Record<string, unknown>,
  p: Record<string, unknown>
): unknown[] | null {
  if (Array.isArray(data.operations)) return data.operations;
  return Array.isArray(p.operations) ? p.operations : null;
}

async function partsOf(
  request: {
    targetType: string | null;
    proposalType: string | null;
    targetId: string;
    data: Record<string, unknown>;
  },
  reader: Reader
): Promise<Part[]> {
  const data = request.data;
  const p = obj(data.data) ?? data;
  // A plan, a capture graph, an import: part by part.
  const ops = operationsOf(data, p);
  if (ops) return ops.flatMap((raw) => opParts(obj(raw) ?? {}));
  // A pack of record changes: each item's record.
  const items = Array.isArray(data.items) ? data.items : p.items;
  if (Array.isArray(items)) {
    return items.map((raw) => {
      const item = obj(raw) ?? {};
      return named("entity", item.id ?? item.ref);
    });
  }
  const create = request.proposalType === "create";
  const target = p.id ?? request.targetId;
  // Records a filing or a removal names in a list (`entityIds`).
  const listed = [
    ...namedIn({ entityIds: p.entityIds }),
    ...(p === data ? [] : namedIn({ entityIds: data.entityIds })),
  ];
  switch (request.targetType) {
    case "facet":
      return [await facetRecord(reader, p)];
    case "relation":
    case "link": {
      // It takes the records at its ends where it puts them.
      const parts: Part[] = [
        ...["sourceEntityId", "targetEntityId", "fromId", "toId", "entityId"]
          .filter((k) => str(p[k]) !== undefined)
          .map((k) => named("entity", p[k])),
        ...listed,
      ];
      if (!create && request.targetType === "relation") {
        parts.push(named("relation", target));
      }
      return parts.length > 0 ? parts : [create ? newPart(p) : "unread"];
    }
    case "entity":
      if (create) return [newPart(p), ...listed];
      if (request.proposalType === "merge") {
        return [named("entity", p.winnerId), named("entity", p.loserId)];
      }
      return [named("entity", target), ...listed];
    case "project":
      // A project's filing names its records too.
      return create
        ? [newPart(p), ...listed]
        : [named("project", p.projectId ?? target), ...listed];
    case "whiteboard":
      return [named("view", p.viewId ?? target)];
    case "skill":
    case "profile":
    case "personality":
      // A new setting is the space's; an existing one is judged by its row.
      return create ? ["space"] : [setting(request.targetType, target)];
    default: {
      const kind = TARGET_KINDS[request.targetType ?? ""];
      if (!kind) return ["unread"];
      return create ? [newPart(p)] : [named(kind, target)];
    }
  }
}

/** What a request filed in a space names that the space's gates judge. */
const GATED_IN_SPACE: ReadonlySet<NamedKind> = new Set([
  "entity",
  "document",
  "session",
]);

export async function personWhoseOwnRecordsRequestTouches(
  request: {
    workspaceId: string | null;
    targetType: string | null;
    proposalType: string | null;
    targetId: string;
    data: Record<string, unknown>;
    asUserId: string;
  },
  reader: Reader = db,
  /**
   * `existingOnly`: count only things that exist (a record, a setting) and
   * are one person's own, never what is new or cannot be judged (its asker's).
   */
  opts: { existingOnly?: boolean } = {}
): Promise<string | null | undefined> {
  if (!mayTouchOwnRecords(request)) return undefined;
  const inNoSpace = request.workspaceId === null;
  const parts = await partsOf(request, reader);
  // In a space, what the space's own gates judge is never one person's
  // request: a record (`record-gate.ts`: who may open it, its owner's rung,
  // the space deciding what enters it), a document (its read floor keeps its
  // text from a reader who may not read it, and its edit floor at the approval), a
  // session (the session rung and its redaction), and a part that cannot be
  // judged (the gate makes it wait).
  const gated = (part: Part) =>
    !inNoSpace &&
    (part === "unread" ||
      (typeof part === "object" &&
        "ref" in part &&
        GATED_IN_SPACE.has(part.ref.kind)));
  const readings = await ownerAloneNow(
    parts.flatMap((p) =>
      typeof p === "object" && "ref" in p && !gated(p) ? [p.ref] : []
    ),
    reader
  );
  const settings = await settingOwners(
    parts.flatMap((p) =>
      typeof p === "object" && "setting" in p ? [p.setting] : []
    ),
    reader
  );
  const owners = new Set<string>();
  let askers = false;
  for (const part of parts) {
    if (part === "space") continue;
    if (part === "new") {
      // Made in a space, it is the space's.
      if (inNoSpace && !opts.existingOnly) askers = true;
      continue;
    }
    if (typeof part === "object" && "setting" in part) {
      // A setting is a person's own or the admins': never the asker's alone.
      const owner = settings.get(keyOf(part.setting));
      if (owner && owner !== "space") owners.add(owner.own);
      continue;
    }
    if (gated(part)) continue;
    // A thing that cannot be judged is its asker's.
    const reading =
      part === "unread"
        ? "unread"
        : (readings.get(keyOf(part.ref)) ?? "unread");
    if (reading === "shared") continue;
    if (reading === "unread") askers = askers || !opts.existingOnly;
    else owners.add(reading.own);
  }
  if (askers) {
    const [asker] = await reader
      .select({ userType: users.userType, person: users.createdByUserId })
      .from(users)
      .where(eq(users.id, request.asUserId))
      .limit(1);
    // An agent nobody owns asks for nobody: the pod's admins decide.
    const person =
      asker?.userType === "agent" ? (asker.person ?? null) : request.asUserId;
    if (person) owners.add(person);
  }
  // Nothing of anybody's own: nobody's alone. In a space, a request with no
  // setting carries no reading: the space's gates judge it at each read.
  if (owners.size === 0) {
    return inNoSpace || Object.hasOwn(SETTINGS, request.targetType ?? "")
      ? null
      : undefined;
  }
  return owners.size === 1 ? [...owners][0]! : SEVERAL_PEOPLE;
}
