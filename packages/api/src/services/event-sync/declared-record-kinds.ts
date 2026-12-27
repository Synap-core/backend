/**
 * Declared record kinds — a connected service brings in ANY kind a tool row
 * declares, by data alone (decision D7 of the sources design: a generic
 * `record` shape, any declared kind plus field paths).
 *
 * A tool row declares one kind per key, `metadata.sync.kinds["record.<kind>"]`,
 * with a `mapping` of shape `record` / form `declared` (`sync-mapping.ts`). No
 * code registers it: the runner asks `syncKindsFor` for the handlers of a row,
 * and each declared key is run by the SAME runner (`connection-sync.ts`: leases,
 * cursors, dedup, first run proposed, steady run through the connection's
 * rule) through the same declared-mapping read and writer
 * (`declared-sync-kind.ts`, `shape-writers.ts`).
 *
 * What is added here, and only here:
 *   - the handler of one declared key (built from the row, never registered);
 *   - WHERE the records land, per connection and kind (`resolveLanding`): the
 *     space the person chose, else the space the tool row is used in, else the
 *     one space the connection's owner can write to that has the kind. The kind
 *     must already exist there and declare every property the mapping fills,
 *     and the owner must be able to write there on EVERY run. Else the sync
 *     kind fails with a named reason: nothing is created, nothing is read, and
 *     nothing is written elsewhere;
 *   - typed values: each property is converted STRICTLY to the type the kind
 *     declares for it; a value that does not convert is left out;
 *   - the refresh of a changed record, which never overwrites a person's edit.
 *
 * "Who brings kind X" is read from the keys alone (`declaredRecordKinds`,
 * `@synap-core/types/capability-intents`).
 */

