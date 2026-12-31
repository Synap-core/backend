/**
 * The rules a playbook follows, resolved for ONE reader (design b199a3a4,
 * slice 1a). A playbook declares `guidance` as refs (`kind:<slug>`,
 * `skill:<slug>`, `@synap-core/types/guidance`); this loader turns each ref into
 * its CURRENT, person-approved versions and hands them to the ONE pure
 * renderer (`renderGuidance`). The method renderer (`playbook-method.ts`) puts
 * the result under "Rules this playbook follows" on every door.
 *
 * WHAT RENDERS (security: this text becomes prompt text):
 *   - a kind ref: the entities of that kind whose lifecycle CATEGORY is `done`
 *     (the kind's approved option, e.g. a voice guide `approved`), not deleted,
 *     that the reader may read (`accessScopeWhere`, the entity floor) and that
 *     a listing shows (`listableEntityWhere`: no probe or demo row). A draft
 *     (`open`) or a retired version (`lost`) never renders. A kind that
 *     declares no lifecycle has no approved version, so it renders nothing and
 *     the section says so.
 *   - a skill ref: the skill with that slug that is `approved` AND `active`,
 *     visible to the reader. An agent-authored skill is born unapproved, so it
 *     never reaches a prompt without a person's OK (the context skill's rule,
 *     `loadPlaybookContextSkill`).
 *   - a subject ref (`subject:<relation>`): the entities linked to the RUN'S
 *     subject by that relation type (either direction, the relation readers'
 *     own visibility), each only when a PERSON approved it: it sits in a
 *     `done` option of its kind's lifecycle that is `humanOnly`, it is not
 *     deleted, the reader may read it, a listing shows it. A run with no
 *     subject names the item as missing.
 *   - an entity ref (`entity:<id>`, pod-local playbooks only): that one
 *     entity, under the same rule.
 * An unresolved ref is named as missing with why, never dropped.
 * Only a TRIAL override (slice 1b's rule lab) renders a draft, in place of a
 * current version it names, and the run records it as `replaces`.
 */

import {
  getDb,
  entities,
  playbooks,
  playbookRuns,
  profiles,
  relations,
  skills,
  and,
  desc,
  eq,
  inArray,
  isNull,
  or,
  drizzleSql,
  ProfileResolutionService,
  listableEntityWhere,
  liveRelationWhere,
} from "@synap/database";
import {
  parseGuidanceRef,
  renderGuidance,
  validateGuidanceDeclaration,
  type GuidanceDeclaration,
  type GuidanceField,
  type GuidanceRow,
  type GuidanceSnapshot,
  type GuidanceUsed,
  type RenderedGuidance,
  type ResolvedGuidance,
} from "@synap-core/types/guidance";
import { resolvePropertyLabel } from "@synap-core/types/property-render";
import { spaceSkillSlugCandidates } from "@synap-core/types/space-brief";
import { AccessContext, scopedDb } from "../../access/index.js";
import { readDependencyRelations } from "../links/dependency-relation-read.js";
import { accessScopeWhere } from "../../utils/project-scope.js";
import { userVisibleWhere } from "../../utils/user-visible-where.js";

/** Whose eyes the rules are read with, and what the run is about. */
export interface GuidanceLens {
  /** The run's acting user. */
  userId: string;
  /** The run's subject: what `subject:<relation>` refs resolve on. */
  subjectEntityId?: string | null;
}

/**
 * A trial's substitution (slice 1b): `{ <current entity id>: <draft entity
 * id> }`. The draft renders in place of the current version, whatever its
 * status, if it is the same kind and the reader may read it.
 */
export type GuidanceOverride = Readonly<Record<string, string>>;

/** At most this many current versions of one kind are read. */
const MAX_ROWS_PER_KIND = 50;

/** At most this many edges of one relation type are read off the subject. */
const MAX_SUBJECT_LINKS = 20;

/** The property an ordered kind sorts its rows by. */
const ORDER_PROPERTY = "order";

type Db = Awaited<ReturnType<typeof getDb>>;

function textOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = value
      .filter((v) => ["string", "number", "boolean"].includes(typeof v))
      .map((v) => String(v).trim())
      .filter(Boolean);
    return parts.length > 0 ? parts.join(", ") : null;
  }
  return null;
}

