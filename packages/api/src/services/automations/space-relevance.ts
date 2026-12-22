/**
 * The automations a SPACE uses — the server half of `reactionUsedIn`
 * (`@synap-core/types/automations`, the one rule): ONE read of the space's
 * facts, then the rule over each row. A space's own views read through it
 * (the `automations.list` frame op its map reads, the Process read's
 * "automations outside any process"); the pod view (pod admin `/automations`,
 * Hub `GET /automations`, `synap_list_automations`) and the trigger matcher
 * never do: a pod-wide rule still fires in every space it may.
 *
 * The facts are ONE statement (UNION ALL, one branch per fact), bounded by
 * the space and by the scope ids the candidate rows name:
 *   intent    the space's `settings.intent` (THE reader `readStoredIntent`);
 *   kind      the active kinds homed in the space;
 *   playbook  the subject and output slots of the space's playbooks: homed in
 *             it or shared with it. A POD-WIDE playbook is left out: it runs in
 *             every space, so its kinds made every space show the pod-level
 *             rules that watch them (22 Dec 2026).
 *             The intent and playbook facts are read and folded by the kind
 *             rule's server half (`services/profiles/space-relevance.ts`), so
 *             a space's automations and its kinds rest on the same ones.
 *             Home's "made" read (`services/lifecycle/homes.ts`) and the
 *             health sources keep their own queries, and count pod-wide
 *             playbooks;
 *   project / entity / channel  which of the candidates' scope ids are homed
 *             in the space (an entity by `workspace_id` or, a shared row, the
 *             space it was filed for).
 * A failed read THROWS: a space's list is never shown as empty for want of
 * its facts.
 */
import {
  and,
  asc,
  db,
  desc,
  drizzleSql,
  eq,
  inArray,
  isNull,
  or,
} from "@synap/database";
import {
  automations,
  channels,
  entities,
  profiles,
  projects,
} from "@synap/database/schema";
import type { SQLWrapper } from "drizzle-orm";
import {
  reactionScopeIds,
  reactionUsedIn,
  type ReactionDecl,
  type SpaceFacts,
} from "@synap-core/types/automations";
import { isUuid } from "@synap-core/types/property-render";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import { requestGrantReadsWhole } from "../../utils/grant-spaces.js";
import {
  factName,
  foldKindDeclarations,
  kindDeclarationBranches,
  noFactExtra,
  readFacts,
} from "../profiles/space-relevance.js";

/** Who reads: the access context's inputs (a tRPC, Hub REST or MCP ctx). */
export interface SpaceRelevanceReader {
  userId: string;
  agentUserId?: string | null;
  isHubProtocol?: boolean;
}

/**
 * The most automations a space's list reads before the rule (its own and the
 * pod-level ones it may see). A pod holds tens; past this the list and the
 * hidden count cover the most recently updated ones.
 */
export const SPACE_AUTOMATION_SCAN_CAP = 1000;

/** The rows a space's list may hold: its own and the pod-level ones. */
export function spaceAutomationCandidatesWhere(workspaceId: string) {
  return or(
    isNull(automations.workspaceId),
    eq(automations.workspaceId, workspaceId)
  );
}

/**
 * The trigger keys `reactionUsedIn` reads, projected in SQL (never the whole
 * `triggerConfig` or flow): for a lean read that applies the rule. `filters`
 * keeps only `profileSlug`; the scope ids and the capture `profileSlug` stay.
 */
export function reactionRuleTriggerSql() {
  const of = (cfg: SQLWrapper) => drizzleSql<unknown>`jsonb_build_object(
    'profileSlug', ${cfg}->'profileSlug',
    'projectId', ${cfg}->'projectId',
    'entityId', ${cfg}->'entityId',
    'channelId', ${cfg}->'channelId',
    'filters', jsonb_build_object('profileSlug', ${cfg}->'filters'->'profileSlug')
  )`;
  return {
    triggerConfig: of(drizzleSql`${automations.triggerConfig}`),
    flowTriggerConfig: of(
      drizzleSql`${automations.flowDefinition}->'triggerConfig'`
    ),
  };
}

