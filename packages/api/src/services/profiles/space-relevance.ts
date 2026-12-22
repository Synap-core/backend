/**
 * How a kind matters to a space: the server half of `kindRelevanceIn`
 * (`@synap-core/types/profiles/space-relevance`, the one rule). ONE read of the
 * space's facts, then the rule over each listed row, so a list of 180 kinds
 * costs the same as a list of one.
 *
 * It LABELS rows a listing door already returned (after its own floor and key
 * grant). It never adds, drops or blocks one: which kinds a space may read or
 * write is `kindVisibleWhere` / `usableInSpace`, which never read this.
 *
 * The facts are ONE statement (UNION ALL, one branch per fact):
 *   intent    `settings.intent.produces` (THE reader `readStoredIntent`);
 *   playbook  subject and output slots of the space's playbooks
 *             (`spacePlaybooksWhere`), pod-wide ones left out in the fold;
 *   granted   the kinds shared with the space (`space_access`);
 *   overlaid  the kinds the space adds a property to;
 *   record    the kinds of the records homed here, by `workspace_id` or, for a
 *             shared row, the space it was filed for (`home_workspace_id`);
 *   view      the kinds the space's views are scoped to;
 *   hidden    the kinds an extension that is switched off here hides
 *             (`hiddenInTemplateState`, the one reader of the packs);
 *   withheld  a playbook shared with the space that the reader may not read: a
 *             key pinned to this space reads the playbooks homed in it, not the
 *             ones another space lent it.
 * Playbooks, records and views read on the reader's floor AND its key's grant
 * (`scopedDb`). What the grant withholds is said in `toldKinds`, so a kind is
 * never called "other" for want of a fact.
 *
 * The first two are what the automations rule reads too
 * (`services/automations/space-relevance.ts`): it takes
 * `kindDeclarationBranches` and `foldKindDeclarations` from here.
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  inArray,
  isNotNull,
  isNull,
  listableEntityWhere,
  notInArray,
  or,
  readStoredIntent,
} from "@synap/database";
import {
  entities,
  playbooks,
  propertyDefs,
  spaceAccess,
  views,
  workspaces,
} from "@synap/database/schema";
import type { SQLWrapper } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import { playbookOutputKinds } from "@synap-core/types/cell-bridge";
import {
  kindRelevanceIn,
  type KindDecl,
  type KindRelevance,
  type SpaceKindFacts,
} from "@synap-core/types/profiles/space-relevance";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import {
  requestGrantEntityKindsIn,
  requestGrantReadsWhole,
  spacesWithinRequestGrant,
} from "../../utils/grant-spaces.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { hiddenInTemplateState } from "../extensions/hidden.js";
import { playbookStageOutputSlotsSql } from "../playbooks/output-slots-sql.js";
import { subjectProfileSlug } from "../playbooks/pinned-subject.js";
import { isMadeRecordKind } from "../space-contract/made-record-kind.js";
import { spacePlaybooksWhere } from "../space-contract/space-contract-sources.js";

const logger = createLogger({ module: "kind-relevance" });

/** Who reads: the access context's inputs (a tRPC, Hub REST or MCP ctx). */
export interface KindRelevanceReader {
  userId: string;
  agentUserId?: string | null;
  isHubProtocol?: boolean;
}

/** One fact about a space: (fact, value, extra) as text. */
export interface FactRow {
  fact: string;
  value: string | null;
  extra: string | null;
}

// Every branch selects the same three text columns, so one UNION ALL holds them.
export const factName = (name: string) =>
  drizzleSql<string>`${name}::text`.as("fact");
export const noFactValue = () =>
  drizzleSql<string | null>`null::text`.as("value");
export const noFactExtra = () =>
  drizzleSql<string | null>`null::text`.as("extra");

/** The branches as ONE statement. */
export async function readFacts(
  branches: readonly SQLWrapper[]
): Promise<FactRow[]> {
  const res = (await db.execute(
    drizzleSql.join(
      branches.map((b) => drizzleSql`(${b})`),
      drizzleSql` union all `
    )
  )) as unknown as FactRow[] | { rows: FactRow[] };
  // postgres.js returns the rows; the PGlite driver (tests) wraps them.
  return Array.isArray(res) ? res : res.rows;
}