import { createHash } from "node:crypto";
import {
  and,
  asc,
  drizzleSql,
  entityIdentitySignals,
  inArray,
  not,
  registerIdentitySignals,
  membershipHolderIds,
  entities,
  entityExternalLinks,
  eq,
  getDb,
  isNull,
  ProfileResolutionService,
  tools,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import {
  declaredRecordKinds,
  recordKindOfIntakeKey,
} from "@synap-core/types/capability-intents";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { accessScopeWhere } from "../../utils/project-scope.js";
import { sameAsSignals } from "./same-as.js";
import { fetchDeclaredPage, mapDeclaredItems } from "./declared-sync-kind.js";
import {
  SyncReadError,
  getSyncKinds,
  type KindLanding,
  type SyncKindContext,
  type SyncKindHandler,
  type SyncWriteTx,
} from "./sync-kind-registry.js";
import {
  isDeclaredValueType,
  isScaledSource,
  readKindMapping,
  type DeclaredRecordMapping,
  type DeclaredValueType,
  type IntakeRule,
} from "./sync-mapping.js";
import type { SyncGraphEntity } from "./sync-graph.js";

/** The keys of a tool row's `metadata.sync.kinds` that declare a record. */
export function declaredRecordKeys(
  toolMetadata: Record<string, unknown> | null | undefined
): string[] {
  const sync = toolMetadata?.sync;
  const kinds =
    sync && typeof sync === "object"
      ? (sync as { kinds?: unknown }).kinds
      : undefined;
  if (!kinds || typeof kinds !== "object" || Array.isArray(kinds)) return [];
  return Object.keys(kinds).filter(
    (key) => recordKindOfIntakeKey(key) !== undefined
  );
}

/** The kinds a tool row brings in as records: "who brings kind X" asks this. */
export function recordKindsOfTool(
  toolMetadata: Record<string, unknown> | null | undefined
): string[] {
  return declaredRecordKinds(declaredRecordKeys(toolMetadata));
}

// ── What the pod says about spaces and kinds (a seam: tests replace it) ─────────

export interface RecordKindProperty {
  slug: string;
  /** `property_defs.value_type`. */
  valueType: string;
  /** This property IS the kind's lifecycle (its status): a source never fills it. */
  isLifecycle: boolean;
}

export const recordKindLookup = {
  /**
   * The properties the kind declares where `workspaceId` looks (null = no
   * space lens: a pod-level kind), or `null` when the kind does not exist there
   * (not a kind, not visible, or retired).
   */
  async properties(
    slug: string,
    workspaceId: string | null,
    userId: string
  ): Promise<RecordKindProperty[] | null> {
    const profiles = new ProfileResolutionService(await getDb());
    const profile = await profiles.resolveProfile(slug, userId, workspaceId);
    if (!profile || profile.profileKind !== "kind") return null;
    const properties = await profiles.getEffectiveProperties(
      profile.id,
      workspaceId
    );
    return properties.map((p) => ({
      slug: p.slug,
      valueType: p.valueType,
      isLifecycle: p.isLifecycle === true,
    }));
  },

  /**
   * Every live space the person can write in: an editor+ member, or its owner
   * with no member row. Read through the holder (`membershipHolderIds`): an
   * agent's seat is its person's, so a connection an agent owns resolves to
   * its person's access.
   */
  async writableSpaces(userId: string): Promise<string[]> {
    const database = await getDb();
    const members = await database
      .select({
        id: workspaceMembers.workspaceId,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          inArray(workspaceMembers.userId, membershipHolderIds(userId)),
          isNull(workspaces.archivedAt)
        )
      );
    const owned = await database
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(
          inArray(workspaces.ownerId, membershipHolderIds(userId)),
          isNull(workspaces.archivedAt)
        )
      );
    const memberOf = new Set(members.map((m) => m.id));
    return [
      ...members.filter((m) => isSpaceWriteRole(m.role)).map((m) => m.id),
      ...owned.map((w) => w.id).filter((id) => !memberOf.has(id)),
    ];
  },

  /**
   * The live spaces the person can write in that HOME the kind: its row's own
   * home column (`profiles.workspace_id`) is that space, the same "the space's
   * own row" the slug resolver ranks first. A pod-wide kind resolves in every
   * space, but it is homed in one.
   */
  async homeSpaces(slug: string, userId: string): Promise<string[]> {
    const profiles = new ProfileResolutionService(await getDb());
    const homes: string[] = [];
    for (const space of await this.writableSpaces(userId)) {
      const profile = await profiles.resolveProfile(slug, userId, space);
      if (profile?.profileKind === "kind" && profile.workspaceId === space) {
        homes.push(space);
      }
    }
    return homes;
  },

  /** The names of these spaces, by id (a space no longer there has none). */
  async spaceNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await (
      await getDb()
    )
      .select({ id: workspaces.id, name: workspaces.name })
      .from(workspaces)
      .where(inArray(workspaces.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  },

  /** The same floor as `assertWorkspaceWrite`: editor+ member, or owner with no member row. */
  async canWrite(userId: string, workspaceId: string): Promise<boolean> {
    return (await this.writableSpaces(userId)).includes(workspaceId);
  },
};

// ── The declaration this context runs ───────────────────────────────────────────

/**
 * The declared record mapping this context runs. An invalid declaration, a
 * mapping of another shape under a `record.<kind>` key, a mapping that names a
 * different kind than its key, or no mapping at all THROWS a `validation` read
 * failure: the kind fails where the person sees it and nothing runs instead.
 */
export function declaredRecordRead(
  ctx: Pick<
    SyncKindContext,
    "provider" | "kind" | "toolMetadata" | "connectionSync"
  >
): { mapping: DeclaredRecordMapping; exclude: IntakeRule[] } {
  const read = readKindMapping(
    ctx.provider,
    ctx.kind,
    ctx.toolMetadata,
    ctx.connectionSync?.intake
  );
  if (read.status === "invalid") {
    throw new SyncReadError(read.message, read.verb, {
      errorClass: "validation",
    });
  }
  const slug = recordKindOfIntakeKey(ctx.kind);
  if (read.status === "none") {
    throw new SyncReadError(
      `${ctx.provider} declares ${ctx.kind} but no mapping for it`,
      ctx.kind,
      { errorClass: "validation" }
    );
  }
  const { mapping } = read;
  if (mapping.form !== "declared" || mapping.record.kind !== slug) {
    throw new SyncReadError(
      `The mapping of ${ctx.provider} ${ctx.kind} must be a declared record of kind ${slug}`,
      mapping.read.verb,
      { errorClass: "validation" }
    );
  }
  return { mapping, exclude: read.exclude };
}

// ── Where the records land ──────────────────────────────────────────────────────

export type RecordLanding = KindLanding;

/** The space the person chose for this connection's kind, if any (`intake.space`). */
export function chosenSpaceOf(intake: unknown): string | null {
  const space =
    intake && typeof intake === "object"
      ? (intake as { space?: unknown }).space
      : undefined;
  return typeof space === "string" && space ? space : null;
}

/** The kind exists in `workspaceId` and declares what the mapping fills; else throws. */
function checkKind(
  properties: RecordKindProperty[],
  mapping: DeclaredRecordMapping,
  workspaceId: string | null
): RecordLanding {
  const { kind } = mapping.record;
  const byslug = new Map(properties.map((p) => [p.slug, p.valueType]));
  const undeclared = Object.keys(mapping.record.properties).filter(
    (slug) => !byslug.has(slug)
  );
  if (undeclared.length > 0) {
    throw new SyncReadError(
      `The kind "${kind}" does not declare ${undeclared.join(", ")}: nothing was read or written`,
      mapping.read.verb,
      { errorClass: "validation" }
    );
  }
  const lifecycle = new Set(
    properties.filter((p) => p.isLifecycle).map((p) => p.slug)
  );
  const status = Object.keys(mapping.record.properties).filter((slug) =>
    lifecycle.has(slug)
  );
  if (status.length > 0) {
    // A status moves through its one door (`moveStatus`), never by a source's
    // field: refused for creation and for refresh alike, both write only what
    // the mapping fills.
    throw new SyncReadError(
      `The property ${status.join(", ")} is the status of the kind "${kind}": a source cannot fill it, a status moves through its own door`,
      mapping.read.verb,
      { errorClass: "validation" }
    );
  }
  const valueTypes = new Map<string, DeclaredValueType>();
  for (const [slug, source] of Object.entries(mapping.record.properties)) {
    const type = byslug.get(slug);
    if (!isDeclaredValueType(type)) {
      throw new SyncReadError(
        `The property "${slug}" of the kind "${kind}" is a ${String(type)}: a source fills text, numbers, booleans and dates only`,
        mapping.read.verb,
        { errorClass: "validation" }
      );
    }
    if (isScaledSource(source) && type !== "number") {
      throw new SyncReadError(
        `The property "${slug}" of the kind "${kind}" is a ${type}: a scaled value fills a number only`,
        mapping.read.verb,
        { errorClass: "validation" }
      );
    }
    valueTypes.set(slug, type);
  }
  return { workspaceId, valueTypes };
}

/**
 * The spaces the owner can write in that have the kind: where a person may
 * choose to land it. A failed lookup throws; it never reads as "none".
 */
export async function landingCandidates(
  kind: string,
  owner: string
): Promise<Array<{ space: string; found: RecordKindProperty[] }>> {
  const candidates: Array<{ space: string; found: RecordKindProperty[] }> = [];
  for (const space of await recordKindLookup.writableSpaces(owner)) {
    const found = await recordKindLookup.properties(kind, space, owner);
    if (found !== null) candidates.push({ space, found });
  }
  return candidates;
}

/** What the order below finds, before anyone judges it (the ONE copy of the order). */
export type LandingSearch =
  | {
      via: "named";
      space: string;
      /** The person chose it (`intake.space`), else it is the tool row's space. */
      chosen: boolean;
      writable: boolean;
      /** The kind's properties there; null = no such kind (or not looked up: not writable). */
      found: RecordKindProperty[] | null;
    }
  | { via: "pod"; found: RecordKindProperty[] }
  | {
      via: "spaces";
      candidates: Array<{ space: string; found: RecordKindProperty[] }>;
    };

/**
 * Where ONE connection's records of the kind are looked for, in this order:
 *   1. the space the person chose (`intake.space`);
 *   2. else the space the tool row is used in;
 *   3. else (a pod-wide row) the kind where no space lens applies, when it is
 *      a pod-level kind;
 *   4. else the spaces the connection's owner can write in that have the kind.
 * Both `resolveLanding` (the run) and the intake read of the person's choice
 * ask this, so the order exists once.
 */
export async function searchLanding(input: {
  kind: string;
  owner: string;
  chosenSpace: string | null;
  toolSpace: string | null;
}): Promise<LandingSearch> {
  const named = input.chosenSpace ?? input.toolSpace;
  if (named !== null) {
    const writable = await recordKindLookup.canWrite(input.owner, named);
    return {
      via: "named",
      space: named,
      chosen: input.chosenSpace !== null,
      writable,
      found: writable
        ? await recordKindLookup.properties(input.kind, named, input.owner)
        : null,
    };
  }
  const podLevel = await recordKindLookup.properties(
    input.kind,
    null,
    input.owner
  );
  if (podLevel !== null) return { via: "pod", found: podLevel };
  return {
    via: "spaces",
    candidates: await landingCandidates(input.kind, input.owner),
  };
}

/**
 * Where ONE connection's records of the kind land (`searchLanding`'s order).
 * A named space (1, 2) must let the owner write on THIS run, every run. No
 * space has the kind = `kind_missing`; several = `space_choice` (a space must
 * be chosen).
 */
export async function resolveLanding(
  ctx: Pick<
    SyncKindContext,
    "provider" | "kind" | "owner" | "workspaceId" | "connectionSync"
  >,
  mapping: DeclaredRecordMapping
): Promise<RecordLanding> {
  const { kind } = mapping.record;
  const verb = mapping.read.verb;
  const search = await searchLanding({
    kind,
    owner: ctx.owner,
    chosenSpace: chosenSpaceOf(ctx.connectionSync?.intake),
    toolSpace: ctx.workspaceId,
  });
  if (search.via === "named") {
    if (!search.writable) {
      throw new SyncReadError(
        `The owner of this ${ctx.provider} connection cannot write in the space chosen for "${kind}": nothing was read or written`,
        verb,
        { errorClass: "permission" }
      );
    }
    if (search.found === null) {
      throw new SyncReadError(
        `The kind "${kind}" does not exist in the space ${ctx.provider} is used in: nothing was read or written`,
        verb,
        { errorClass: "kind_missing" }
      );
    }
    return checkKind(search.found, mapping, search.space);
  }
  if (search.via === "pod") {
    // The records stay pod-wide (`workspaceId` null scopes the rule, the
    // proposal and the dedup); they are FILED for the one space that homes the
    // kind. None or several: no home, as before.
    const homes = await recordKindLookup.homeSpaces(kind, ctx.owner);
    return {
      ...checkKind(search.found, mapping, null),
      homeWorkspaceId: homes.length === 1 ? homes[0]! : null,
    };
  }
  const { candidates } = search;
  if (candidates.length === 0) {
    throw new SyncReadError(
      `The kind "${kind}" does not exist in any space the owner of this ${ctx.provider} connection can write in: nothing was read or written`,
      verb,
      { errorClass: "kind_missing" }
    );
  }
  if (candidates.length > 1) {
    throw new SyncReadError(
      `The kind "${kind}" exists in ${candidates.length} spaces the owner can write in: choose the space ${ctx.provider} brings "${kind}" into`,
      verb,
      { errorClass: "space_choice" }
    );
  }
  return checkKind(candidates[0]!.found, mapping, candidates[0]!.space);
}

/** Where a declared kind lands, as the person sees it (`connectors.intakeRules`). */
export interface LandingView {
  /**
   * The space it lands in; null with state "resolved" = a pod-level kind.
   * With state "choose" it is the named space that cannot take it now (a
   * chosen space no longer writable, or no longer holding the kind), else null.
   */
  spaceId: string | null;
  /** The person chose `spaceId` (`intake.space`). */
  chosen: boolean;
  /** Every space the owner can write in that has the kind: what they may choose. */
  candidates: Array<{ id: string; name: string }>;
  /** resolved: lands somewhere; choose: a space must be chosen; none: no space has the kind. */
  state: "resolved" | "choose" | "none";
}

/**
 * The landing of ONE connection's declared kind for the person to see,
 * through the same order the run follows (`searchLanding`). Judges only WHERE
 * (not whether the mapping's properties fit: the run says that). A lookup
 * that fails throws.
 */
export async function readLanding(input: {
  kind: string;
  owner: string;
  intake: unknown;
  toolSpace: string | null;
}): Promise<LandingView> {
  const chosenSpace = chosenSpaceOf(input.intake);
  const search = await searchLanding({
    kind: input.kind,
    owner: input.owner,
    chosenSpace,
    toolSpace: input.toolSpace,
  });
  const found =
    search.via === "spaces"
      ? search.candidates
      : await landingCandidates(input.kind, input.owner);
  const ids = found.map((c) => c.space);
  const names = await recordKindLookup.spaceNames(ids);
  const candidates = ids.map((id) => ({ id, name: names.get(id) ?? id }));
  if (search.via === "pod") {
    return { spaceId: null, chosen: false, candidates, state: "resolved" };
  }
  if (search.via === "named") {
    if (search.writable && search.found !== null) {
      return {
        spaceId: search.space,
        chosen: search.chosen,
        candidates,
        state: "resolved",
      };
    }
    return {
      spaceId: search.space,
      chosen: search.chosen,
      candidates,
      state: candidates.length === 0 ? "none" : "choose",
    };
  }
  return {
    spaceId: candidates.length === 1 ? candidates[0]!.id : null,
    chosen: false,
    candidates,
    state:
      candidates.length === 0
        ? "none"
        : candidates.length === 1
          ? "resolved"
          : "choose",
  };
}

// ── Refresh of a changed record: a person's edit is never overwritten ───────────

/**
 * What this source last wrote, as DIGESTS (never values), kept on the record's
 * own external link (`entity_external_links.sync_hash`: a column nothing else
 * reads): `t` the title, `p` each property. A field is replaced by a refresh
 * only while it still digests to what the source last wrote.
 */
export interface RecordDigests {
  t?: string;
  p: Record<string, string>;
  /**
   * A SECOND link of a record another source holds (matched by a universal
   * code, `same-as.ts`): it only fills what is empty, and its digests claim
   * only the values it wrote itself, never the ones it read.
   */
  s?: true;
}

export function digestOf(value: unknown): string {
  return createHash("sha1")
    .update(JSON.stringify(value) ?? "null")
    .digest("hex")
    .slice(0, 16);
}

export function parseDigests(
  raw: string | null | undefined
): RecordDigests | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as {
      t?: unknown;
      p?: unknown;
      v?: unknown;
      s?: unknown;
    };
    if (!v || typeof v !== "object" || v.v !== 1) return null;
    const p: Record<string, string> = {};
    if (v.p && typeof v.p === "object") {
      for (const [k, d] of Object.entries(v.p as Record<string, unknown>)) {
        if (typeof d === "string") p[k] = d;
      }
    }
    return {
      ...(typeof v.t === "string" ? { t: v.t } : {}),
      p,
      ...(v.s === true ? { s: true as const } : {}),
    };
  } catch {
    return null;
  }
}