function orderOf(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** `where` keeps an entity whose property holds one of the listed values. */
function matchesWhere(
  props: Record<string, unknown>,
  where: GuidanceDeclaration["where"]
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([slug, allowed]) => {
    const v = props[slug];
    const values = Array.isArray(v) ? v : [v];
    return values.some((x) => typeof x === "string" && allowed.includes(x));
  });
}

const columns = {
  id: entities.id,
  title: entities.title,
  version: entities.version,
  properties: entities.properties,
};

type EntityColumns = {
  id: string;
  title: string | null;
  version: number;
  properties: unknown;
};

async function resolveKind(
  database: Db,
  declaration: GuidanceDeclaration,
  slug: string,
  lens: GuidanceLens,
  override: GuidanceOverride | undefined
): Promise<ResolvedGuidance> {
  const kindRows = await database
    .select({ id: profiles.id })
    .from(profiles)
    .where(eq(profiles.slug, slug));
  if (kindRows.length === 0) {
    return {
      declaration,
      rows: [],
      missingReason: `this pod has no kind named ${slug}`,
    };
  }
  const profileIds = kindRows.map((k) => k.id);
  const resolver = new ProfileResolutionService(database as never);
  const lifecycle = await resolver.getEffectiveLifecycle(profileIds[0]!);
  if (!lifecycle) {
    return {
      declaration,
      rows: [],
      missingReason:
        "this kind declares no lifecycle, so no version of it is approved",
    };
  }
  const declared = await declaredFieldsOf(resolver, profileIds[0]!);
  const floor = entityFloor(lens);
  const current = await database
    .select(columns)
    .from(entities)
    .where(
      and(
        inArray(entities.profileId, profileIds),
        isNull(entities.deletedAt),
        // THE trust line: only the approved (`done`) version renders.
        eq(entities.statusCategory, "done"),
        floor,
        // THE listing rule: a probe or demo row is never a rule anyone set.
        listableEntityWhere()
      )
    )
    .orderBy(entities.id)
    .limit(MAX_ROWS_PER_KIND);

  // A trial's drafts, read with the same floor and kind, any status.
  const draftIds = override
    ? current.map((r) => override[r.id]).filter((x): x is string => !!x)
    : [];
  const drafts = draftIds.length
    ? await database
        .select(columns)
        .from(entities)
        .where(
          and(
            inArray(entities.id, draftIds),
            inArray(entities.profileId, profileIds),
            isNull(entities.deletedAt),
            floor
          )
        )
    : [];
  const draftById = new Map(drafts.map((d) => [d.id, d]));

  const rows: GuidanceRow[] = [];
  for (const cur of current) {
    const draftId = override?.[cur.id];
    const draft = draftId ? draftById.get(draftId) : undefined;
    const e = draft ?? cur;
    const properties = (e.properties ?? {}) as Record<string, unknown>;
    if (!matchesWhere(properties, declaration.where)) continue;
    rows.push({
      ...rowOf(e, declared),
      ...(draft ? { replaces: cur.id } : {}),
    });
  }
  return rows.length > 0
    ? { declaration, rows }
    : { declaration, rows, missingReason: "no approved version yet" };
}

type DeclaredFields = Map<string, { label: string; position: number }>;

/**
 * A kind's rendered properties in the ONE total order
 * (`getEffectiveProperties` sorts layer, then display order, then slug): a
 * field's position is its index there. The lifecycle property and `order`
 * are not rendered.
 */
async function declaredFieldsOf(
  resolver: ProfileResolutionService,
  profileId: string
): Promise<DeclaredFields> {
  const props = await resolver.getEffectiveProperties(profileId);
  return new Map(
    props
      .map((p, position) => ({ p, position }))
      .filter(({ p }) => !p.isLifecycle && p.slug !== ORDER_PROPERTY)
      .map(({ p, position }) => [
        p.slug,
        { label: resolvePropertyLabel(p), position },
      ])
  );
}

/** The reader's entity floor (`accessScopeWhere`). */
function entityFloor(lens: GuidanceLens) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId: lens.userId,
  });
}