/** ONE read of what the space declares (`SpaceFacts`), for these candidates. */
export async function readReactionSpaceFacts(
  reader: SpaceRelevanceReader,
  workspaceId: string,
  candidates: readonly ReactionDecl[]
): Promise<SpaceFacts> {
  const ids = { projectIds: [], entityIds: [], channelIds: [] } as Record<
    "projectIds" | "entityIds" | "channelIds",
    string[]
  >;
  for (const c of candidates) {
    if (c.workspaceId !== null) continue;
    const s = reactionScopeIds(c);
    for (const key of ["projectIds", "entityIds", "channelIds"] as const)
      ids[key].push(...s[key].filter(isUuid));
  }
  const uniq = (xs: string[]) => [...new Set(xs)];

  const branches: SQLWrapper[] = [
    ...kindDeclarationBranches(reader, workspaceId),
    db
      .select({
        fact: factName("kind"),
        value: drizzleSql<string | null>`${profiles.slug}::text`.as("value"),
        extra: noFactExtra(),
      })
      .from(profiles)
      .where(
        and(
          eq(profiles.workspaceId, workspaceId),
          eq(profiles.profileKind, "kind"),
          eq(profiles.isActive, true)
        )
      ),
  ];
  const projectIds = uniq(ids.projectIds);
  if (projectIds.length > 0)
    branches.push(
      db
        .select({
          fact: factName("project"),
          value: drizzleSql<string | null>`${projects.id}::text`.as("value"),
          extra: noFactExtra(),
        })
        .from(projects)
        .where(
          and(
            inArray(projects.id, projectIds),
            eq(projects.workspaceId, workspaceId)
          )
        )
    );
  // By id, never a listing: whether the ids a rule's own trigger names are
  // homed here. No read floor and no listing rule (`listableEntityWhere`):
  // it answers only for ids the reader's visible rules already carry, and a
  // rule scoped to a sample row still acts in the space it is homed in.
  const entityIds = uniq(ids.entityIds);
  if (entityIds.length > 0)
    branches.push(
      db
        .select({
          fact: factName("entity"),
          value: drizzleSql<string | null>`${entities.id}::text`.as("value"),
          extra: noFactExtra(),
        })
        .from(entities)
        .where(
          and(
            inArray(entities.id, entityIds),
            isNull(entities.deletedAt),
            or(
              eq(entities.workspaceId, workspaceId),
              and(
                isNull(entities.workspaceId),
                eq(entities.homeWorkspaceId, workspaceId)
              )
            )
          )
        )
    );
  const channelIds = uniq(ids.channelIds);
  if (channelIds.length > 0)
    branches.push(
      db
        .select({
          fact: factName("channel"),
          value: drizzleSql<string | null>`${channels.id}::text`.as("value"),
          extra: noFactExtra(),
        })
        .from(channels)
        .where(
          and(
            inArray(channels.id, channelIds),
            eq(channels.workspaceId, workspaceId)
          )
        )
    );

  const rows = await readFacts(branches);
  const { producedKinds, playbookKinds } = foldKindDeclarations(rows);
  const declaredKinds = new Set([...producedKinds, ...playbookKinds]);
  const homedProjectIds = new Set<string>();
  const homedEntityIds = new Set<string>();
  const homedChannelIds = new Set<string>();
  for (const r of rows) {
    if (r.fact === "kind" && r.value) {
      declaredKinds.add(r.value);
    } else if (r.fact === "project" && r.value) {
      homedProjectIds.add(r.value);
    } else if (r.fact === "entity" && r.value) {
      homedEntityIds.add(r.value);
    } else if (r.fact === "channel" && r.value) {
      homedChannelIds.add(r.value);
    }
  }
  return {
    workspaceId,
    declaredKinds,
    homedProjectIds,
    homedEntityIds,
    homedChannelIds,
  };
}