/** The ids of the objects of one type shared with the space. */
const sharedWithSpace = (type: "profile" | "playbook", workspaceId: string) =>
  db
    .select({ objectId: spaceAccess.objectId })
    .from(spaceAccess)
    .where(
      and(
        eq(spaceAccess.objectType, type),
        eq(spaceAccess.workspaceId, workspaceId)
      )
    );

/** What the space DECLARES about kinds: its intent and its playbooks' slots. */
export function kindDeclarationBranches(
  reader: KindRelevanceReader,
  workspaceId: string
): SQLWrapper[] {
  const access = AccessContext.from(reader).withLens(workspaceId);
  return [
    db
      .select({
        fact: factName("intent"),
        value: noFactValue(),
        extra: drizzleSql<
          string | null
        >`jsonb_build_object('intent', ${workspaces.settings} -> 'intent')::text`.as(
          "extra"
        ),
      })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId)),
    db
      .select({
        fact: factName("playbook"),
        // Runs in every space and was shared with none: says nothing of this one.
        value: drizzleSql<
          string | null
        >`case when ${playbooks.workspaceId} is null and ${playbooks.id} not in ${sharedWithSpace("playbook", workspaceId)} then 'pod-wide' end`.as(
          "value"
        ),
        extra: drizzleSql<
          string | null
        >`jsonb_build_object('subjectProfile', ${playbooks.subjectProfile}, 'expectedOutputs', ${playbooks.expectedOutputs}, 'stages', ${playbookStageOutputSlotsSql()})::text`.as(
          "extra"
        ),
      })
      .from(playbooks)
      .where(spacePlaybooksWhere(access, workspaceId)),
  ];
}