function rowOf(e: EntityColumns, declared: DeclaredFields): GuidanceRow {
  const properties = (e.properties ?? {}) as Record<string, unknown>;
  const fields: GuidanceField[] = [];
  for (const [key, raw] of Object.entries(properties)) {
    const def = declared.get(key);
    const value = def ? textOf(raw) : null;
    if (def && value) {
      fields.push({ key, label: def.label, value, position: def.position });
    }
  }
  return {
    id: e.id,
    title: e.title ?? "",
    version: String(e.version),
    order: orderOf(properties[ORDER_PROPERTY]),
    fields,
  };
}

/**
 * Named entities as rows. A record renders only when the reader may read it
 * (floor, listable, not deleted) AND it sits in a `done` option of its kind's
 * lifecycle that is `humanOnly`: only a person can make it current, so an
 * agent cannot write a record, link it to the subject, mark it done and have
 * its text become the AI's instructions (the catalog's rule for kind refs).
 * `seen` counts the ids the reader can read at all, so the caller can tell
 * "not approved" from "not there".
 */
async function approvedRowsOf(
  database: Db,
  ids: readonly string[],
  lens: GuidanceLens
): Promise<{ rows: GuidanceRow[]; seen: number }> {
  if (ids.length === 0) return { rows: [], seen: 0 };
  const found = await database
    .select({
      ...columns,
      profileId: entities.profileId,
      status: entities.status,
    })
    .from(entities)
    .where(
      and(
        inArray(entities.id, [...ids]),
        isNull(entities.deletedAt),
        entityFloor(lens),
        listableEntityWhere()
      )
    )
    .orderBy(entities.id);
  const resolver = new ProfileResolutionService(database as never);
  const kindIds = [
    ...new Set(found.flatMap((e) => (e.profileId ? [e.profileId] : []))),
  ];
  const lifecycles = await resolver.getEffectiveLifecycles(kindIds);
  const fieldsByKind = new Map<string, DeclaredFields>();
  const rows: GuidanceRow[] = [];
  for (const e of found) {
    if (!e.profileId) continue;
    const option = lifecycles
      .get(e.profileId)
      ?.options.find((o) => o.key === e.status);
    if (option?.category !== "done" || option.humanOnly !== true) continue;
    let declared = fieldsByKind.get(e.profileId);
    if (!declared) {
      declared = await declaredFieldsOf(resolver, e.profileId);
      fieldsByKind.set(e.profileId, declared);
    }
    rows.push(rowOf(e, declared));
  }
  return { rows, seen: found.length };
}

const NOT_APPROVED = "not approved by a person";

async function resolveEntityRef(
  database: Db,
  declaration: GuidanceDeclaration,
  id: string,
  lens: GuidanceLens
): Promise<ResolvedGuidance> {
  const { rows, seen } = await approvedRowsOf(database, [id], lens);
  if (rows.length > 0) return { declaration, rows };
  return {
    declaration,
    rows,
    missingReason:
      seen > 0 ? NOT_APPROVED : "no record you can read has this id",
  };
}

/**
 * `subject:<relation>`: the entities the run's subject is linked to by that
 * relation type, in either direction. The edges come through the relation
 * readers' own visibility (`scopedDb` on `relations`, plus dependency
 * relations, which live on `links`); the far ends through the trust line.
 */
async function resolveSubjectRef(
  database: Db,
  declaration: GuidanceDeclaration,
  relation: string,
  lens: GuidanceLens
): Promise<ResolvedGuidance> {
  const subjectId = lens.subjectEntityId;
  if (!subjectId) {
    return {
      declaration,
      rows: [],
      missingReason: "this run has no subject, so nothing is linked to it",
    };
  }
  const access = AccessContext.from({ userId: lens.userId });
  const edges = await scopedDb(access).findMany<typeof relations.$inferSelect>(
    relations,
    {
      where: and(
        or(
          eq(relations.sourceEntityId, subjectId),
          eq(relations.targetEntityId, subjectId)
        ),
        eq(relations.type, relation),
        liveRelationWhere()
      ),
      orderBy: [desc(relations.createdAt)],
      limit: MAX_SUBJECT_LINKS,
    }
  );
  const dependencies = await readDependencyRelations({
    access,
    touching: { entityIds: [subjectId], mode: "either" },
    type: relation,
    limit: MAX_SUBJECT_LINKS,
  });
  const linked = [
    ...new Set(
      [...edges, ...dependencies]
        .map((r) =>
          r.sourceEntityId === subjectId ? r.targetEntityId : r.sourceEntityId
        )
        .filter((id): id is string => !!id && id !== subjectId)
    ),
  ];
  if (linked.length === 0) {
    return {
      declaration,
      rows: [],
      missingReason: `nothing is linked to this run's subject by ${relation}`,
    };
  }
  const { rows, seen } = await approvedRowsOf(database, linked, lens);
  if (rows.length > 0) return { declaration, rows };
  return {
    declaration,
    rows,
    missingReason:
      seen > 0
        ? `${seen} linked by ${relation}, none ${NOT_APPROVED}`
        : `nothing you can read is linked to this run's subject by ${relation}`,
  };
}