export function serializeDigests(d: RecordDigests): string {
  return JSON.stringify({
    v: 1,
    ...(d.t ? { t: d.t } : {}),
    ...(d.s ? { s: true } : {}),
    p: d.p,
  });
}

/** What a record read from the source holds, as the text its link keeps. */
function incomingDigests(entity: {
  title: string;
  properties: Record<string, unknown>;
}): string {
  return serializeDigests({
    t: digestOf(entity.title),
    p: Object.fromEntries(
      Object.entries(entity.properties).map(([k, v]) => [k, digestOf(v)])
    ),
  });
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isEmptyValue(v: unknown): boolean {
  return v === undefined || v === null || v === "";
}

/**
 * What a matched record's refresh writes. A field is written when
 *   - it is empty on the record (the source fills it), or
 *   - it still equals what this source last wrote (its digest is kept), or,
 *     for a record no refresh has stamped yet (created by the approved first
 *     import), when nothing touched the record since the source last synced
 *     it (`untouched`, from the link's `lastSyncedAt` against the record's
 *     `updatedAt`).
 * Else a person changed it and it stays. Pure; a record read again unchanged
 * writes nothing, so it owes no fact. A property the record no longer carries
 * is left as it is (a refresh never erases). `digests` is what to store when
 * something was written.
 */
export function declaredRecordRefreshPatch(
  stored: { properties: Record<string, unknown>; title?: string | null },
  incoming: { properties: Record<string, unknown>; title: string },
  baseline: { digests: RecordDigests | null; untouched: boolean }
): {
  properties: Record<string, unknown>;
  title?: string;
  digests: RecordDigests;
} {
  const known = baseline.digests;
  const mayReplace = (current: unknown, last: string | undefined) => {
    if (isEmptyValue(current)) return true;
    if (known !== null) return last !== undefined && digestOf(current) === last;
    return baseline.untouched;
  };
  const properties: Record<string, unknown> = {};
  for (const [slug, value] of Object.entries(incoming.properties)) {
    const current = stored.properties[slug];
    if (sameValue(current, value)) continue;
    if (mayReplace(current, known?.p[slug])) properties[slug] = value;
  }
  const titleChanged =
    !sameValue(stored.title ?? null, incoming.title) &&
    mayReplace(stored.title, known?.t);
  // A second link claims only what it wrote: a value it merely read belongs to
  // whoever wrote it, so two links never take a value from each other.
  const claimed = known?.s ? properties : incoming.properties;
  const digests: RecordDigests = known?.s
    ? {
        ...(known.t ? { t: known.t } : {}),
        ...(titleChanged ? { t: digestOf(incoming.title) } : {}),
        s: true,
        p: {
          ...known.p,
          ...Object.fromEntries(
            Object.entries(claimed).map(([k, v]) => [k, digestOf(v)])
          ),
        },
      }
    : {
        t: digestOf(incoming.title),
        p: {
          ...(known?.p ?? {}),
          ...Object.fromEntries(
            Object.entries(claimed).map(([k, v]) => [k, digestOf(v)])
          ),
        },
      };
  return {
    properties,
    ...(titleChanged ? { title: incoming.title } : {}),
    digests,
  };
}

// ── The same record under another service (`same-as.ts`) ────────────────────────

type CodeDb = Awaited<ReturnType<typeof getDb>> | SyncWriteTx;

/**
 * The live records of `kind` that hold any of these codes and that `owner` can
 * read (the entity floor, `accessScopeWhere`), earliest first. A record of
 * another kind never appears (the kind is part of the code) and a record the
 * owner cannot see is never named, never matched, never counted.
 */
async function visibleCodeHolders(
  database: CodeDb,
  values: readonly string[],
  kind: string,
  owner: string
) {
  if (values.length === 0) return [];
  return (database as Awaited<ReturnType<typeof getDb>>)
    .select({
      entityId: entityIdentitySignals.entityId,
      value: entityIdentitySignals.signalValue,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
    })
    .from(entityIdentitySignals)
    .innerJoin(entities, eq(entities.id, entityIdentitySignals.entityId))
    .where(
      and(
        eq(entityIdentitySignals.signalType, "external_id"),
        inArray(entityIdentitySignals.signalValue, [...values]),
        isNull(entities.deletedAt),
        (globalThis as { __off?: string }).__off === "kind"
          ? undefined
          : eq(entities.type, kind),
        (globalThis as { __off?: string }).__off === "scope"
          ? undefined
          : accessScopeWhere({
              workspaceIdColumn: entities.workspaceId,
              entityIdColumn: entities.id,
              ownerColumn: entities.userId,
              userId: owner,
              facetLens: true,
            })
      )
    )
    .orderBy(asc(entities.createdAt));
}

/** The owner's own record, or one in a space they may write in: a link is added to it and it is refreshed. */
async function ownerMayWrite(
  holder: { userId: string; workspaceId: string | null },
  owner: string
): Promise<boolean> {
  if ((globalThis as { __off?: string }).__off === "write") return true;
  if (holder.userId === owner) return true;
  return (
    holder.workspaceId !== null &&
    (await recordKindLookup.canWrite(owner, holder.workspaceId))
  );
}

/**
 * Write the codes a record carries on the entity it landed on. A code another
 * LIVE record already holds stays with it: nothing moves, nothing merges (two
 * records are merged by a person only) and the record is counted as `held` when
 * the owner can see that other record. A code held only by a deleted record is
 * freed first.
 */
export async function registerRecordCodes(
  tx: SyncWriteTx,
  entityId: string,
  kind: string,
  codes: readonly string[],
  owner: string
): Promise<{ registered: number; held: number }> {
  if (codes.length === 0) return { registered: 0, held: 0 };
  const deleted = tx
    .select({ id: entities.id })
    .from(entities)
    .where(not(isNull(entities.deletedAt)));
  await tx
    .delete(entityIdentitySignals)
    .where(
      and(
        eq(entityIdentitySignals.signalType, "external_id"),
        inArray(entityIdentitySignals.signalValue, [...codes]),
        (globalThis as { __off?: string }).__off === "deleted"
          ? drizzleSql`false`
          : inArray(entityIdentitySignals.entityId, deleted)
      )
    );
  const holders = await tx
    .select({
      entityId: entityIdentitySignals.entityId,
      value: entityIdentitySignals.signalValue,
    })
    .from(entityIdentitySignals)
    .where(
      and(
        eq(entityIdentitySignals.signalType, "external_id"),
        inArray(entityIdentitySignals.signalValue, [...codes])
      )
    );
  const taken = new Set(holders.map((h) => h.value));
  const registered = await registerIdentitySignals(
    tx as unknown as Parameters<typeof registerIdentitySignals>[0],
    entityId,
    sameAsSignals(codes.filter((c) => !taken.has(c))),
    "sync"
  );
  const others = holders.filter((h) => h.entityId !== entityId);
  const seen =
    others.length === 0
      ? []
      : await visibleCodeHolders(
          tx,
          others.map((h) => h.value),
          kind,
          owner
        );
  return {
    registered,
    held: seen.some((h) => h.entityId !== entityId) ? 1 : 0,
  };
}

// ── The handler of one declared key ─────────────────────────────────────────────

function declaredRecordHandler(
  provider: string,
  key: string,
  toolMetadata: Record<string, unknown>
): SyncKindHandler {
  const slug = recordKindOfIntakeKey(key)!;
  // What the row declares now: only to say, before a run, whether the kind
  // opens upstream. A declaration that does not read fails at its run.
  const probe = readKindMapping(provider, key, toolMetadata);
  const opensUpstream =
    probe.status === "declared" &&
    probe.mapping.form === "declared" &&
    !!probe.mapping.record.url;
  return {
    provider,
    kind: key,
    defaults: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
    profileSlugs: [slug],
    openableProfileSlugs: opensUpstream ? [slug] : [],
    ...(probe.status === "declared" &&
    probe.mapping.form === "declared" &&
    probe.mapping.mode === "live"
      ? { live: true }
      : {}),
    ...(probe.status === "declared" && probe.mapping.read.pageBy === "offset"
      ? { continuesAfterFirstImport: true }
      : {}),
    landing: async (ctx) => {
      const { mapping } = declaredRecordRead(ctx);
      return resolveLanding(ctx, mapping);
    },
    fetchPage: async (ctx, req) => {
      const { mapping, exclude } = declaredRecordRead(ctx);
      // The runner resolved the landing before the first read and carries it
      // on the context; a read with none (a dry run) checks it here, so
      // nothing is read from a source whose kind has nowhere to land.
      if (!ctx.landing) await resolveLanding(ctx, mapping);
      return fetchDeclaredPage(ctx, req, mapping, exclude);
    },
    mapItems: (items, ctx) => {
      // Typed values need the kind's declared types, which only the landing
      // knows: with none, fail the kind rather than guess "text".
      const landing = ctx?.landing;
      if (!ctx || !landing) {
        throw new SyncReadError(
          `${provider} ${key}: records were mapped before their landing space was resolved`,
          key,
          { errorClass: "validation" }
        );
      }
      const { mapping, exclude } = declaredRecordRead(ctx);
      return mapDeclaredItems(
        mapping,
        items,
        provider,
        exclude,
        landing.valueTypes
      );
    },
    linkSyncHash: (entity, opts) =>
      entity.profileSlug !== slug
        ? undefined
        : opts?.fillOnly &&
            !((globalThis as { __off?: string }).__off === "fill")
          ? serializeDigests({ p: {}, s: true })
          : incomingDigests(entity),
    /**
     * A record with no known link whose universal code another record of the
     * SAME kind holds (that the owner can see and write) is that record: the
     * runner adds this link to it instead of creating another.
     */
    async findExisting(entity, ctx) {
      if (entity.profileSlug !== slug || !entity.sameAs?.length) return null;
      const holders = await visibleCodeHolders(
        await getDb(),
        entity.sameAs,
        slug,
        ctx.owner
      );
      for (const holder of holders) {
        if (await ownerMayWrite(holder, ctx.owner)) return holder.entityId;
      }
      return null;
    },
    async registerCodes(entityId, entity, ctx, tx) {
      if (entity.profileSlug !== slug) return { registered: 0, held: 0 };
      return registerRecordCodes(
        tx,
        entityId,
        slug,
        entity.sameAs ?? [],
        ctx.owner
      );
    },
    async afterCreate(
      entityId: string,
      entity: SyncGraphEntity,
      ctx: SyncKindContext,
      tx: SyncWriteTx
    ) {
      if (entity.profileSlug !== slug) return;
      // What the source wrote now, as digests, on the record's own link: the
      // first refresh then tells the source's values from a person's edit by
      // value, never by comparing dates.
      await tx
        .update(entityExternalLinks)
        .set({
          syncHash: incomingDigests(entity),
        })
        .where(
          and(
            eq(entityExternalLinks.entityId, entityId),
            eq(entityExternalLinks.provider, entity.identity.source),
            eq(entityExternalLinks.externalId, entity.identity.externalId),
            eq(entityExternalLinks.nangoConnectionId, ctx.connectionId)
          )
        );
    },
    async refreshExisting(
      entityId: string,
      entity: SyncGraphEntity,
      ctx: SyncKindContext,
      tx: SyncWriteTx
    ) {
      if (entity.profileSlug !== slug) return false;
      const [row] = await tx
        .select({
          properties: entities.properties,
          title: entities.title,
          updatedAt: entities.updatedAt,
        })
        .from(entities)
        .where(eq(entities.id, entityId))
        .limit(1);
      const [link] = await tx
        .select({
          id: entityExternalLinks.id,
          syncHash: entityExternalLinks.syncHash,
          lastSyncedAt: entityExternalLinks.lastSyncedAt,
        })
        .from(entityExternalLinks)
        .where(
          and(
            eq(entityExternalLinks.entityId, entityId),
            eq(entityExternalLinks.provider, entity.identity.source),
            eq(entityExternalLinks.externalId, entity.identity.externalId),
            eq(entityExternalLinks.nangoConnectionId, ctx.connectionId)
          )
        )
        .limit(1);
      const untouched =
        !!row?.updatedAt &&
        !!link?.lastSyncedAt &&
        row.updatedAt.getTime() <= link.lastSyncedAt.getTime();
      const patch = declaredRecordRefreshPatch(
        {
          properties: (row?.properties ?? {}) as Record<string, unknown>,
          title: row?.title ?? null,
        },
        { properties: entity.properties, title: entity.title },
        { digests: parseDigests(link?.syncHash), untouched }
      );
      const writesProperties = Object.keys(patch.properties).length > 0;
      if (!writesProperties && !patch.title) return false;
      const now = new Date();
      // In the runner's transaction: the refresh's fact is owed with it.
      await tx
        .update(entities)
        .set({
          ...(writesProperties
            ? {
                properties: drizzleSql`COALESCE(${entities.properties}, '{}'::jsonb) || ${JSON.stringify(patch.properties)}::jsonb`,
              }
            : {}),
          ...(patch.title ? { title: patch.title } : {}),
          updatedAt: now,
        })
        .where(eq(entities.id, entityId));
      // What the source wrote now, and when: the next refresh tells its own
      // values from a person's.
      if (link) {
        await tx
          .update(entityExternalLinks)
          .set({ syncHash: serializeDigests(patch.digests), lastSyncedAt: now })
          .where(eq(entityExternalLinks.id, link.id));
      }
      return true;
    },
  };
}

/** The handlers a tool row declares, one per `record.<kind>` key; none registered in code. */
export function declaredRecordHandlers(
  provider: string,
  toolMetadata: Record<string, unknown> | null | undefined
): SyncKindHandler[] {
  const metadata = toolMetadata ?? {};
  return declaredRecordKeys(metadata).map((key) =>
    declaredRecordHandler(provider, key, metadata)
  );
}

/**
 * Every sync kind a provider's tool row runs: the kinds registered in code,
 * then the records its row declares. A registered kind of the same key wins
 * (a key never runs twice).
 */
export function syncKindsFor(
  provider: string,
  toolMetadata: Record<string, unknown> | null | undefined
): SyncKindHandler[] {
  const registered = getSyncKinds(provider);
  const taken = new Set(registered.map((h) => h.kind));
  return [
    ...registered,
    ...declaredRecordHandlers(provider, toolMetadata).filter(
      (h) => !taken.has(h.kind)
    ),
  ];
}

/**
 * The SQL predicate for the tool rows that run declared records: sync switched
 * on and at least one `record.<kind>` key. One filter for the scheduled tick
 * and the status read, so neither loads every row's metadata.
 */
export const declaredRecordRowsWhere = drizzleSql`(
  (${tools.metadata} -> 'sync' ->> 'enabled') = 'true'
  AND CASE WHEN jsonb_typeof(${tools.metadata} -> 'sync' -> 'kinds') = 'object'
    THEN EXISTS (
      SELECT 1 FROM jsonb_object_keys(${tools.metadata} -> 'sync' -> 'kinds') AS k
      WHERE left(k, 7) = 'record.'
    )
    ELSE false END
)`;