/**
 * Whether the reader's key withholds the space's playbooks: their subject and
 * output kinds are then missing from the facts, so a pod-level rule that
 * watches one of them would read as "not used". Health answers "cannot tell"
 * for the same case (`playbooksWithheld`, `space-health-sources.ts`).
 */
export function playbooksWithheldFromReader(workspaceId: string): boolean {
  return !requestGrantReadsWhole(workspaceId, "playbook");
}

/**
 * The rows a space uses (`reactionUsedIn`), in their order, and how many
 * POD-LEVEL rows it read and does not use (`hiddenPodLevel`: the pod view
 * lists them). `hiddenPodLevel` is `null` when the count cannot be told: the
 * key withholds the space's playbooks, so a row that watches one of their
 * kinds would be counted as hidden for want of a fact (never folded into 0).
 */
export async function filterUsedInSpace<T extends ReactionDecl>(
  reader: SpaceRelevanceReader,
  workspaceId: string,
  rows: readonly T[]
): Promise<{ used: T[]; hiddenPodLevel: number | null }> {
  if (rows.length === 0) return { used: [], hiddenPodLevel: 0 };
  const facts = await readReactionSpaceFacts(reader, workspaceId, rows);
  const used: T[] = [];
  let hiddenPodLevel = 0;
  for (const r of rows) {
    if (reactionUsedIn(r, facts)) used.push(r);
    else if (r.workspaceId === null) hiddenPodLevel += 1;
  }
  return {
    used,
    hiddenPodLevel: playbooksWithheldFromReader(workspaceId)
      ? null
      : hiddenPodLevel,
  };
}

/** The trigger a flow keeps on itself (`flowDefinition.triggerConfig`), never its steps. */
export const flowTriggerConfigOf = (flowDefinition: unknown): unknown =>
  flowDefinition && typeof flowDefinition === "object"
    ? (flowDefinition as { triggerConfig?: unknown }).triggerConfig
    : undefined;

/**
 * The `automations.list` frame op inside a space (the map): the automations
 * the space uses, under the reader's floor and its key's grant (the same
 * `scopedDb` predicate as `automations.list`), most recently updated first,
 * paged AFTER the rule, plus the pod-level ones it does not use
 * (`hiddenPodLevel`, a door to the pod view; `null` = cannot tell, see
 * `filterUsedInSpace`). It reads at most `SPACE_AUTOMATION_SCAN_CAP` rows:
 * `truncated` says when more candidates existed than were read.
 */
export async function listAutomationsUsedInSpace(
  reader: SpaceRelevanceReader,
  input: {
    workspaceId: string;
    status?: "draft" | "active" | "paused" | "error";
    limit: number;
    offset?: number;
  }
): Promise<{
  automations: Array<typeof automations.$inferSelect>;
  hiddenPodLevel: number | null;
  truncated: boolean;
}> {
  const visibility = scopedDb(AccessContext.from(reader)).predicate(
    automations
  );
  const read = await db
    .select()
    .from(automations)
    .where(
      and(
        visibility,
        spaceAutomationCandidatesWhere(input.workspaceId),
        input.status ? eq(automations.status, input.status) : undefined
      )
    )
    .orderBy(desc(automations.updatedAt), asc(automations.id))
    // One past the cap: a row beyond it is how a truncation is known.
    .limit(SPACE_AUTOMATION_SCAN_CAP + 1);
  const truncated = read.length > SPACE_AUTOMATION_SCAN_CAP;
  const rows = truncated ? read.slice(0, SPACE_AUTOMATION_SCAN_CAP) : read;
  const { used, hiddenPodLevel } = await filterUsedInSpace(
    reader,
    input.workspaceId,
    rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      status: r.status,
      triggerType: r.triggerType,
      triggerConfig: r.triggerConfig,
      flowTriggerConfig: flowTriggerConfigOf(r.flowDefinition),
    }))
  );
  const keep = new Set(used.map((u) => u.id));
  const offset = input.offset ?? 0;
  return {
    automations: rows
      .filter((r) => keep.has(r.id))
      .slice(offset, offset + input.limit),
    hiddenPodLevel,
    truncated,
  };
}