function parseExtra(text: string | null): Record<string, unknown> {
  if (!text) return {};
  const v = JSON.parse(text) as unknown;
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

/**
 * The slugs those branches declare. A pod-wide playbook declares none, and an
 * artifact word (`document`, `view`) is no kind (`isMadeRecordKind`).
 */
export function foldKindDeclarations(
  rows: readonly FactRow[]
): Pick<SpaceKindFacts, "producedKinds" | "playbookKinds"> {
  const producedKinds = new Set<string>();
  const playbookKinds = new Set<string>();
  for (const r of rows) {
    if (r.fact === "intent") {
      for (const slug of readStoredIntent(parseExtra(r.extra))?.produces ?? [])
        if (isMadeRecordKind(slug)) producedKinds.add(slug);
    } else if (r.fact === "playbook" && r.value !== "pod-wide") {
      const p = parseExtra(r.extra);
      const subject = subjectProfileSlug(p.subjectProfile);
      if (subject) playbookKinds.add(subject);
      for (const slug of playbookOutputKinds(p))
        if (isMadeRecordKind(slug)) playbookKinds.add(slug);
    }
  }
  return { producedKinds, playbookKinds };
}

/** The kinds every fact can be read for, under the request key's grant. */
function toldKindsIn(
  workspaceId: string,
  rows: readonly FactRow[]
): SpaceKindFacts["toldKinds"] {
  if (
    rows.some((r) => r.fact === "withheld") ||
    !requestGrantReadsWhole(workspaceId, "playbook") ||
    !requestGrantReadsWhole(workspaceId, "view")
  )
    return new Set();
  const kinds = requestGrantEntityKindsIn(workspaceId);
  return kinds === null || kinds === "all" ? "all" : new Set(kinds);
}

/**
 * ONE read of what the space says about kinds. A space the reader (or its key)
 * may not read says nothing: no fact is read and none is told. A failed read
 * THROWS.
 */
export async function readSpaceKindFacts(
  reader: KindRelevanceReader,
  workspaceId: string
): Promise<SpaceKindFacts> {
  const visible = spacesWithinRequestGrant(
    await getUserWorkspaceIds(reader.userId)
  ).includes(workspaceId);
  const rows = visible
    ? await readFacts([
        ...kindDeclarationBranches(reader, workspaceId),
        ...kindEvidenceBranches(reader, workspaceId),
      ])
    : [];
  const values = (fact: string) =>
    new Set(rows.flatMap((r) => (r.fact === fact && r.value ? [r.value] : [])));
  return {
    workspaceId,
    ...foldKindDeclarations(rows),
    grantedKindIds: values("granted"),
    overlaidKindIds: values("overlaid"),
    recordKinds: values("record"),
    viewKindIds: values("view"),
    hiddenKinds: hiddenInTemplateState(
      workspaceId,
      parseExtra(rows.find((r) => r.fact === "hidden")?.extra ?? null).template
    ).kinds,
    toldKinds: visible ? toldKindsIn(workspaceId, rows) : new Set(),
  };
}

function kindEvidenceBranches(
  reader: KindRelevanceReader,
  workspaceId: string
): SQLWrapper[] {
  // No lens: it would drop the shared rows filed for this space. Each branch
  // names the space itself.
  const scoped = scopedDb(AccessContext.from(reader));
  return [
    db
      .select({
        fact: factName("hidden"),
        value: noFactValue(),
        extra: drizzleSql<
          string | null
        >`jsonb_build_object('template', ${workspaces.settings} -> 'template')::text`.as(
          "extra"
        ),
      })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId)),
    db
      .select({
        fact: factName("granted"),
        value: drizzleSql<string | null>`${spaceAccess.objectId}::text`.as(
          "value"
        ),
        extra: noFactExtra(),
      })
      .from(spaceAccess)
      .where(
        and(
          eq(spaceAccess.objectType, "profile"),
          eq(spaceAccess.workspaceId, workspaceId)
        )
      ),
    db
      .selectDistinct({
        fact: factName("overlaid"),
        value: drizzleSql<string | null>`${propertyDefs.profileId}::text`.as(
          "value"
        ),
        extra: noFactExtra(),
      })
      .from(propertyDefs)
      .where(
        and(
          eq(propertyDefs.workspaceId, workspaceId),
          isNotNull(propertyDefs.profileId)
        )
      ),
    db
      .selectDistinct({
        fact: factName("record"),
        value: drizzleSql<
          string | null
        >`coalesce(${entities.profileId}::text, ${entities.type})`.as("value"),
        extra: noFactExtra(),
      })
      .from(entities)
      .where(
        and(
          scoped.predicate(entities),
          listableEntityWhere(),
          isNull(entities.deletedAt),
          or(
            eq(entities.workspaceId, workspaceId),
            and(
              isNull(entities.workspaceId),
              eq(entities.homeWorkspaceId, workspaceId)
            )
          )
        )
      ),
    db
      .selectDistinct({
        fact: factName("view"),
        value: drizzleSql<
          string | null
        >`unnest(${views.scopeProfileIds})::text`.as("value"),
        extra: noFactExtra(),
      })
      .from(views)
      .where(and(scoped.predicate(views), eq(views.workspaceId, workspaceId))),
    db
      .select({
        fact: factName("withheld"),
        value: noFactValue(),
        extra: noFactExtra(),
      })
      .from(playbooks)
      .where(
        and(
          eq(playbooks.status, "active"),
          inArray(playbooks.id, sharedWithSpace("playbook", workspaceId)),
          notInArray(
            playbooks.id,
            db
              .select({ id: playbooks.id })
              .from(playbooks)
              .where(scoped.predicate(playbooks))
          )
        )
      )
      .limit(1),
  ];
}

/**
 * The same rows in the same order, each with its `relevance` in the space. The
 * field is OMITTED when it cannot be told (no space, a withheld fact, a role)
 * or read (`relevanceError`): the list never fails for want of its labels.
 */
export async function withKindRelevance<P extends object>(
  reader: KindRelevanceReader,
  workspaceId: string | null,
  profiles: readonly P[]
): Promise<{
  profiles: Array<P & { relevance?: KindRelevance }>;
  relevanceError?: string;
}> {
  type Labelled = P & { relevance?: KindRelevance };
  if (!workspaceId || profiles.length === 0)
    return { profiles: [...profiles] as Labelled[] };
  let facts: SpaceKindFacts;
  try {
    facts = await readSpaceKindFacts(reader, workspaceId);
  } catch (err) {
    logger.error({ err, workspaceId }, "kind relevance could not be read");
    return {
      profiles: [...profiles] as Labelled[],
      relevanceError:
        "How each kind matters to this space could not be read; rows carry no `relevance`.",
    };
  }
  return {
    profiles: profiles.map((p) => {
      const relevance = kindRelevanceIn(p as unknown as KindDecl, facts);
      return (relevance ? { ...p, relevance } : p) as Labelled;
    }),
  };
}