async function resolveSkill(
  database: Db,
  declaration: GuidanceDeclaration,
  slug: string,
  lens: GuidanceLens
): Promise<ResolvedGuidance> {
  const candidates = spaceSkillSlugCandidates(slug);
  const found = await database
    .select({
      id: skills.id,
      slug: skills.slug,
      name: skills.name,
      body: skills.body,
      version: skills.version,
    })
    .from(skills)
    .where(
      and(
        inArray(skills.slug, candidates),
        // THE trust line: a person approved it, and it is in use.
        eq(skills.approved, true),
        eq(skills.status, "active"),
        or(
          eq(skills.userId, lens.userId),
          userVisibleWhere(skills.workspaceId, lens.userId)
        )
      )
    );
  // The ref as written wins over its `system/` form.
  const skill =
    found.find((s) => s.slug === slug) ??
    found.find((s) => s.body?.trim()) ??
    null;
  if (!skill || !skill.body?.trim()) {
    return {
      declaration,
      rows: [],
      missingReason: `no approved skill named ${slug}`,
    };
  }
  return {
    declaration,
    rows: [
      {
        id: skill.id,
        title: skill.name,
        version: skill.version ?? null,
        order: null,
        fields: [],
        body: skill.body,
      },
    ],
  };
}

/**
 * Resolve a declared list for one reader. THROWS on a failed read: the caller
 * decides (the method doors say so in the section, never an empty one).
 */
export async function resolveGuidance(
  declared: readonly unknown[],
  lens: GuidanceLens,
  override?: GuidanceOverride
): Promise<ResolvedGuidance[]> {
  const database = await getDb();
  const out: ResolvedGuidance[] = [];
  for (const raw of declared) {
    const invalid = validateGuidanceDeclaration(raw);
    const declaration = raw as GuidanceDeclaration;
    const ref = invalid ? null : parseGuidanceRef(declaration.ref);
    if (!ref) {
      // Stored before the write door checked, or edited by hand: named, never
      // guessed and never silently dropped.
      out.push({
        declaration: { ref: String((raw as { ref?: unknown })?.ref ?? "?") },
        rows: [],
        missingReason: invalid ?? "not a guidance ref",
      });
      continue;
    }
    switch (ref.type) {
      case "kind":
        out.push(
          await resolveKind(database, declaration, ref.slug, lens, override)
        );
        break;
      case "skill":
        out.push(await resolveSkill(database, declaration, ref.slug, lens));
        break;
      case "subject":
        out.push(
          await resolveSubjectRef(database, declaration, ref.slug, lens)
        );
        break;
      case "entity":
        out.push(await resolveEntityRef(database, declaration, ref.id, lens));
        break;
    }
  }
  return out;
}

/**
 * THE loader: a playbook's declared guidance, resolved for `lens` and
 * rendered. `declared` is `[]` and the text `""` when it declares none.
 * THROWS on a failed read.
 */
export async function loadPlaybookGuidance(
  playbookId: string,
  lens: GuidanceLens,
  override?: GuidanceOverride
): Promise<{ declared: unknown[]; rendered: RenderedGuidance }> {
  const database = await getDb();
  const [row] = await database
    .select({ guidance: playbooks.guidance })
    .from(playbooks)
    .where(eq(playbooks.id, playbookId))
    .limit(1);
  const declared = Array.isArray(row?.guidance)
    ? (row.guidance as unknown[])
    : [];
  if (declared.length === 0) {
    return { declared, rendered: renderGuidance([]) };
  }
  const items = await resolveGuidance(declared, lens, override);
  return { declared, rendered: renderGuidance(items) };
}

/**
 * Stamp what a run USED into its definition snapshot, next to the declared
 * refs `buildDefinitionSnapshot` wrote: `guidance: { declared, status, hash,
 * used, demoted, missing }`. The pod stamps this; the AI never reports which
 * rule it used.
 */
export async function recordRunGuidance(
  runId: string,
  snapshot: GuidanceSnapshot
): Promise<void> {
  const database = await getDb();
  await database
    .update(playbookRuns)
    .set({
      definitionSnapshot: drizzleSql`coalesce(${playbookRuns.definitionSnapshot}, '{}'::jsonb) || jsonb_build_object('guidance', coalesce(${playbookRuns.definitionSnapshot} -> 'guidance', '{}'::jsonb) || ${JSON.stringify(snapshot)}::jsonb)`,
    })
    .where(eq(playbookRuns.id, runId));
}

/**
 * The guidance a run's definition snapshot carries (`recordRunGuidance`'s
 * stamp), or null when the run was never stamped (no guidance declared, an
 * older run, a malformed value). Pure: the run page and the turn ledger read
 * the SAME stamp through it, so neither re-derives what the run used.
 */
export function stampedGuidanceOf(snapshot: unknown): GuidanceSnapshot | null {
  const g = (snapshot as { guidance?: unknown } | null | undefined)?.guidance;
  if (!g || typeof g !== "object") return null;
  const status = (g as { status?: unknown }).status;
  if (status === "unavailable") {
    const error = (g as { error?: unknown }).error;
    return {
      status: "unavailable",
      error:
        typeof error === "string" ? error : "the run could not read its rules",
    };
  }
  if (status !== "ok") return null;
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const hash = (g as { hash?: unknown }).hash;
  return {
    status: "ok",
    hash: typeof hash === "string" ? hash : null,
    used: list<GuidanceUsed>((g as { used?: unknown }).used),
    demoted: list((g as { demoted?: unknown }).demoted),
    missing: list((g as { missing?: unknown }).missing),
  };
}

/**
 * What a send drafted in a playbook run carries (slice 1b): the rules the run
 * USED, copied from its definition snapshot by the POD when the send is filed
 * (`proposals.data.guidance`) and kept on the sent message
 * (`messages.metadata.guidance`). The AI never reports it. `unavailable` = the
 * run could not read its rules, or the send could not read the run: said, never
 * an absent stamp that would read as "no rules".
 */
export type SendGuidanceStamp =
  | {
      status: "ok";
      runId: string;
      playbookId: string | null;
      /** The rendered section's hash (`GuidanceSnapshot.hash`). */
      hash: string | null;
      /** Each rule's ref, label, content hash and row ids + versions. */
      used: GuidanceUsed[];
    }
  | { status: "unavailable"; runId: string | null; error: string };

/**
 * The guidance stamp of a send made in `sessionId`: the rules its LATEST
 * playbook run used, or null when the session is no run, or its run used no
 * rule. THROWS on a failed read (the send door stamps `unavailable`).
 */
export async function readSendGuidance(
  sessionId: string
): Promise<SendGuidanceStamp | null> {
  const database = await getDb();
  const [run] = await database
    .select({
      id: playbookRuns.id,
      playbookId: playbookRuns.playbookId,
      snapshot: playbookRuns.definitionSnapshot,
    })
    .from(playbookRuns)
    .where(eq(playbookRuns.sessionId, sessionId))
    .orderBy(drizzleSql`${playbookRuns.startedAt} desc`)
    .limit(1);
  if (!run) return null;
  const g = (run.snapshot as { guidance?: unknown } | null)?.guidance as
    (Partial<GuidanceSnapshot> & { status?: unknown }) | undefined;
  if (!g || typeof g !== "object") return null;
  if (g.status === "unavailable") {
    return {
      status: "unavailable",
      runId: run.id,
      error:
        typeof (g as { error?: unknown }).error === "string"
          ? (g as { error: string }).error
          : "the run could not read its rules",
    };
  }
  if (g.status !== "ok") return null;
  const used = Array.isArray((g as { used?: unknown }).used)
    ? ((g as { used: unknown[] }).used as GuidanceUsed[])
    : [];
  if (used.length === 0) return null;
  return {
    status: "ok",
    runId: run.id,
    playbookId: run.playbookId ?? null,
    hash: typeof g.hash === "string" ? g.hash : null,
    used,
  };
}
