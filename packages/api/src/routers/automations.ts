/**
 * Automations Router
 *
 * CRUD for workflow automations + run history.
 * Automations are created as drafts (typically by AI), then activated by the user.
 */

import { doorMeta } from "../access/door-rule.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withoutServerOwnedAutomationMetadata } from "../services/automations/server-metadata.js";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { router, protectedProcedure } from "../trpc.js";
import { AccessContext, scopedDb } from "../access/index.js";
import {
  listedError,
  listedRunColumns,
  readRunContent,
} from "../services/runs/run-content.js";
import { automationGoalsAndHealth } from "../services/playbooks/workers.js";
// The `capabilities` table has NO access-registry VisibilityRule, so its floor is
// the canonical `userVisibleWhere` (same predicate `resolveCapabilityMode` and the
// capabilities router apply) — a pod-wide (null-workspace) capability is visible to
// all, a workspace one only to its members/owner.
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  assertMayStartAutomation,
  assertOwnerChangesAutomation,
  assertRunInputAllowed,
  assertSubAutomationsSameOwner,
} from "../services/automations/owner-rule.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../utils/permission-check.js";
import { stableStringify } from "../utils/stable-stringify.js";
import { stampPlaybookRunIds } from "../services/automations/playbook-run-ids.js";
import { normalizeEventSource } from "../lib/event-helpers.js";
import { getDefaultActiveService } from "../utils/intelligence-routing.js";
// Import from events/unified sub-path because tsup's code-splitting drops
// validateEventPattern from the main index.js and events/index.js bundles.
// The same sub-path is the SSOT for the emittable-event grammar (SUBJECT_TYPES
// × EVENT_ACTIONS) + the connector / message-alias / observation families that
// `validateEventPattern` accepts — the honest-menu "catalog" tier derives from
// these constants rather than a hand-invented list.
import {
  validateEventPattern,
  SUBJECT_TYPES,
  EVENT_ACTIONS,
  CONNECTOR_SUBJECT_TYPES,
  DOMAIN_SUBJECT_TYPES,
  MESSAGE_ALIAS_PATTERNS,
  OBSERVATION_NAMESPACES,
} from "@synap-core/types/events/unified";
// The event CATALOG (definitions, not the grammar): the only declared home of
// `filterKeys`, which the runtime matcher really evaluates. Read here so the
// WHERE menu for a non-entity trigger is derived from it rather than invented.
//
// ⚠️ SUB-PATH, deliberately — same reason as the `events/unified` import above,
// plus one of its own: 33 test files `vi.mock("@synap/events")` for its
// pg-boss-backed delivery, and a mock replaces the WHOLE module, so a
// barrel import of a pure constant table makes four unrelated suites fail at
// IMPORT time with "No `getEventCatalog` export is defined on the mock". The
// sub-path is not mocked, and `event-types.ts` pulls in nothing impure (the
// pure `generator.ts`, its logged half and the zod payload schemas of
// `@synap-core/types/fact-catalog`), so this costs no runtime weight.
import { getEventCatalog } from "@synap/events/event-types";
// Vocabulary door — the ONE place machine tokens become human words. Trigger
// events use PAST mood ("A task was created"); actions use IMPERATIVE mood
// ("Create an entity"). Never a hand-written label map (see .claude/rules/vocabulary.md).
import { humanizeToken, OBJECT_KINDS } from "@synap-core/types/vocabulary";
import { listCapabilities } from "../services/capabilities/capability-registry.js";
import {
  projectRunnableActions,
  type RunnableCapabilityAction,
} from "../services/capabilities/action-projection.js";
import { validateTriggerFilters } from "@synap-core/types/automations/filter-operators";
import {
  findStepsRefusal,
  recordClauseRefusal,
} from "../utils/record-clause-where.js";
import {
  keepRecordClause,
  actionPhrase,
  eventPatternWhenText,
  readAutomationAudience,
  readAutomationReadScope,
  readAutomationSaveSpace,
  readMaxAiDispatchesPerDay,
  readMaxRunsPerDay,
  readWebhookFilter,
  unfilteredAiFanoutError,
} from "@synap-core/types/automations";
import { rankRouteCandidates } from "../services/routing/suggest-routes.js";
import {
  flowValidationErrorMessage,
  type FlowValidationResolvers,
} from "../services/automations/validate-flow.js";
import { visibleSkillsWhere } from "../services/skills/visibility.js";
import {
  getDb,
  isUsableInSpace,
  usableInSpaceWhere,
  notUsableInSpaceReason,
  eq,
  ne,
  and,
  or,
  isNull,
  inArray,
  gt,
  lt,
  asc,
  desc,
  count,
  drizzleSql,
  automations,
  automationRuns,
  channels,
  playbooks,
  skills,
  events,
  capabilities,
  ChannelRepository,
  getActingAgentUserId,
  approvesNoDefinition,
  getRequestGrant,
  ownerAndActor,
  insertAutomation,
  automationDefinitionHash,
  automationApprovalHolds,
  setAutomationStatus,
  syncScheduleWaits,
  withCronTimezone,
  syncPlaybookRunStarters,
  verifyPermission,
  pinAutomationPlaybooks,
  playbookRefsStartedBy,
} from "@synap/database";
import { requiredPermissionFor } from "@synap/governance-policy";
import type {
  AutomationColumnsPatch,
  InsertedAutomation,
  AutomationTriggerConfig,
  OwnerAndActor,
  FlowDefinition,
  OutputNodeDef,
} from "@synap/database";
// Shared with the runtime run-narration resolver (post-run-summary.ts): the ONE
// SSOT for `metadata.resultRouting`. Imported (not re-copied) — the static
// feedTargets resolver must classify routing identically to `resolveRunChannel`.
import {
  resolveResultRouting,
  selectRunChannelBranch,
} from "@synap/jobs/utils/post-run-summary.js";
import { subjectEntityIdFromPayload } from "@synap/jobs/utils/run-subject.js";
import { actingAgentUserId } from "./hub-protocol/utils.js";
import { personIsApproving } from "../services/capabilities/skill-born-approved.js";
import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import { loadRunCounts } from "../services/proposals/automation-health.js";
import {
  bindDeclaredWebhookSource,
  declaredWebhookSource,
  findInboundWebhookSourceByName,
} from "../services/webhooks/inbound-source.js";
import {
  GRANT_OWNER_WIDE_UNSUPPORTED,
  isUnboundedFullAccess,
} from "../access/grant-door-fence.js";
import { TRPCError } from "@trpc/server";
import {
  readCompiledStartOwner,
  readStartsProcessFor,
  type StartsProcess,
} from "../services/playbooks/playbook-automation-links.js";
import { isCronTimezone, nextCronRunAtFor } from "@synap/shared-utils";
import {
  automationReachesOutside,
  outwardAutomationReason,
} from "../services/automations/outward-flow.js";
import {
  decodeDefinitionCursor,
  encodeDefinitionCursor,
} from "../utils/keyset-cursor.js";

const automationDataContractItemBase = {
  id: z.string().min(1),
  label: z.string().min(1).max(200),
  nodeIds: z
    .array(z.string().min(1))
    .min(1)
    .describe(
      "Ids of the nodes in THIS submission's flowDefinition that implement this line. Every id MUST match a node you are sending in flowDefinition.nodes — an unknown id is rejected. Reference the trigger node by its own id."
    ),
};

/**
 * The ONE definition of the "Gets data / Stores in Synap / Reacts & sends"
 * contract every AI-authored automation must carry on `metadata.dataContract`.
 * Exported so the MCP tool surface can DERIVE its published JSON Schema from it
 * (`routers/mcp/tools/index.ts`) instead of hand-copying a second shape that
 * would silently drift from the gate that rejects it.
 */
export const automationDataContractSchema = z
  .object({
    version: z.literal(1),
    mode: z.enum(["ingest", "react", "ingest_and_react"]),
    gets: z
      .array(
        z.object({
          ...automationDataContractItemBase,
          origin: z.enum(["external", "synap", "schedule", "manual"]),
          event: z.string().min(1).max(300),
          provider: z.string().min(1).max(100).optional(),
        })
      )
      .min(1),
    stores: z.array(
      z.object({
        ...automationDataContractItemBase,
        resource: z.string().min(1).max(200),
      })
    ),
    reacts: z.array(
      z.object({
        ...automationDataContractItemBase,
        kind: z.enum([
          "synap_write",
          "external_write",
          "notification",
          "agent",
          "process",
        ]),
        destination: z.string().min(1).max(200).optional(),
      })
    ),
  })
  .superRefine((value, context) => {
    const sectionsMatchMode =
      (value.mode === "ingest" &&
        value.stores.length > 0 &&
        value.reacts.length === 0) ||
      (value.mode === "react" &&
        value.stores.length === 0 &&
        value.reacts.length > 0) ||
      (value.mode === "ingest_and_react" &&
        value.stores.length > 0 &&
        value.reacts.length > 0);
    if (!sectionsMatchMode) {
      context.addIssue({
        code: "custom",
        message:
          "Data contract mode must match its Stores in Synap and Reacts & sends sections.",
        path: ["mode"],
      });
    }
  });

/**
 * Flatten a contract parse failure into one actionable sentence.
 *
 * The mode↔sections rule lives in a `.superRefine`, which JSON Schema cannot
 * express — so the schema the MCP tool publishes accepts payloads this parse
 * rejects. That is tolerable ONLY if the rejection says which rule was broken;
 * otherwise the agent is told it omitted the thing it provided.
 */
function describeContractIssues(error: z.ZodError): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const issue of error.issues) {
    const where = issue.path.length > 0 ? issue.path.join(".") : "contract";
    const line = `${where}: ${issue.message}`;
    if (seen.has(line)) continue;
    seen.add(line);
    parts.push(line);
    if (parts.length === 4) break; // enough to act on; not a wall of text
  }
  return parts.join("; ");
}

function validateAiAutomationDataContract(
  input: {
    agentUserId?: string;
    source?: "user" | "ai" | "intelligence" | "system" | "agent";
    metadata?: Record<string, unknown>;
    flowDefinition: { nodes: Array<Record<string, unknown>> };
  },
  context: z.RefinementCtx
): void {
  const isAiAuthored =
    input.agentUserId != null ||
    input.source === "ai" ||
    input.source === "agent";
  if (!isAiAuthored) return;

  const parsed = automationDataContractSchema.safeParse(
    input.metadata?.dataContract
  );
  if (!parsed.success) {
    context.addIssue({
      code: "custom",
      path: ["metadata", "dataContract"],
      // ABSENT and INVALID are different failures and must read differently.
      // Saying "requires an explicit contract" to an agent that SENT one — it
      // merely tripped the mode↔sections rule, which the published JSON Schema
      // cannot express — makes it retry the identical payload forever. Carry the
      // real reasons through.
      message:
        input.metadata?.dataContract === undefined
          ? "AI-authored automations require an explicit Gets data / Stores in Synap / Reacts & sends contract."
          : `The Gets data / Stores in Synap / Reacts & sends contract is invalid: ${describeContractIssues(parsed.error)}`,
    });
    return;
  }

  for (const issue of findUnknownDataContractNodeReferences(
    parsed.data,
    input.flowDefinition
  )) {
    context.addIssue({
      code: "custom",
      path: [
        "metadata",
        "dataContract",
        issue.section,
        issue.itemIndex,
        "nodeIds",
        issue.nodeIndex,
      ],
      message: `Data contract references unknown flow node "${issue.nodeId}".`,
    });
  }
}

interface UnknownDataContractNodeReference {
  section: "gets" | "stores" | "reacts";
  itemIndex: number;
  nodeIndex: number;
  nodeId: string;
}

function findUnknownDataContractNodeReferences(
  contract: z.infer<typeof automationDataContractSchema>,
  flowDefinition: { nodes: Array<Record<string, unknown>> }
): UnknownDataContractNodeReference[] {
  const flowNodeIds = new Set(
    flowDefinition.nodes.flatMap((node) =>
      typeof node.id === "string" && node.id.length > 0 ? [node.id] : []
    )
  );
  const unknownReferences: UnknownDataContractNodeReference[] = [];
  for (const section of ["gets", "stores", "reacts"] as const) {
    contract[section].forEach((item, itemIndex) => {
      item.nodeIds.forEach((nodeId, nodeIndex) => {
        if (flowNodeIds.has(nodeId)) return;
        unknownReferences.push({
          section,
          itemIndex,
          nodeIndex,
          nodeId,
        });
      });
    });
  }
  return unknownReferences;
}

/**
 * Resolve `skillName` → `skillId` on `skill` flow nodes that carry a name but no
 * id (the template-friendly authoring form: a capability seeds a skill + an
 * automation that references it by its stable name, since the runtime id isn't
 * known at author time — mirrors `playbook_run`'s id-OR-name). Mutates the flow
 * in place BEFORE it is persisted (and before it is carried into an AI proposal),
 * so the runtime always sees a concrete `skillId`. It uses the runtime's active
 * skill visibility predicate. Unresolved names are left as-is; the validation
 * resolver rejects them before either persistence door reaches this helper.
 */
async function injectSkillIdsFromNames(
  database: Awaited<ReturnType<typeof getDb>>,
  flow: { nodes: Array<Record<string, unknown>>; edges: unknown[] },
  workspaceId: string | null | undefined,
  userId: string
): Promise<void> {
  for (const node of flow.nodes) {
    if (node?.type !== "skill") continue;
    const data = (node.data ?? {}) as Record<string, unknown>;
    const skillName =
      typeof data.skillName === "string" ? data.skillName.trim() : "";
    const hasId =
      typeof data.skillId === "string" && data.skillId.trim().length > 0;
    if (hasId || !skillName) continue;
    const [match] = await database
      .select({ id: skills.id })
      .from(skills)
      .where(
        and(
          eq(skills.name, skillName),
          eq(skills.status, "active"),
          visibleSkillsWhere(userId, workspaceId ?? undefined)
        )
      )
      .limit(1);
    if (match) {
      data.skillId = match.id;
      node.data = data;
    }
  }
}

/**
 * Resolve a by-name `playbook_run` node to its id at save
 * (`stampPlaybookRunIds`, the one rule; Process wave W2: one link per
 * relation), looked up through the validator's own access
 * (`playbookValidationAccess`: what the author may reference, archived out).
 */
async function injectPlaybookIdsFromNames(
  flow: { nodes: Array<Record<string, unknown>>; edges: unknown[] },
  workspaceId: string | null | undefined,
  userId: string
): Promise<void> {
  await stampPlaybookRunIds(flow, (names) =>
    scopedDb(playbookValidationAccess(userId, workspaceId)).findMany<{
      id: string;
      name: string;
    }>(playbooks, {
      columns: { id: true, name: true },
      where: and(
        ne(playbooks.status, "archived"),
        inArray(playbooks.name, [...names])
      ),
    })
  );
}

/**
 * Load only the catalog references carried by one submitted flow, then expose
 * them through the pure validator's synchronous resolver contract. This keeps
 * validation at the author door without turning every create/update into an
 * unbounded catalog scan.
 *
 * Skill and capability references use the same active, caller-visible skill
 * predicate as the runtime capability dispatcher. Playbook references follow
 * the runner's workspace-or-pod resolution (an id has priority over a name).
 */
/**
 * The access context a playbook REFERENCE is resolved through.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * The OFFER door (`availableActionsFor`) listed playbooks through
 * `scopedDb(access)` — the canonical read door, which applies the registered
 * `playbooks` VisibilityRule: every workspace the caller belongs to, plus
 * pod-wide. The VALIDATE door here used a RAW `database.select` narrowed to
 * `isNull(playbooks.workspaceId)` whenever no workspace was set. Those are two
 * different answers to one question — "which playbooks may this rule reference"
 * — and the pod has ZERO pod-wide playbooks, so at pod altitude the picker
 * offered 22 and the validator accepted none. Choosing any playbook in the
 * browser rule editor then failed on save with "references a playbook that does
 * not exist" about a playbook that plainly does.
 *
 * This is ALIGNMENT to the canonical read door, not a widening: a playbook the
 * caller can already SEE in the picker is one the caller may reference. The
 * floor is unchanged — `scopedDb` still ANDs the user/membership predicate, so
 * a playbook in a workspace the caller does not belong to stays invisible here
 * exactly as it is in the picker.
 *
 * ── THE LENS, AND WHY IT MIRRORS THE OFFER DOOR EXACTLY ─────────────────────
 * `undefined` = all my workspaces + globals (what the picker does when
 * `scope.workspaceId` is absent); a workspace id = that workspace + globals
 * (what the picker's `or(isNull, eq)` does). `null` is deliberately NOT used —
 * that is globals-only, the very narrowing this fixes.
 *
 * The read path consumes only `userId` (see `AccessContext`'s SCOPE note:
 * operator and agent are scoped identically), so minting an operator context
 * from the same user id yields the same visibility an agent caller would get.
 */
export function playbookValidationAccess(
  userId: string,
  workspaceId: string | null | undefined
): AccessContext {
  const access = AccessContext.operator({ userId });
  return workspaceId ? access.withLens(workspaceId) : access;
}

/**
 * The names of the processes a flow's `playbook_run` steps start BY ID, as the
 * caller may read them: ONE `IN (...)` read for the whole flow, floored by the
 * access layer, so a page names every step without one call per step
 * (automation page, wave c9674a99, 19 Dec 2026). A process the caller cannot
 * read, or that no longer exists, is absent: the page says so, never "Run".
 * A FAILED read is `null`, never `[]`: the automation still loads, and the
 * page says the names could not be read instead of calling every process gone.
 */
async function readFlowProcessNames(
  ctx: Parameters<typeof AccessContext.from>[0],
  flowDefinition: unknown
): Promise<Array<{ id: string; name: string }> | null> {
  const nodes = (flowDefinition as { nodes?: unknown } | null)?.nodes;
  const ids = new Set<string>();
  for (const node of Array.isArray(nodes) ? nodes : []) {
    const n = node as { type?: unknown; data?: { playbookId?: unknown } };
    const id = n?.type === "playbook_run" ? n.data?.playbookId : undefined;
    // A malformed id would fail the uuid column's cast: it names nothing.
    if (typeof id === "string" && isUuid(id)) ids.add(id);
  }
  if (ids.size === 0) return [];
  try {
    return await scopedDb(AccessContext.from(ctx)).findMany<{
      id: string;
      name: string;
    }>(playbooks, {
      columns: { id: true, name: true },
      where: inArray(playbooks.id, [...ids]),
    });
  } catch (err) {
    processNamesLog.error(
      { err },
      "automations.get: process names read failed"
    );
    return null;
  }
}

const processNamesLog = createLogger({ module: "automations-process-names" });

/** A playbook a flow's `playbook_run` node names BY ID, with its home. */
type ReferencedPlaybook = {
  id: string;
  name: string;
  workspaceId: string | null;
};

async function loadFlowValidationResolvers(
  database: Awaited<ReturnType<typeof getDb>>,
  flow: { nodes: Array<Record<string, unknown>>; edges: unknown[] },
  workspaceId: string | null | undefined,
  userId: string
): Promise<{
  resolvers: FlowValidationResolvers;
  playbooksById: ReferencedPlaybook[];
}> {
  const verbIds = new Set<string>();
  const skillIds = new Set<string>();
  const skillNames = new Set<string>();
  const playbookIds = new Set<string>();
  const playbookNames = new Set<string>();

  for (const node of flow.nodes) {
    if (!node || typeof node !== "object") continue;
    const data = node.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const nodeData = data as Record<string, unknown>;
    const stringValue = (key: string) =>
      typeof nodeData[key] === "string" && nodeData[key].trim().length > 0
        ? (nodeData[key] as string)
        : undefined;

    if (node.type === "capability") {
      const verbId = stringValue("verbId");
      if (verbId) verbIds.add(verbId);
    } else if (node.type === "skill") {
      const skillId = stringValue("skillId");
      const skillName = stringValue("skillName");
      if (skillId) skillIds.add(skillId);
      else if (skillName) skillNames.add(skillName);
    } else if (node.type === "playbook_run") {
      const playbookId = stringValue("playbookId");
      const playbookName = stringValue("playbookName");
      if (playbookId) playbookIds.add(playbookId);
      else if (playbookName) playbookNames.add(playbookName);
    }
  }

  const skillReferenceNames = [...new Set([...verbIds, ...skillNames])];
  const skillReferenceIds = [...skillIds];
  const playbookReferenceIds = [...playbookIds];
  const playbookReferenceNames = [...playbookNames];

  const skillRows =
    skillReferenceIds.length > 0 || skillReferenceNames.length > 0
      ? await database
          .select({ id: skills.id, name: skills.name })
          .from(skills)
          .where(
            and(
              visibleSkillsWhere(userId, workspaceId ?? undefined),
              eq(skills.status, "active"),
              skillReferenceIds.length > 0 && skillReferenceNames.length > 0
                ? or(
                    inArray(skills.id, skillReferenceIds),
                    inArray(skills.name, skillReferenceNames)
                  )
                : skillReferenceIds.length > 0
                  ? inArray(skills.id, skillReferenceIds)
                  : inArray(skills.name, skillReferenceNames)
            )
          )
      : [];

  // By id: any playbook the author can see (usability in the automation's
  // space is placement's question, `placeFlowByPlaybooks`, which names the
  // fix). By name: the lens, as the run resolves a name in its own space.
  const readPlaybooks = (
    lens: string | null | undefined,
    where: ReturnType<typeof inArray>
  ) =>
    scopedDb(playbookValidationAccess(userId, lens)).findMany<{
      id: string;
      name: string;
      workspaceId: string | null;
    }>(playbooks, {
      columns: { id: true, name: true, workspaceId: true },
      // Archived playbooks are not referenceable, matching the OFFER door.
      where: and(ne(playbooks.status, "archived"), where),
    });
  const playbookRows = [
    ...(playbookReferenceIds.length > 0
      ? await readPlaybooks(
          undefined,
          inArray(playbooks.id, playbookReferenceIds)
        )
      : []),
    ...(playbookReferenceNames.length > 0
      ? await readPlaybooks(
          workspaceId,
          inArray(playbooks.name, playbookReferenceNames)
        )
      : []),
  ];

  const foundSkillIds = new Set(skillRows.map((skill) => skill.id));
  const foundSkillNames = new Set(skillRows.map((skill) => skill.name));
  const foundPlaybookIds = new Set(playbookRows.map((playbook) => playbook.id));
  const foundPlaybookNames = new Set(
    playbookRows.map((playbook) => playbook.name)
  );

  return {
    resolvers: {
      verbExists: (verbId) => foundSkillNames.has(verbId),
      skillExists: ({ skillId, skillName }) =>
        skillId
          ? foundSkillIds.has(skillId)
          : !!skillName && foundSkillNames.has(skillName),
      playbookExists: ({ playbookId, playbookName }) =>
        playbookId
          ? foundPlaybookIds.has(playbookId)
          : !!playbookName && foundPlaybookNames.has(playbookName),
    },
    playbooksById: playbookRows.filter((row) => playbookIds.has(row.id)),
  };
}

/**
 * The space a flow's playbooks run in, for an automation filed in `workspaceId`
 * (`null` = pod-wide). A playbook runs only where it is usable (the run door's
 * rule, `usableInSpace`: its home, a space it is shared with, or anywhere when
 * pod-wide), so a pod-wide
 * automation naming a space playbook would fire runs that are refused
 * everywhere but there.
 *
 *  - every playbook usable in `workspaceId` → `workspaceId` (nothing moves);
 *  - a pod-wide automation whose space playbooks share ONE home → that home
 *    (`adopted`): the automation is filed where its playbooks run;
 *  - anything else → a refusal naming the fix.
 *
 * Only playbooks named BY ID are placed: a name-only node is resolved by name
 * in the run's own space when it runs (`resolveRunnablePlaybook`). An update
 * never moves a stored automation (`adopt: false`): it is refused instead.
 */
async function placeFlowByPlaybooks(
  database: Awaited<ReturnType<typeof getDb>>,
  referenced: ReferencedPlaybook[],
  workspaceId: string | null,
  { adopt }: { adopt: boolean }
): Promise<{ workspaceId: string | null; adopted: boolean }> {
  const away: ReferencedPlaybook[] = [];
  for (const pb of referenced) {
    if (!(await isUsableInSpace(database, "playbook", pb, workspaceId))) {
      away.push(pb);
    }
  }
  if (away.length === 0) return { workspaceId, adopted: false };
  const homes = [
    ...new Set(
      referenced
        .map((pb) => pb.workspaceId)
        .filter((id): id is string => id !== null)
    ),
  ];
  if (adopt && workspaceId === null && homes.length === 1) {
    return { workspaceId: homes[0]!, adopted: true };
  }
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      homes.length > 1
        ? `This automation names playbooks of ${homes.length} spaces (${homes.join(", ")}), and a playbook runs only where it is usable: make one automation per space.`
        : `${notUsableInSpaceReason("Playbook", away[0]!, workspaceId)} Or create this automation in that space (workspaceId ${homes[0]}).`,
  });
}

/**
 * One-line human summary of an entity-create trigger for a UI card: the kind
 * the rule's filter names, or any entity when it names none.
 */
function summarizeEntityCreateTrigger(profileSlug: string | null): string {
  return profileSlug ? `On ${profileSlug} created` : "On any entity created";
}

type AutomationDatabase = Awaited<ReturnType<typeof getDb>>;

interface AutomationMaterializationInput {
  workspaceId?: string | null;
  name: string;
  description?: string;
  triggerType: "event" | "cron" | "webhook" | "manual";
  triggerConfig: Record<string, unknown>;
  flowDefinition: {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  };
  /** Absent = the author stated none: `draft` unless an approval activates it. */
  status?: "draft" | "active" | "paused" | "error";
  metadata?: Record<string, unknown>;
  state?: Record<string, unknown>;
  source?: "user" | "ai" | "intelligence" | "system" | "agent";
}

/**
 * CREATE/UPDATE-DOOR GATE for `triggerConfig.filters`.
 *
 * The runtime evaluator (`@synap/jobs` automation-trigger-matcher `matchFilters`)
 * and this validator share ONE operator vocabulary
 * (`@synap-core/types/automations/filter-operators`), so the door can never
 * accept a filter the matcher cannot evaluate — the exact drift that left every
 * event-automation on the pod permanently unreachable while reporting
 * `status: active`.
 *
 * This gate matters MORE than a normal input check because `automation.create`
 * sits on the pod's auto-approve list: an agent-authored automation materializes
 * with no human review, so there is no second reader to notice a filter that can
 * never match. Every shape rejected here matches zero events under BOTH the old
 * and the new matcher, so it can never reject an automation that works.
 */
function assertValidTriggerFilters(filters: unknown): void {
  const result = validateTriggerFilters(filters);
  if (!result.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: result.error });
  }
}

/**
 * CREATE/UPDATE-DOOR GATE for `triggerConfig.record` ("...and the record
 * matches"): the matcher's own reader, then the clause compiled as the matcher
 * compiles it. `toCome`: a package not installed yet may bring the kind the
 * clause names, so only its shape is judged; the install's create judges it.
 */
async function assertValidRecordClause(
  triggerType: string,
  triggerConfig: Record<string, unknown>,
  createdBy: string,
  toCome?: ToCome
): Promise<void> {
  if (triggerConfig.record === undefined || triggerConfig.record === null)
    return;
  const refuse = (message: string) =>
    new TRPCError({ code: "BAD_REQUEST", message });
  if (triggerType !== "event") {
    throw refuse(
      `triggerConfig.record asks about the record an event is about: a ${triggerType} trigger has none.`
    );
  }
  const refusal = await recordClauseRefusal(triggerConfig, createdBy, {
    shapeOnly: !!toCome,
  });
  if (refusal) throw refuse(refusal);
}

/**
 * CREATE/UPDATE-DOOR GATE for `triggerConfig.maxRunsPerDay` — the SAME reader
 * the trigger matcher enforces it with (`readMaxRunsPerDay`), so the door can
 * never store a cap the runtime would ignore.
 */
function assertValidDailyCap(triggerConfig: unknown): void {
  const result = readMaxRunsPerDay(triggerConfig);
  if (!result.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: result.error });
  }
  // The AI dispatch daily cap — the SAME reader the executor enforces it with.
  const aiCap = readMaxAiDispatchesPerDay(triggerConfig);
  if (!aiCap.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: aiCap.error });
  }
}

/**
 * CREATE/UPDATE-DOOR GATE for `triggerConfig.audience` — the SAME reader the
 * trigger matcher selects with (`readAutomationAudience`), so the door never
 * stores an audience the runtime would read as something else. `everyone` is
 * a governed field like any other: an agent's create lands as a draft and its
 * activation always proposes (`proposeAgentActivation`), and an agent's update
 * goes through `gateAgentAutomationChange`; nothing here bypasses either.
 */
const TRIGGER_CONFIG_DESCRIPTION =
  "Trigger settings. audience: whose events a POD-WIDE automation answers to — 'me' (default; the person's own events and their agents') or 'everyone' (any member's, in a space the person can see). saveWorkspaceId: the space a POD-WIDE automation saves to when its run is in no space; without it such a run changes no record. record: an event trigger's '...and the record matches', { profileSlug, filters: [{ field, operator, value }] } in the view filter grammar; an update that omits it keeps it, null removes it.";

function assertValidAudience(triggerConfig: unknown): void {
  const result = readAutomationAudience(triggerConfig);
  if (!result.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: result.error });
  }
}

/**
 * CREATE/UPDATE-DOOR GATE for `triggerConfig.readScope`: the SAME reader the
 * executor reads its runs' records with (`readAutomationReadScope`).
 */
function assertValidReadScope(triggerConfig: unknown): void {
  const result = readAutomationReadScope(triggerConfig);
  if (!result.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: result.error });
  }
}

/**
 * CREATE/UPDATE-DOOR GATE for `triggerConfig.saveWorkspaceId`: only on an
 * automation that covers all spaces, naming a space the caller may write in.
 * The run asks again for the owner (`decideAutomationWrite`): this only keeps
 * a choice that could never work from being stored.
 */
async function assertValidSaveSpace(
  database: AutomationDatabase,
  triggerConfig: unknown,
  automationWorkspaceId: string | null | undefined,
  userId: string
): Promise<void> {
  const read = readAutomationSaveSpace(triggerConfig);
  if (!read.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: read.error });
  }
  if (read.value === null) return;
  if (automationWorkspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "triggerConfig.saveWorkspaceId is only for an automation that covers all spaces: this one belongs to a space and saves there.",
    });
  }
  const access = await verifyPermission({
    db: database,
    userId,
    workspace: { id: read.value },
    requiredPermission: requiredPermissionFor("create"),
  });
  if (!access.allowed) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "You cannot save to that space: it does not exist, or you may not write in it.",
    });
  }
  // A key limited to some spaces points an automation at no other.
  await assertKeyMayWrite({
    subjectType: "entity",
    action: "create",
    workspaceId: read.value,
  });
}

/**
 * CREATE/UPDATE-DOOR GATE for a cron trigger's `timezone` — asked of the SAME
 * clock the scheduler fires with (`isCronTimezone` → `nextCronRunAt`), so the
 * door never stores a zone the scheduler would park as unschedulable. Absent =
 * its owner's zone (UTC when they have set none), or the zone of the config an
 * update replaces (`withCronTimezone`).
 */
function assertValidCronTimezone(
  triggerType: string,
  triggerConfig: Record<string, unknown>
): void {
  if (triggerType !== "cron") return;
  const timezone = triggerConfig.timezone;
  if (timezone === undefined || timezone === null) return;
  if (typeof timezone !== "string" || !isCronTimezone(timezone)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Unknown time zone ${JSON.stringify(timezone)}: triggerConfig.timezone must be an IANA time zone name such as "Europe/Paris" or "UTC" (leave it out for the owner's time zone, UTC when they have set none; an update keeps the current one).`,
    });
  }
}

/**
 * CREATE/UPDATE-DOOR GATE for a webhook trigger's event filter
 * (`webhookEvents` / `webhookActions`) — the SAME reader the trigger matcher
 * drops deliveries with (`readWebhookFilter`), so the door never stores a
 * filter the matcher would read differently (it fails closed on one).
 */
function assertValidWebhookFilter(
  triggerType: string,
  triggerConfig: Record<string, unknown>
): void {
  if (triggerType !== "webhook") return;
  const result = readWebhookFilter(triggerConfig);
  if (!result.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: result.error });
  }
}

/**
 * The write-time warning for a webhook automation with no event filter
 * (decision D8: warn, never refuse): every delivery of its source starts it.
 */
function unfilteredWebhookNote(
  triggerType: string,
  triggerConfig: Record<string, unknown>
): string {
  if (triggerType !== "webhook") return "";
  const read = readWebhookFilter(triggerConfig);
  return read.ok && read.filter === null
    ? " Warning: no triggerConfig.webhookEvents, so EVERY delivery of its source starts a run; list the events it acts on."
    : "";
}

/**
 * CREATE/UPDATE-DOOR GATE for an AI fan-out over an unfiltered `query` — THE
 * rule (`unfilteredAiFanoutError`, @synap-core/types/automations). Only the
 * flow being submitted is checked; a stored automation is never rewritten.
 */
function assertFilteredAiFanout(flowDefinition: unknown): void {
  const error = unfilteredAiFanoutError(flowDefinition);
  if (error) throw new TRPCError({ code: "BAD_REQUEST", message: error });
}

/** CREATE/UPDATE-DOOR GATE for a find step's filters (`findStepsRefusal`). */
async function assertFindStepsReadable(
  ...args: Parameters<typeof findStepsRefusal>
): Promise<void> {
  const refusal = await findStepsRefusal(...args);
  if (refusal) throw new TRPCError({ code: "BAD_REQUEST", message: refusal });
}

/**
 * What a package brings before its automations are made, so that naming it is
 * not an error yet. `unsure`: it also brings things nobody could list here, so
 * a missing name proves nothing.
 */
export interface ToCome {
  skills: ReadonlySet<string>;
  playbooks: ReadonlySet<string>;
  unsure: boolean;
}

/** Everything the create door refuses a definition for. Writes nothing. */
async function checkAutomationDefinition(
  database: AutomationDatabase,
  input: AutomationMaterializationInput,
  createdBy: string,
  toCome?: ToCome
): Promise<{ playbooksById: ReferencedPlaybook[] }> {
  // A malformed inbound webhook source declaration is refused before any
  // proposal is filed (it binds after governance, at insert).
  declaredWebhookSource(input.triggerType, input.triggerConfig);
  if (input.source === "ai" || input.source === "agent") {
    const contract = automationDataContractSchema.safeParse(
      input.metadata?.dataContract
    );
    if (!contract.success) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "AI-authored automations require an explicit Gets data / Stores in Synap / Reacts & sends contract.",
      });
    }
    const unknownReferences = findUnknownDataContractNodeReferences(
      contract.data,
      input.flowDefinition
    );
    if (unknownReferences.length > 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Data contract references unknown flow node "${unknownReferences[0]?.nodeId}".`,
      });
    }
  }

  if (
    input.triggerType === "event" &&
    typeof input.triggerConfig.eventPattern === "string"
  ) {
    try {
      validateEventPattern(input.triggerConfig.eventPattern);
    } catch (error) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: (error as Error).message,
      });
    }
  }

  if (input.triggerType === "event") {
    assertValidTriggerFilters(input.triggerConfig.filters);
  }
  await assertValidRecordClause(
    input.triggerType,
    input.triggerConfig,
    createdBy,
    toCome
  );
  assertValidDailyCap(input.triggerConfig);
  assertValidAudience(input.triggerConfig);
  assertValidReadScope(input.triggerConfig);
  await assertValidSaveSpace(
    database,
    input.triggerConfig,
    input.workspaceId,
    createdBy
  );
  assertValidCronTimezone(input.triggerType, input.triggerConfig);
  assertValidWebhookFilter(input.triggerType, input.triggerConfig);

  const { resolvers: here, playbooksById } = await loadFlowValidationResolvers(
    database,
    input.flowDefinition,
    input.workspaceId,
    createdBy
  );
  const comes = (names: "skills" | "playbooks", name?: string) =>
    !!toCome && (toCome.unsure || (!!name && toCome[names].has(name)));
  const resolvers: FlowValidationResolvers = {
    verbExists: (verbId) => comes("skills", verbId) || here.verbExists!(verbId),
    skillExists: (ref) =>
      comes("skills", ref.skillName) || here.skillExists!(ref),
    playbookExists: (ref) =>
      comes("playbooks", ref.playbookName) || here.playbookExists!(ref),
  };
  const flowError = flowValidationErrorMessage(input.flowDefinition, resolvers);
  if (flowError) {
    throw new TRPCError({ code: "BAD_REQUEST", message: flowError });
  }
  assertFilteredAiFanout(input.flowDefinition);
  await assertFindStepsReadable(input.flowDefinition, createdBy, {
    // A package not installed yet may bring the kind a step names.
    shapeOnly: !!toCome,
  });
  await assertSubAutomationsSameOwner(
    database,
    createdBy,
    input.flowDefinition
  );
  return { playbooksById };
}

/**
 * Why the create door would refuse this automation of a package, in its own
 * words, or null: asked before the package is installed.
 */
export async function automationRefusal(
  input: AutomationMaterializationInput,
  userId: string,
  toCome: ToCome
): Promise<string | null> {
  try {
    await checkAutomationDefinition(await getDb(), input, userId, toCome);
    return null;
  } catch (err) {
    // Anything else is a failed check, never a refusal.
    if (err instanceof TRPCError && err.code === "BAD_REQUEST")
      return err.message;
    throw err;
  }
}

async function prepareAutomationForMaterialization(
  database: AutomationDatabase,
  input: AutomationMaterializationInput,
  createdBy: string
): Promise<void> {
  const { playbooksById } = await checkAutomationDefinition(
    database,
    input,
    createdBy
  );
  // Filed where its playbooks run (6c15da33): BEFORE the gate, RBAC and the
  // insert read `input.workspaceId`, so all of them see the adopted space.
  const placed = await placeFlowByPlaybooks(
    database,
    playbooksById,
    input.workspaceId ?? null,
    {
      adopt: true,
    }
  );
  if (placed.adopted) {
    input.workspaceId = placed.workspaceId;
    // Now a space's automation: a save space no longer applies.
    await assertValidSaveSpace(
      database,
      input.triggerConfig,
      input.workspaceId,
      createdBy
    );
  }

  // Normalize template-friendly skill names before either proposal storage or
  // final materialization, so every persisted flow dispatches by stable id.
  await injectSkillIdsFromNames(
    database,
    input.flowDefinition,
    input.workspaceId,
    createdBy
  );
  await injectPlaybookIdsFromNames(
    input.flowDefinition,
    input.workspaceId,
    createdBy
  );
}

/**
 * D1 (S7, founder 2026-10-20): authoring, editing, arming or running a flow is
 * OWNER authority — the run executes as its author and carries no grant. A
 * PERSON's key may do it only with unbounded full access (`*`, no narrowing);
 * an agent key keeps its governed path (proposals, inert drafts). A signed-in
 * session (no grant) is unchanged.
 */
async function assertKeyMayActAsFlowOwner(ctx: {
  userId?: string | null;
  agentUserId?: string | null;
}): Promise<void> {
  const grant = getRequestGrant();
  if (!grant || isUnboundedFullAccess(grant)) return;
  if (await actingAgentUserId(ctx)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: GRANT_OWNER_WIDE_UNSUPPORTED,
  });
}

/** What an automation's runs act on: its definition and its owner's approval. */
type AutomationDefinitionRow = {
  id: string;
  workspaceId: string | null;
  createdBy: string;
  flowDefinition: unknown;
  triggerType: string;
  triggerConfig: unknown;
  approvedByUserId: string | null;
  approvedDefinitionHash: string | null;
};

/** Does this patch change what runs (flow or trigger)? */
function changesDefinition(update?: Record<string, unknown>): boolean {
  return (
    !!update &&
    (update.flowDefinition !== undefined ||
      update.triggerType !== undefined ||
      update.triggerConfig !== undefined)
  );
}

/**
 * The force an AGENT's switch-on or flow edit carries when the automation's
 * flow (as it will be) reaches outside the pod (`automationReachesOutside`,
 * finding a959d0a3): ONE proposal in every pod mode. A definition its owner
 * approved and the patch leaves untouched (`automationApprovalHolds`) asks nothing
 * more: its runs act on that approval.
 */
async function outwardAgentForce(
  row: AutomationDefinitionRow,
  update?: Record<string, unknown>
): Promise<{ forcePropose?: true; forcedForMemberReason?: string }> {
  if (!changesDefinition(update) && automationApprovalHolds(row)) return {};
  const flow =
    update?.flowDefinition !== undefined
      ? update.flowDefinition
      : row.flowDefinition;
  // Read in the lens of the person it runs for (its owner), in its space.
  const reach = await automationReachesOutside(flow, {
    userId: row.createdBy,
    workspaceId: row.workspaceId,
  });
  return reach.outward
    ? {
        forcePropose: true,
        forcedForMemberReason: outwardAutomationReason(reach),
      }
    : {};
}

/**
 * D2 (rung 2.09): an AGENT switching an automation on — `activate`, or `update`
 * to `active` — always proposes. The agent is read from the request's
 * acting-agent scope (entered at the key-auth doors), never from the input, so
 * no door can forget to pass it. `update` rides in the proposal so the
 * `automation/activate` executor applies exactly what was reviewed.
 * Returns the proposal response, or null when no agent is acting.
 */
async function proposeAgentActivation(
  userId: Parameters<typeof checkPermissionOrPropose>[0]["userId"],
  automation: AutomationDefinitionRow,
  update?: Record<string, unknown>,
  reasoning?: string,
  /** The agent the caller already resolved (create); else the request scope. */
  knownAgentUserId?: string | null
): Promise<{ status: "proposed"; proposalId: string; message: string } | null> {
  const agentUserId = knownAgentUserId ?? getActingAgentUserId();
  if (!agentUserId) return null;
  const perm = await checkPermissionOrPropose({
    userId,
    agentUserId,
    workspaceId: automation.workspaceId ?? null,
    subjectType: "automation",
    action: "activate",
    ...(reasoning ? { reasoning } : {}),
    ...(await outwardAgentForce(automation, update)),
    data: { automationId: automation.id, ...(update ? { update } : {}) },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if (
    "proposalId" in perm &&
    perm.proposalId &&
    !("granted" in perm && perm.granted)
  ) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      message: proposedMessageFor(
        perm.proposalType,
        "Automation activation proposed for review"
      ),
    };
  }
  return null;
}

/** Carried as the `cause` of the CONFLICT a stale `expectedVersion` raises. */
export class StaleAutomationVersionError extends Error {
  constructor(readonly currentVersion: number) {
    super(`stale automation version, current ${currentVersion}`);
  }
}

/**
 * W-B3 (supervision plan, founder Q-B1): an agent archives an automation on
 * its own, without a proposal, only when it is the agent's OWN work that NEVER
 * RAN — the agent authored it (its actor) and the `automation_runs` ledger
 * holds no row for it (`loadRunCounts`, the warden's "never fired" read).
 * Nothing it did can be lost, and the row stays (`archived` is a soft state).
 * Anything else — a person's automation, another agent's, or one that ever
 * ran — proposes.
 */
export function agentArchivesDirectly(input: {
  actorAgentUserId: string | null;
  agentUserId: string;
  runs: number;
}): boolean {
  return input.actorAgentUserId === input.agentUserId && input.runs === 0;
}

/**
 * An AGENT editing, pausing or deleting an automation goes through the gate
 * like create: its grant refuses, the structure floor (update) or the
 * destructive floor (delete) proposes, and the `automation/update` /
 * `automation/delete` executor replays the reviewed change. Returns the
 * proposal response, or null when no agent is acting or the gate granted.
 */
async function gateAgentAutomationChange(
  ctx: {
    userId: Parameters<typeof checkPermissionOrPropose>[0]["userId"];
    agentUserId?: string | null;
  },
  automation: {
    id: string;
    workspaceId: string | null;
  } & Partial<AutomationDefinitionRow>,
  action: "update" | "delete" | "archive",
  update?: Record<string, unknown>,
  /** WHY, in the agent's words: shown to the person reviewing the change. */
  reasoning?: string
): Promise<{ status: "proposed"; proposalId: string; message: string } | null> {
  const agentUserId = await actingAgentUserId(ctx);
  if (!agentUserId) return null;
  const perm = await checkPermissionOrPropose({
    userId: ctx.userId,
    agentUserId,
    workspaceId: automation.workspaceId ?? null,
    subjectType: "automation",
    action,
    ...(reasoning ? { reasoning } : {}),
    // An edit of what runs, on a flow that reaches outside: asks once.
    ...(action === "update" && changesDefinition(update)
      ? await outwardAgentForce(automation as AutomationDefinitionRow, update)
      : {}),
    data: { automationId: automation.id, ...(update ? { update } : {}) },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if (
    "proposalId" in perm &&
    perm.proposalId &&
    !("granted" in perm && perm.granted)
  ) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      message: proposedMessageFor(
        perm.proposalType,
        action === "delete"
          ? "Automation deletion proposed for review"
          : action === "archive"
            ? "Automation archive proposed for review"
            : "Automation change proposed for review"
      ),
    };
  }
  return null;
}

/**
 * The person writing an automation's definition themselves, or null when an
 * agent acts (0466: only a person's own write, or a person's approval, may
 * stamp `approved_by_user_id`). `personIsApproving` reads both the request's
 * acting agent and whether the caller is an agent principal.
 */
async function personWritingId(
  ctx: { userId?: string | null; agentUserId?: string | null },
  actingAgent?: string | null
): Promise<string | null> {
  // An automation run's own step (a builtin `automation.update` reaching
  // this door as the owner) is no person (security review A).
  // Nor is the replay of an activation card, which approves a switch, not a
  // flow (`runApprovingNoDefinition`, security re-review 2b).
  if (actingAgent || !ctx.userId || approvesNoDefinition()) return null;
  return (await personIsApproving(ctx, ctx.userId)) ? ctx.userId : null;
}

/** Why a status move wrote nothing: the row moved meanwhile, or it is archived. */
function automationStatusConflict(read: string): string {
  return read === "archived"
    ? "This automation is archived: switch it on again (activate) first. Nothing was changed."
    : `This automation is no longer ${read}; read it again. Nothing was changed.`;
}

async function insertAutomationAfterGovernance(
  database: AutomationDatabase,
  input: AutomationMaterializationInput,
  /** From `ownerAndActor`: never an agent as the owner. */
  owner: OwnerAndActor,
  stableId?: string,
  /** A person approved this exact definition (a proposal's review). */
  personApproved = false,
  /** That person, or the person writing it themselves (0466). */
  approvedBy?: string | null
): Promise<InsertedAutomation | null> {
  // After governance (every caller of this door has passed it): a declared
  // inbound webhook source binds here — `webhookSource.name` → this space's
  // source of that name, when it exists (services/webhooks/inbound-source.ts;
  // a person creating it later binds this row). An approved agent proposal
  // binds at approval.
  const { triggerConfig } = await bindDeclaredWebhookSource({
    workspaceId: input.workspaceId,
    triggerType: input.triggerType,
    triggerConfig: input.triggerConfig,
  });
  const inserted = await insertAutomation(database, {
    values: {
      workspaceId: input.workspaceId ?? null,
      name: input.name,
      description: input.description,
      triggerType: input.triggerType,
      triggerConfig,
      flowDefinition: input.flowDefinition as unknown as FlowDefinition,
      state: input.state ?? {},
      metadata: {
        ...(withoutServerOwnedAutomationMetadata(input.metadata) ?? {}),
        createdVia:
          input.source === "agent" || input.source === "ai"
            ? ("ai" as const)
            : input.source === "system"
              ? ("template" as const)
              : ("manual" as const),
      },
    },
    requested: input.status,
    personApproved,
    approvedBy: approvedBy ?? null,
    owner,
    stableId,
  });
  // The playbooks its flow starts, as `starter` join rows (the Process read's
  // one link). Only for the row written with THIS flow: this insert's, or
  // the caller's own row on a retry of its stable id. A same-name survivor
  // (another automation, returned when the name is taken, with or without a
  // stable id) keeps its own flow and rows.
  if (inserted && (inserted.created || inserted.id === stableId)) {
    await syncPlaybookRunStarters(
      database,
      inserted.id,
      input.flowDefinition,
      "new"
    );
  }
  return inserted;
}

/**
 * THE materialization door for a caller outside this router — validate, then
 * insert with the status `automationStatusAtCreate` decides from who wrote it
 * and whether a person approved it. Every non-router caller (rule compilation,
 * proposal approval, a capture plan, a playbook schedule) goes through this
 * one function. Do NOT add a second `db.insert(automations)`.
 */
export async function materializeAutomationForPrincipal(input: {
  database: AutomationDatabase;
  definition: AutomationMaterializationInput;
  /** Who it is for; an agent id is stored as its person (`ownerAndActor`). */
  createdBy: string;
  /** The authoring agent (the actor). */
  agentUserId?: string | null | undefined;
  /** A person approved this exact definition (`personIsApproving`). */
  personApproved?: boolean | undefined;
  /**
   * The person who approved it, when `personApproved` (0466): a run of
   * exactly this definition is then judged on the owner's rights
   * (`resolveAutomationPrincipal`). Only an approval executor passes it.
   */
  approvedBy?: string | null | undefined;
  /** Converge retries on a caller-owned id (proposal target, rule id). */
  stableId?: string | undefined;
  /** Asked with the space it lands in, a playbook's home included, before the insert. */
  assertSpace?: (workspaceId: string | null) => Promise<void>;
}): Promise<string | null> {
  const owner = await ownerAndActor(
    input.database,
    input.createdBy,
    input.agentUserId ?? undefined
  );
  await prepareAutomationForMaterialization(
    input.database,
    input.definition,
    owner.ownerId
  );
  await input.assertSpace?.(input.definition.workspaceId ?? null);
  const inserted = await insertAutomationAfterGovernance(
    input.database,
    input.definition,
    owner,
    input.stableId,
    input.personApproved === true,
    input.personApproved === true ? (input.approvedBy ?? null) : null
  );
  return inserted?.id ?? null;
}

// ============================================================================
// Rules ecosystem — honest WHEN / THEN menus (SLICE 1)
//
// A "rule" reads "WHEN <event> (WHERE <filter>) → THEN <action>". These two
// read-only queries feed the authoring menus. The founder's hard requirement is
// that the WHEN menu shows ONLY genuinely-real events: the union of an
// authoritative catalog, what a source has ACTUALLY emitted (with counts), and
// what a capability DECLARES it produces.
// ============================================================================

/**
 * RuleScope — the lens a rule is authored under. Every field optional: a rule
 * can be pod-wide or narrowed by any combination.
 */
const ruleScopeSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  capabilityId: z.string().uuid().optional(),
  channelId: z.string().uuid().optional(),
  entityId: z.string().uuid().optional(),
});
export type RuleScope = z.infer<typeof ruleScopeSchema>;

/** PINNED CONTRACT — do NOT rename/reshape (seam-fork has bitten this 4×). */
const eventOptionSchema = z.object({
  pattern: z.string(),
  label: z.string(),
  profileSlug: z.string().optional(),
  source: z.enum(["observed", "declared", "catalog"]),
  observedCount: z.number().int().nonnegative().optional(),
  /**
   * The `data` keys a WHERE row may narrow this event on — ADDITIVE to the
   * pinned contract above (adding an optional field cannot break a reader).
   *
   * 🔴 Why the client needs it: relay builds its WHERE property list from the
   * trigger's ENTITY PROFILE. A non-entity trigger has no profile, so the list
   * came back empty and every one of the widened subjects was authorable with
   * no way to narrow it. The keys already existed and were already evaluated —
   * `EventDefinition.filterKeys` (`@synap/events`), read at runtime by
   * `matchFilters` generically and by `matchTriggerSpecificFilters:468-540` for
   * the hardcoded branches — they simply never reached a picker.
   *
   * Sourced by EXACT pattern match against `getEventCatalog()`. Absent when the
   * catalog does not carry that pattern (a wildcard, an observed-only type, a
   * capability's declared emit): absent is the honest answer, and a client that
   * renders nothing for it is correct. Nothing here may INVENT a key — a guessed
   * filter key compiles into a filter the matcher evaluates against a `data`
   * field that does not exist, which silently narrows the rule to never.
   */
  filterKeys: z.array(z.string()).optional(),
});
export type EventOption = z.infer<typeof eventOptionSchema>;

/**
 * The param value types the wire can carry — the ONE list.
 *
 * Extracted from the inline `z.enum([...])` it used to be so that it has a
 * single declaration site: `paramsFromVerbSchema` below carried a HAND-COPIED
 * `["string","number",...]` array to validate the deriver's tag, which was a
 * third copy of the same vocabulary living two hundred lines from the first.
 * Both now read this schema.
 *
 * The pinned client mirror is `PARAM_VALUE_TYPES` in
 * `synap-app/packages/headless/src/automation-intent/rule-vocabulary.ts`, kept in
 * lockstep by `action-option-parity.test.ts` (a cross-repo source scan).
 */
const paramValueTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "date",
  "enum",
  "reference",
]);
export type ParamValueType = z.infer<typeof paramValueTypeSchema>;

/**
 * Which OBJECT a `reference` param points at.
 *
 * Sourced from the vocabulary SSOT (`OBJECT_KINDS`, 37 kinds) rather than a
 * bespoke enum ON PURPOSE: `(kind, id)` is already `objectNavTarget`'s
 * signature, so a reference authored into a rule is deep-linkable, labelable
 * and icon-able by every surface for free. A second kind vocabulary here would
 * be a fork of the registry the moment a kind is added.
 *
 * The tag is AUTHORED, never INFERRED. Nothing in this file may pattern-match
 * `*Id` / `*Slug` on the wire to guess it — that is how a `budget` number once
 * got typed as text.
 */
const REF_KIND_TOKENS = Object.keys(OBJECT_KINDS) as [string, ...string[]];
const refKindSchema = z.enum(REF_KIND_TOKENS);

/**
 * How many objects a `reference` param admits.
 *
 * Part of the type FROM DAY ONE, and the stored value is ALWAYS an array (see
 * `referenceValueSchema`), so widening a param from single to multiple later is
 * a declaration change and not a data migration. Home Assistant retrofitted
 * cardinality onto an already-shipped single-value shape and broke its editor;
 * this is the cheap way not to repeat that.
 */
export const REFERENCE_CARDINALITIES = ["single", "multiple"] as const;
const referenceCardinalitySchema = z.enum(REFERENCE_CARDINALITIES);

/**
 * How a `reference` param's value is SUPPLIED.
 *
 * - `bound` — the author picked the object(s) now; `value` holds them.
 * - `ask`   — DELIBERATELY UNBOUND: "ask me when it runs". The rule stores the
 *             question, not an answer, and the runtime disambiguates with the
 *             human at execution time. This is Apple App Intents'
 *             `requestDisambiguation`, and it is the mobile unlock — no web
 *             rule builder offers it, because a web builder assumes the author
 *             is present at authoring time and absent at run time.
 */
export const REFERENCE_MODES = ["bound", "ask"] as const;

/** One picked object: the id plus the label it was picked BY (display only). */
const referenceTargetSchema = z.object({
  id: z.string(),
  /** What the picker showed. Cached for display; never the identity. */
  label: z.string().optional(),
});

/**
 * The STORED VALUE of a `reference` param — a tagged union on `mode`, never a
 * bare id string.
 *
 * A bare id cannot express "ask me when it runs", cannot carry the kind it
 * belongs to (so no surface can label or link it), and cannot grow a second
 * mode without every reader having to sniff the shape. n8n's `resourceLocator`
 * learned this the same way; the tag is the whole point.
 *
 * `value` is ALWAYS an array, for both cardinalities — see
 * `REFERENCE_CARDINALITIES`. A `single` param admits exactly one element; the
 * cardinality lives on the DECLARATION, so the value shape never changes.
 *
 * ⚠️ NOT YET WIRED TO AN EXECUTOR. This wave declares the contract; no producer
 * emits `type: "reference"` yet, and `packages/jobs/.../steps/output.ts` still
 * reads `config.entityId` / `config.channelId` as bare strings. Tagging those
 * params before the executor can read a `{mode,value}` would store values
 * nothing can execute — see the note on `SENTENCE_ACTION_PARAMS`.
 */
export const referenceValueSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("bound"),
    refKind: refKindSchema,
    value: z.array(referenceTargetSchema).min(1),
  }),
  z.object({
    mode: z.literal("ask"),
    refKind: refKindSchema,
    /** The question to put to the human at run time. Absent → the param label. */
    prompt: z.string().optional(),
  }),
]);
export type ReferenceValue = z.infer<typeof referenceValueSchema>;

export const actionOptionSchema = z.object({
  key: z.string(),
  label: z.string(),
  // Which flow node this action compiles to. "output" (default) → an `output`
  // node keyed on `outputType`; "capability" → a `type:"capability"` node calling
  // `verbId` on `capabilityId`, governed by the shared capability gate;
  // "playbook_run" → a `type:"playbook_run"` node spawning a session that runs
  // `playbookId` (optionally as `agentType`), executed by `executePlaybookRun`.
  nodeType: z.enum(["output", "capability", "playbook_run"]).default("output"),
  // Set for OUTPUT actions (the executor `outputType`); absent for capability.
  outputType: z.string().optional(),
  // Set for CAPABILITY actions: the verb id (`<subject>.<action>` — the exact id
  // `executeCapability` dispatches) + its owning capability (flow-node provenance).
  // Absent for output actions.
  capabilityId: z.string().uuid().optional(),
  verbId: z.string().optional(),
  // Set for PLAYBOOK_RUN actions: the playbook this THEN spawns a session for.
  // The node accepts `playbookId` OR `playbookName`; the door always offers the
  // id, which is the unambiguous reference.
  playbookId: z.string().uuid().optional(),
  params: z
    .array(
      z
        .object({
          key: z.string(),
          label: z.string(),
          required: z.boolean(),
          /**
           * What KIND of value this param takes — the field that decides which
           * control a client renders.
           *
           * ⚠️ This contract carried only `{key,label,required}`, so every param
           * reached every client as a bare text box.
           *
           * ⚠️ Measured: 100 top-level params across 30 builtin schemas — 80
           * string, 4 enum, 3 number, ZERO boolean, ZERO date. An earlier
           * version of this comment named `profileSlug` as an enum and cited
           * booleans; neither is true of this corpus. The type was present in the execution-time
           * Zod schema the whole time and was dropped one hop before the wire
           * (`paramsFromVerbSchema`). Relay's composer being "a wall of text
           * boxes" was this field's absence, not a rendering choice.
           *
           * OPTIONAL on purpose. Provider verbs have no type to give — their
           * params are found by regex-scanning `{{token}}` and `paramMapping`
           * declares no type — so absent means "we could not tell", and a client
           * must degrade to an untyped input rather than guess. Inferring a type
           * from adjacent hints would type a couple of params and MISTYPE the
           * rest, which is worse than the honest text box.
           */
          type: paramValueTypeSchema.optional(),
          /** The admissible values, when `type` is `enum`. Renders a picker. */
          options: z.array(z.string()).optional(),
          /**
           * WHICH object kind this param points at — required when (and only
           * when) `type` is `"reference"`. An `OBJECT_KINDS` token, so
           * `(refKind, id)` is directly `objectNavTarget`'s signature.
           */
          refKind: refKindSchema.optional(),
          /**
           * How many of them — required alongside `refKind`. Absent-with-a-
           * refKind is rejected below rather than defaulted, so a half-declared
           * reference fails at this door instead of rendering as a lone picker
           * that silently truncates a multi-select.
           */
          refCardinality: referenceCardinalitySchema.optional(),
          /** The schema's own one-liner — help text, already authored. */
          description: z.string().optional(),
        })
        .superRefine((param, ctx) => {
          // A reference param that does not say WHICH kind is unrenderable: the
          // picker has nothing to list. And `refKind` on a non-reference param
          // is a producer that half-migrated. Both are producer bugs, and this
          // door parses its own output (see `.parse(actions)` below), so they
          // fail loudly here rather than reaching a client that must guess.
          const isReference = param.type === "reference";
          if (isReference && (!param.refKind || !param.refCardinality)) {
            ctx.addIssue({
              code: "custom",
              message: `param "${param.key}" is type "reference" but does not declare both refKind and refCardinality`,
            });
          }
          if (!isReference && (param.refKind || param.refCardinality)) {
            ctx.addIssue({
              code: "custom",
              message: `param "${param.key}" declares refKind/refCardinality but its type is not "reference"`,
            });
          }
        })
    )
    .optional(),
});
export type ActionOption = z.infer<typeof actionOptionSchema>;

/**
 * Project a verb's `paramsSchema` (`{ [name]: { required, description? } }`, off
 * the real execute-time contract via `projectRunnableActions`) into the SAME
 * `{ key, label, required }` shape the 5 output actions use — so the rule editor's
 * generic param renderer AND the required-config activate gate work for capability
 * THEN with zero new UI. Labels go through the ONE humanization door.
 */
export function paramsFromVerbSchema(
  schema: Record<string, unknown>
): NonNullable<ActionOption["params"]> {
  const out: NonNullable<ActionOption["params"]> = [];
  for (const [key, spec] of Object.entries(schema)) {
    const rec =
      typeof spec === "object" && spec !== null
        ? (spec as {
            required?: unknown;
            description?: unknown;
            type?: unknown;
            options?: unknown;
            refKind?: unknown;
            refCardinality?: unknown;
          })
        : {};
    // Forward everything the deriver produced. This used to build
    // `{key,label,required}` and silently drop `description` (which
    // `deriveBuiltinVerbParamsSchema` had already captured) — and there was no
    // type to drop because nobody read it. A projection narrower than its
    // producer is this codebase's most repeated defect; the parity test beside
    // this function now pins the two together.
    // Validated against the ONE list (`paramValueTypeSchema`), not a copy of
    // it: this used to hand-repeat the members, which is a vocabulary fork
    // waiting for the sixth member — and `"reference"` was the sixth member.
    const parsedType = paramValueTypeSchema.safeParse(rec.type);
    const type = parsedType.success ? parsedType.data : undefined;
    const options = Array.isArray(rec.options)
      ? rec.options.filter((o): o is string => typeof o === "string")
      : undefined;
    // A reference declaration is THREE fields, and forwarding only the tag is
    // worse than forwarding none of it: `actionOptionSchema` refuses a
    // half-declared reference, so a deriver that emitted `type:"reference"`
    // whose kind was dropped here would make the WHOLE action list fail to
    // parse at the door — the composer would show no actions at all, for a
    // field this function merely forgot to copy. Validated against the same
    // schemas the wire declares, never a re-listing of their members.
    const parsedKind = refKindSchema.safeParse(rec.refKind);
    const refKind = parsedKind.success ? parsedKind.data : undefined;
    const parsedCardinality = referenceCardinalitySchema.safeParse(
      rec.refCardinality
    );
    const refCardinality = parsedCardinality.success
      ? parsedCardinality.data
      : undefined;
    out.push({
      key,
      label: humanizeToken(key),
      required: rec.required === true,
      ...(type ? { type } : {}),
      ...(refKind ? { refKind } : {}),
      ...(refCardinality ? { refCardinality } : {}),
      ...(options && options.length > 0 ? { options } : {}),
      ...(typeof rec.description === "string" && rec.description
        ? { description: rec.description }
        : {}),
    });
  }
  return out;
}

/**
 * Map a capability's RUNNABLE verbs into capability-THEN `ActionOption`s. Runnable
 * = `projectRunnableActions`' floor (governance:auto + connected + backing-skill
 * executable) — so a verb that would fail closed unattended inside a flow
 * (unapproved → suppressProposal → deny) is never offered. Skill-only actions
 * (no `verbId`) are skipped: the sentence path emits a `type:"capability"` node
 * keyed on `verbId`, which they lack.
 */
export function capabilityActionOptions(
  runnable: RunnableCapabilityAction[],
  capabilityId: string
): ActionOption[] {
  const out: ActionOption[] = [];
  for (const action of runnable) {
    if (!action.verbId) continue;
    out.push({
      key: `verb:${action.verbId}`,
      label: action.label,
      nodeType: "capability",
      capabilityId,
      verbId: action.verbId,
      params: paramsFromVerbSchema(action.parameters),
    });
  }
  return out;
}

/**
 * Map a workspace's PLAYBOOKS into playbook-run `ActionOption`s — the THEN that
 * spawns a session running a playbook.
 *
 * PURE (rows in, options out) so it is unit-testable without a DB, the same
 * shape as `capabilityActionOptions`. The `key` is `playbook:<id>`, mirroring
 * the `verb:<verbId>` convention so the selected-option highlight and the
 * `paramsOf`/required-config gate work with zero new UI. Params come from the
 * playbook's OWN declared `params` (`PlaybookParam[]`), projected into the same
 * `{ key, label, required }` shape the five output actions use — labels through
 * the ONE humanization door, never a hand-written map.
 */
export function playbookActionOptions(
  rows: readonly {
    id: string;
    name: string;
    params?: unknown;
  }[]
): ActionOption[] {
  // Dedupe by ID ONLY, and deliberately so. Two rows with the same id are the
  // same playbook reaching this projection twice (a widened read, a union) and
  // would render as two identical rows keyed `playbook:<id>` — a menu where the
  // author cannot tell the two apart AND cannot tell them apart afterwards
  // either, since the key is what round-trips. Two DIFFERENT ids sharing a name
  // are two different playbooks (a pod-wide one and a workspace one may
  // legitimately both be called "Client Onboarding"); collapsing those would
  // silently drop a playbook the author can see and might mean. They stay.
  const seen = new Set<string>();
  const unique = rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  return unique.map((row) => ({
    key: `playbook:${row.id}`,
    label: row.name,
    nodeType: "playbook_run" as const,
    playbookId: row.id,
    params: Array.isArray(row.params)
      ? row.params.flatMap((raw) => {
          if (typeof raw !== "object" || raw === null) return [];
          const spec = raw as {
            name?: unknown;
            label?: unknown;
            required?: unknown;
            type?: unknown;
            options?: unknown;
          };
          if (typeof spec.name !== "string" || spec.name.length === 0)
            return [];
          // ⚠️ The THIRD door with the same defect, and the one that matters
          // most. `PlaybookParam.type` is REQUIRED in the authoring contract
          // (`packages/playbooks/src/index.ts:142-149`) and this projection
          // dropped it — while playbook params are the only ones that actually
          // carry `boolean` and `choice`. The builtin corpus has zero booleans,
          // so a client that only ever saw builtin params could look correct
          // and still render every playbook toggle as a text box.
          //
          // An explicit map, not a passthrough: the two vocabularies are not
          // the same word list. `entity` has NO control (there is no entity
          // picker in the param renderer) so it is deliberately omitted — a
          // type with no control is worse than an honest text box.
          const playbookType =
            spec.type === "text"
              ? ("string" as const)
              : spec.type === "number"
                ? ("number" as const)
                : spec.type === "boolean"
                  ? ("boolean" as const)
                  : spec.type === "choice"
                    ? ("enum" as const)
                    : undefined;
          const playbookOptions = Array.isArray(spec.options)
            ? spec.options.filter((o): o is string => typeof o === "string")
            : undefined;
          return [
            {
              key: spec.name,
              label:
                typeof spec.label === "string" && spec.label.length > 0
                  ? spec.label
                  : humanizeToken(spec.name),
              required: spec.required === true,
              ...(playbookType ? { type: playbookType } : {}),
              ...(playbookType === "enum" &&
              playbookOptions &&
              playbookOptions.length > 0
                ? { options: playbookOptions }
                : {}),
            },
          ];
        })
      : [],
  }));
}

/**
 * The automation OUTPUT-node vocabulary — the THEN half of a rule.
 * SSOT: the `OutputNodeDef['data']['outputType']` union in
 * packages/database/src/schema/automations.ts (lines 239-250). That union is a
 * TYPE (erased at runtime), so this array mirrors it; the `satisfies` (array ⊆
 * union) plus the coverage assertion below (union ⊆ array) make tsc FAIL if the
 * two ever drift — it can never silently fall out of sync with the executor
 * switch in packages/jobs/src/workers/steps/output.ts.
 */
const OUTPUT_NODE_TYPES = [
  "notification",
  "record_observation",
  "entity_create",
  "entity_update",
  "facet_attach",
  "facet_update",
  "facet_detach",
  "relation_create",
  "webhook",
  "channel_message",
  "session_update",
  "complete_outcome",
  "post_evidence",
  "reevaluate_criterion",
  "move_named",
  "set_state",
] as const satisfies readonly OutputNodeDef["data"]["outputType"][];

// Coverage guard: fails to compile if a new outputType is added to the schema
// union but not mirrored above (Record<never, true> === {} is legal; any missing
// member becomes a required key with no value).
const _assertOutputCoverage: Record<
  Exclude<
    OutputNodeDef["data"]["outputType"],
    (typeof OUTPUT_NODE_TYPES)[number]
  >,
  true
> = {};
void _assertOutputCoverage;

/**
 * Structural decomposition of each output type into (verb, objectKind) TOKENS —
 * NOT an English label map. Every English word still comes exclusively from the
 * vocabulary door; this only records which verb/noun token each output node is
 * built from, which is the router's own structural knowledge of its output
 * types. A new output type is caught by the coverage assertion above.
 */
const OUTPUT_ACTION_SHAPES: Record<
  (typeof OUTPUT_NODE_TYPES)[number],
  { verb: string; objectKind: string }
> = {
  entity_create: { verb: "create", objectKind: "entity" },
  entity_update: { verb: "update", objectKind: "entity" },
  facet_attach: { verb: "attach", objectKind: "entity_facet" },
  facet_update: { verb: "update", objectKind: "entity_facet" },
  facet_detach: { verb: "detach", objectKind: "entity_facet" },
  relation_create: { verb: "create", objectKind: "relation" },
  channel_message: { verb: "send", objectKind: "message" },
  notification: { verb: "send", objectKind: "notification" },
  record_observation: { verb: "record", objectKind: "observation" },
  webhook: { verb: "send", objectKind: "webhook" },
  session_update: { verb: "update", objectKind: "focus_session" },
  complete_outcome: { verb: "complete", objectKind: "outcome" },
  post_evidence: { verb: "post", objectKind: "evaluation" },
  reevaluate_criterion: { verb: "check", objectKind: "criterion" },
  move_named: { verb: "move", objectKind: "entity" },
  set_state: { verb: "set", objectKind: "state" },
};

/** IMPERATIVE-mood label for a THEN action, via the vocabulary door. */
function actionLabelFor(
  outputType: (typeof OUTPUT_NODE_TYPES)[number]
): string {
  // The ONE THEN phrasing (@synap-core/types/automations) — the Rules page
  // reads a stored action back through the same function.
  const shape = OUTPUT_ACTION_SHAPES[outputType];
  return actionPhrase(shape.verb, shape.objectKind);
}

/**
 * SENTENCE-CONFIGURABLE output actions — the subset of OUTPUT_NODE_TYPES that the
 * rule-SENTENCE create modal can actually configure, because OutputSettings
 * (synap-app packages/web/src/workflows/flow/node-settings/OutputSettings.tsx)
 * renders a config branch for exactly these five. The advanced graph-only output
 * types (facet_attach/facet_update/facet_detach/relation_create/session_update/
 * set_state) have NO sentence config UI, so offering them in the sentence menu
 * yields a rule the sentence path can't fill (and whose required config the
 * "activate" gate can't check) — they stay available on the node/canvas flow
 * editor, which is out of scope here.
 *
 * Each entry's `params` are the REQUIRED (+ key optional) config fields. They are
 * read from the EXECUTOR ground truth (packages/jobs/src/workers/steps/output.ts —
 * the fields it reads / THROWS on) and aligned to the exact key OutputSettings
 * WRITES, so for every field: param.key === OutputSettings write key === executor
 * read key. A mismatch on any of the three reintroduces the seam-fork this repo
 * has been bitten by, which is why every key below is cross-checked against all
 * three sources (cited per field).
 *
 * ⚠️ `entity_update.entityId` and `channel_message.channelId` are the obvious
 * candidates for `type: "reference"` (refKind `entity` / `channel`) and are
 * DELIBERATELY still untyped. The executor reads `config.entityId` as a BARE
 * STRING (output.ts:414) and `config.channelId` likewise; tagging them here
 * would make clients write a `{mode,value}` object into a field nothing can
 * read — a rule that saves green and dies at run time, i.e. exactly the class
 * this file's parity guards exist to prevent. Tag them in the same wave that
 * teaches the executor to resolve a `referenceValueSchema`.
 */
const SENTENCE_ACTION_PARAMS: Record<
  string,
  NonNullable<ActionOption["params"]>
> = {
  // title: executor reads config.title (output.ts:145); profileSlug defaults to
  // "note" (output.ts:144) and the branch does NOT throw — but activating with no
  // title spawns blank entities, a real honesty problem, so title is REQUIRED here.
  // OutputSettings writes config.title (OutputSettings.tsx:109) and config.profileSlug (:98).
  entity_create: [
    { key: "title", label: "Title", required: true },
    { key: "profileSlug", label: "Profile type", required: false },
  ],
  // entityId: executor reads config.entityId (output.ts:414) and THROWS if absent
  // (output.ts:432-433). OutputSettings writes config.entityId (OutputSettings.tsx:126).
  entity_update: [{ key: "entityId", label: "Entity ID", required: true }],
  // url: executor reads config.url (output.ts:543) and THROWS if absent
  // (output.ts:547). OutputSettings writes config.url (OutputSettings.tsx:155).
  webhook: [{ key: "url", label: "URL", required: true }],
  // content: executor reads config.content (output.ts:678) and THROWS if absent
  // (output.ts:681); the destination is optional. OutputSettings writes
  // config.content (OutputSettings.tsx:182) and config.channelId (:170).
  channel_message: [
    { key: "content", label: "Message", required: true },
    { key: "channelId", label: "Channel", required: false },
  ],
  // message: executor reads config.body ?? config.message (output.ts:596) and
  // SKIPS if both absent (output.ts:607-613). OutputSettings writes config.message
  // (OutputSettings.tsx:82) — so `message` is the key aligned across all three
  // (the sentence UI never writes `body`).
  notification: [{ key: "message", label: "Message", required: true }],
};

// The sentence menu is exactly the OUTPUT_NODE_TYPES that have a config branch
// above — derived (not a second literal list) so it can never drift from the
// params map, and typed as the OUTPUT_NODE_TYPES member so actionLabelFor accepts it.
const SENTENCE_OUTPUT_TYPES = OUTPUT_NODE_TYPES.filter(
  (t): t is (typeof OUTPUT_NODE_TYPES)[number] => t in SENTENCE_ACTION_PARAMS
);

/**
 * PAST-mood label for a WHEN trigger event pattern — the ONE WHEN phrasing
 * (`eventPatternWhenText`, @synap-core/types/automations), the same function
 * the Rules page reads a stored trigger back through.
 */
function eventLabelFor(pattern: string, subject: string): string {
  return eventPatternWhenText(pattern, [subject]);
}

/** The `profileSlug` an event option carries — the object kind it concerns. */
/**
 * Pattern → the `data` keys the runtime can filter that event on.
 *
 * ONE lookup, built once from `getEventCatalog()`. EXACT pattern match only:
 * `filterKeys` are declared per event TYPE, and a subject-level wildcard
 * (`notification.*`) covers several types whose keys differ, so there is no
 * honest union to hand a client. Absent → the picker shows no suggestions,
 * which is correct; a guessed key would compile into a filter evaluated against
 * a `data` field nothing writes.
 */
const CATALOG_FILTER_KEYS: ReadonlyMap<string, readonly string[]> = new Map(
  getEventCatalog()
    .filter((d) => Array.isArray(d.filterKeys) && d.filterKeys.length > 0)
    .map((d) => [d.type, d.filterKeys as string[]] as const)
);

function filterKeysForPattern(pattern: string): string[] | undefined {
  const keys = CATALOG_FILTER_KEYS.get(pattern);
  return keys ? [...keys] : undefined;
}

function profileSlugForSubject(subject: string): string | undefined {
  // The generic `entity` base kind's concrete profile is unknown at this layer
  // (the WHERE step binds it); every other subject IS its own object kind.
  return subject === "entity" ? undefined : subject;
}

/**
 * Can a rule on this observed pattern EVER fire?
 *
 * 🔴 The observed tier reads `events.type` — the AUDIT SPINE — and offered every
 * row in it as a pickable trigger. That is a category error, and it is not
 * merely noisy: for a first-party subject a non-`.completed` pattern can never
 * be matched at all.
 *
 * There are exactly two producers of the `automation-trigger-match` queue:
 *
 *   • `packages/events/src/automation-trigger-match-reactor.ts` — the reactor, for every
 *     first-party emit. It sends
 *     `` `${payload.subjectType}.${payload.action}.completed` `` — the phase is
 *     HARDCODED. A rule stored on `entity.update.requested` is therefore never
 *     handed to the matcher; `matchPattern` is not even reached. The rule
 *     reports itself live and silently never runs.
 *   • `packages/api/src/routers/hub-protocol/observations.ts:395` — sends
 *     `obs.type` RAW, whatever its shape, for any type in an
 *     `OBSERVATION_NAMESPACES` namespace.
 *
 * So the rule is asymmetric on purpose: a first-party pattern must end
 * `.completed` because that is the only phase its producer can send; an
 * observation type is offered as-is because its producer forwards it verbatim.
 *
 * ⚠️ An earlier version of this comment said observations were "gated TO
 * `RESERVED_PHASES`" and that those phases "DO fire". That is BACKWARDS.
 * `RESERVED_PHASES` is a REFUSAL list: `observations.ts:169` refines with
 * `!RESERVED_PHASES.some((p) => t.endsWith(p))`, so `dev.build.validated` can
 * never be recorded at all — "an observation reports a fact, it never asserts
 * an outcome". Observation types are therefore PHASE-LESS (`dev.commit`), which
 * is exactly why a `.completed` suffix check is the wrong test for them and the
 * namespace allowlist is the right one. Same behaviour, true reason.
 *
 * This also removes the duplicate rows the founder reported: `entity.update` was
 * offered four times (`requested|validated|completed|denied`), all four rendering
 * the identical label "An entity was updated" — because `eventLabelFor` reads
 * only the subject and the action, never the phase — and all four saving to the
 * same one pattern the writer can address. Twelve entity rows became three.
 */
export function isFireableTriggerPattern(type: string): boolean {
  const namespace = type.split(".")[0];
  if (
    namespace &&
    (OBSERVATION_NAMESPACES as readonly string[]).includes(namespace)
  ) {
    return true;
  }
  return type.endsWith(".completed");
}

/**
 * Fold one capability's declared `metadata.emits` patterns into the by-pattern
 * merge map as `source:"declared"`. PURE (no DB) — shared by
 * `availableTriggerEvents` and unit-tested. Each entry is re-validated with
 * `validateEventPattern` (defence in depth against a hand-edited jsonb); a
 * non-string or validator-illegal entry is dropped, never surfaced as a phantom
 * option. `declared` OUTRANKS `observed`/`catalog` but PRESERVES any
 * `observedCount` already discovered on the same pattern.
 */
export function foldDeclaredEmits(
  byPattern: Map<string, EventOption>,
  emits: readonly unknown[]
): void {
  for (const raw of emits) {
    if (typeof raw !== "string") continue;
    let pattern: string;
    try {
      pattern = validateEventPattern(raw);
    } catch {
      continue;
    }
    // A DECLARATION is a producer's own claim, but it is still subject to what
    // the runtime can actually match: a capability declaring
    // `entity.update.requested` in `metadata.emits` would surface an option
    // that can never fire, because the reactor hardcodes `.completed`. The
    // observed tier was filtered and this one was not — an asymmetry with no
    // justification, and the same unfireable row by a different route.
    if (!isFireableTriggerPattern(pattern)) continue;
    const subject = pattern.split(".")[0]!;
    const existing = byPattern.get(pattern);
    byPattern.set(pattern, {
      pattern,
      label: existing?.label ?? eventLabelFor(pattern, subject),
      profileSlug: existing?.profileSlug ?? profileSlugForSubject(subject),
      source: "declared",
      observedCount: existing?.observedCount,
      filterKeys: existing?.filterKeys ?? filterKeysForPattern(pattern),
    });
  }
}

/**
 * The authoritative "catalog" tier — the emittable-event universe DERIVED from
 * the grammar SSOT (SUBJECT_TYPES × EVENT_ACTIONS) at the `.completed` phase
 * (the phase automations match — capture emits `entity.create.completed`;
 * unified.ts notes "Most automations should use completed"), plus the connector / message-alias / observation families the
 * matcher accepts. Everything here is a pattern `validateEventPattern` accepts.
 */
function buildEventCatalog(): EventOption[] {
  const out: EventOption[] = [];
  const seen = new Set<string>();
  const push = (pattern: string, subject: string) => {
    if (seen.has(pattern)) return;
    seen.add(pattern);
    out.push({
      pattern,
      label: eventLabelFor(pattern, subject),
      profileSlug: profileSlugForSubject(subject),
      source: "catalog",
      filterKeys: filterKeysForPattern(pattern),
    });
  };
  for (const subject of SUBJECT_TYPES) {
    for (const action of EVENT_ACTIONS) {
      push(`${subject}.${action}.completed`, subject);
    }
  }
  for (const subject of CONNECTOR_SUBJECT_TYPES) {
    push(`${subject}.*`, subject);
  }
  for (const pattern of MESSAGE_ALIAS_PATTERNS) {
    push(pattern, pattern.split(".")[0]!);
  }
  for (const ns of OBSERVATION_NAMESPACES) {
    push(`${ns}.*`, ns);
  }
  // Domain lifecycle subjects (focus_session, notification, tool…). Their
  // actions are not the CRUD set, so they are offered as a subject-level
  // wildcard. Without this loop `focus_session.closed` was authorable but
  // INVISIBLE in the picker until it had fired once — the cold-start
  // severance class (a rule nobody can write against an event nobody has seen).
  for (const subject of DOMAIN_SUBJECT_TYPES) {
    push(`${subject}.*`, subject);
  }
  return out;
}

/**
 * The WHEN menu — every event pattern this caller can build a trigger on.
 *
 * Extracted from the `availableTriggerEvents` procedure so `generateFlow` can
 * consume the SAME catalog, with the same scoping and the same floors, instead
 * of the IS prompting a model from a frozen list baked into its own source.
 * One catalog, one set of floors, for the human picker and the AI door alike.
 */
export async function resolveAvailableTriggerEvents(
  access: AccessContext,
  scope: RuleScope
): Promise<EventOption[]> {
  const database = await getDb();

  // Merge map keyed by pattern; higher-precedence source overwrites but
  // preserves any observedCount already discovered.
  const byPattern = new Map<string, EventOption>();
  for (const opt of buildEventCatalog()) byPattern.set(opt.pattern, opt);

  // ── observed ────────────────────────────────────────────────────────────
  const userId = access.userId;
  if (userId) {
    const wsExpr = drizzleSql`COALESCE(${events.workspaceId}, ${events.data}->>'workspaceId')`;
    const observedRows = await database
      .select({ type: events.type, n: count() })
      .from(events)
      .where(
        and(
          eq(events.userId, userId),
          scope.workspaceId
            ? drizzleSql`${wsExpr} = ${scope.workspaceId}`
            : undefined,
          scope.entityId ? eq(events.subjectId, scope.entityId) : undefined,
          scope.projectId
            ? drizzleSql`${events.data}->>'projectId' = ${scope.projectId}`
            : undefined,
          scope.capabilityId
            ? drizzleSql`${events.data}->>'capabilityId' = ${scope.capabilityId}`
            : undefined,
          scope.channelId
            ? drizzleSql`${events.data}->>'channelId' = ${scope.channelId}`
            : undefined
        )
      )
      .groupBy(events.type);

    for (const row of observedRows) {
      if (!row.type) continue;
      // The audit spine is not a trigger menu — see `isFireableTriggerPattern`.
      if (!isFireableTriggerPattern(row.type)) continue;
      const subject = row.type.split(".")[0]!;
      const existing = byPattern.get(row.type);
      byPattern.set(row.type, {
        pattern: row.type,
        label: existing?.label ?? eventLabelFor(row.type, subject),
        profileSlug: existing?.profileSlug ?? profileSlugForSubject(subject),
        source: "observed",
        observedCount: Number(row.n) || 0,
        filterKeys: existing?.filterKeys ?? filterKeysForPattern(row.type),
      });
    }
  }

  // ── declared ──────────────────────────────────────────────────────────────
  // A capability DECLARES the event patterns it can emit in
  // `metadata.emits: string[]`. Floor: `userVisibleWhere` (capabilities has no
  // access-registry VisibilityRule — same floor resolveCapabilityMode uses).
  // The `jsonb_typeof = 'array'` guard skips capabilities that never declared.
  if (userId) {
    const declaredRows = await database
      .select({
        emits: drizzleSql<unknown>`${capabilities.metadata}->'emits'`,
      })
      .from(capabilities)
      .where(
        and(
          userVisibleWhere(capabilities.workspaceId, userId),
          drizzleSql`jsonb_typeof(${capabilities.metadata}->'emits') = 'array'`,
          scope.capabilityId
            ? eq(capabilities.id, scope.capabilityId)
            : undefined,
          scope.workspaceId
            ? or(
                isNull(capabilities.workspaceId),
                eq(capabilities.workspaceId, scope.workspaceId)
              )
            : undefined
        )
      );

    for (const row of declaredRows) {
      if (Array.isArray(row.emits)) foldDeclaredEmits(byPattern, row.emits);
    }
  }

  // Stable order: declared, then observed (busiest first), then catalog.
  const rank = { declared: 0, observed: 1, catalog: 2 } as const;
  const eventsOut = Array.from(byPattern.values()).sort(
    (a, b) =>
      rank[a.source] - rank[b.source] ||
      (b.observedCount ?? 0) - (a.observedCount ?? 0) ||
      a.pattern.localeCompare(b.pattern)
  );

  return eventOptionSchema.array().parse(eventsOut);
}

/**
 * The THEN menu — every action this caller can put in a rule. Extracted for the
 * same reason as `resolveAvailableTriggerEvents` above: `generateFlow` forwards
 * it to the IS so the flow prompt advertises only actions this pod can run.
 */
export async function resolveAvailableActions(
  access: AccessContext,
  scope: RuleScope
): Promise<ActionOption[]> {
  // The SENTENCE-CONFIGURABLE outputs: those with a config branch in
  // OutputSettings (see SENTENCE_ACTION_PARAMS). The advanced graph-only types
  // (facet_*/relation_create/session_update/set_state) have no sentence config
  // UI, so surfacing them would let a user activate a rule whose required
  // config the "activate" gate cannot check — they remain on the canvas
  // editor. `params` carries each output's required (+ key optional) fields so
  // the create modal's required-config check is real, not vacuous.
  const actions: ActionOption[] = SENTENCE_OUTPUT_TYPES.map((outputType) => ({
    key: outputType,
    label: actionLabelFor(outputType),
    nodeType: "output" as const,
    outputType,
    params: SENTENCE_ACTION_PARAMS[outputType],
  }));

  // Capability-verb THEN (rules-slice2): when a rule is scoped to a capability,
  // also offer THAT capability's RUNNABLE verbs. A capability action compiles
  // to a `type:"capability"` flow node (executor: automation-executor.ts `case
  // "capability"` → the shared governed `executeCapability` door), NOT an
  // `output` node — the sentence path now emits that node. Honest twice over:
  // `projectRunnableActions` yields only verbs that WILL fire unattended
  // (enabled + connected + executable), so a verb that would fail
  // closed mid-flow (unapproved → suppressProposal → deny) is never offered.
  // `scope.workspaceId ?? null` = pod altitude when the lens is absent (still
  // resolves pod-wide capabilities honestly).
  const userId = access.userId;
  if (scope.capabilityId && userId) {
    const caps = await listCapabilities({
      workspaceId: scope.workspaceId ?? null,
      userId,
    });
    const target = caps.find((c) => c.id === scope.capabilityId);
    if (target) {
      actions.push(
        ...capabilityActionOptions(
          projectRunnableActions([target]),
          scope.capabilityId
        )
      );
    }
  }

  // Playbook-run THEN: every playbook visible at this lens. A `playbook_run`
  // node has been EXECUTABLE since the playbook wave (automation-executor.ts
  // `case "playbook_run"` → `executePlaybookRun`, shape-checked by
  // `validate-flow.ts`) but no authoring door offered it, so the runtime had
  // zero producers. `scopedDb` applies the playbooks VisibilityRule
  // (workspace + pod-wide), so this can only ever list rows the caller may
  // already see. Unlike a capability verb, a playbook is not gated on a
  // connection: it spawns a session, which the session runtime governs.
  const playbookRows = await scopedDb(access).findMany<{
    id: string;
    name: string;
    params: unknown;
  }>(playbooks, {
    columns: { id: true, name: true, params: true },
    // ARCHIVED playbooks are excluded. This offered every row at the lens, so a
    // retired playbook — "TEST — provenance verification (safe to delete)" was
    // one, live in the founder's own menu — was still selectable as the THEN of
    // a new rule. `status` is the playbook's only retirement axis: the table has
    // no `deleted_at` column, so archived IS deleted here.
    //
    // It also removes most of the DUPLICATE rows the menu showed (two "Client
    // Onboarding", two "Lead Outreach"): the partial unique index
    // `playbooks_workspace_name_active_uq` guarantees at most one NON-archived
    // playbook per (workspace | pod-wide, lower(name)), so an archived row was
    // the second of each pair. It cannot remove ALL of them — that index keys
    // on COALESCE(workspace_id, sentinel), so a pod-wide and a workspace
    // playbook may legitimately share a name and both be active. Those are two
    // different playbooks and both stay offered; see the id-dedupe note in
    // `playbookActionOptions`.
    where: scope.workspaceId
      ? and(
          ne(playbooks.status, "archived"),
          usableInSpaceWhere(playbooks.workspaceId, scope.workspaceId, {
            type: "playbook",
            id: playbooks.id,
          })
        )
      : ne(playbooks.status, "archived"),
    orderBy: asc(playbooks.name),
    limit: 200,
  });
  actions.push(...playbookActionOptions(playbookRows));

  return actionOptionSchema.array().parse(actions);
}

/**
 * A start a playbook's activator compiled (join role `activator` / `link`) has
 * its content written on the PLAYBOOK: a second edit here would be a second place to write
 * the same WHEN, overwritten by the next compile pass. Refused, naming the
 * process to edit instead. The compile pass itself writes through this router
 * as `governedByParentWrite: "rule.update"` and passes. Hand-written starters
 * and every other automation are not guarded.
 */
async function assertNotCompiledStart(
  database: Awaited<ReturnType<typeof getDb>>,
  ctx: unknown,
  automationId: string
): Promise<void> {
  if (
    (ctx as { governedByParentWrite?: string }).governedByParentWrite ===
    "rule.update"
  ) {
    return;
  }
  const owner = await readCompiledStartOwner(database, automationId);
  if (!owner) return;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: `This automation is how the process "${owner.playbookName}" (playbook ${owner.playbookId}) starts: its start is written on the process. Edit the process's activators (synap_update_playbook) instead; nothing was changed.`,
  });
}

export const automationsRouter = router({
  // ── List automations ────────────────────────────────────────────────────────

  list: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().nullable().optional(),
          status: z.enum(["draft", "active", "paused", "error"]).optional(),
          triggerType: z
            .enum(["event", "cron", "webhook", "manual"])
            .optional(),
          limit: z.number().min(1).max(100).optional(),
          offset: z.number().int().min(0).optional(),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      const database = await getDb();
      // Membership guard from the centralized access layer — without it a
      // caller-supplied workspaceId leaks every workspace's automations.
      const visibility = scopedDb(AccessContext.from(ctx)).predicate(
        automations
      );
      const rows = await database
        .select()
        .from(automations)
        .where(
          and(
            visibility,
            // Pod-wide floor (`visibility`); a specific workspace only NARROWS,
            // and still includes pod-wide (NULL) rows. No workspace → no narrow.
            input?.workspaceId
              ? or(
                  isNull(automations.workspaceId),
                  eq(automations.workspaceId, input.workspaceId)
                )
              : undefined,
            input?.status ? eq(automations.status, input.status) : undefined,
            input?.triggerType
              ? eq(automations.triggerType, input.triggerType)
              : undefined
          )
        )
        .orderBy(desc(automations.updatedAt), asc(automations.id))
        .limit(input?.limit ?? 50)
        .offset(input?.offset ?? 0);

      return { automations: rows };
    }),

  /**
   * Cursor-paginated definition list. Kept separate from `list` so existing
   * consumers retain their response shape while completeness-sensitive
   * surfaces can traverse every visible definition.
   */
  listPage: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().nullable().optional(),
          status: z.enum(["draft", "active", "paused", "error"]).optional(),
          triggerType: z
            .enum(["event", "cron", "webhook", "manual"])
            .optional(),
          limit: z.number().int().min(1).max(100).default(50),
          cursor: z.string().min(1).optional(),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      const database = await getDb();
      const visibility = scopedDb(AccessContext.from(ctx)).predicate(
        automations
      );
      const cursor = input?.cursor
        ? decodeDefinitionCursor(input.cursor)
        : undefined;
      const limit = input?.limit ?? 50;

      const rows = await database
        .select()
        .from(automations)
        .where(
          and(
            visibility,
            input?.workspaceId
              ? or(
                  isNull(automations.workspaceId),
                  eq(automations.workspaceId, input.workspaceId)
                )
              : undefined,
            input?.status ? eq(automations.status, input.status) : undefined,
            input?.triggerType
              ? eq(automations.triggerType, input.triggerType)
              : undefined,
            cursor
              ? or(
                  lt(automations.updatedAt, new Date(cursor.at)),
                  and(
                    eq(automations.updatedAt, new Date(cursor.at)),
                    gt(automations.id, cursor.id)
                  )
                )
              : undefined
          )
        )
        .orderBy(desc(automations.updatedAt), asc(automations.id))
        .limit(limit + 1);

      const hasNextPage = rows.length > limit;
      const page = hasNextPage ? rows.slice(0, limit) : rows;
      const last = page.at(-1);
      // Each row: the goal it serves (its worker enablement) and its run
      // health — for the whole page in a fixed number of reads.
      const served = await automationGoalsAndHealth({
        userId: ctx.userId,
        automations: page,
      });
      // Which process each row starts: one grouped read for the page.
      const starts = await readStartsProcessFor(
        database,
        page.map((a) => a.id)
      );
      return {
        automations: page
          .map((a) => ({
            ...a,
            servesGoal: served.get(a.id)?.goal ?? null,
            runHealth: served.get(a.id)?.health ?? null,
          }))
          // OPTIONAL on the wire: dependents' sample rows predate it.
          .map(
            (a) =>
              ({
                ...a,
                startsProcess: starts.get(a.id) ?? null,
              }) as typeof a & {
                startsProcess?: StartsProcess | null;
              }
          ),
        nextCursor:
          hasNextPage && last
            ? encodeDefinitionCursor({ at: last.updatedAt, id: last.id })
            : null,
      };
    }),

  // ── Feed targets — the static "automation → where its runs land" resolver ────

  /**
   * Backend-accurate answer to "which channel (or subject KIND) does each
   * automation's runs feed into?" — the static counterpart of the runtime
   * `resolveRunChannel` (jobs/utils/post-run-summary.ts). The Atlas "loops" map
   * consumes this instead of the old broad client-side channel approximation.
   *
   * BRANCH ORDER mirrors `resolveRunChannel` EXACTLY:
   *   1. `per_entity` routing + a subject KIND (`triggerConfig.filters.profileSlug`,
   *      the SAME canonical field the trigger-matcher matches on) → the subject
   *      kind, `fansOut:true`. Each run lands in ITS entity's channel at runtime,
   *      so statically we can only name the fan-out KIND. Slug absent ⇒ fall
   *      through (a per_entity automation with no subject filter routes per-type).
   *   2. `triggerConfig.channelId` set → that channel (priority over per_type for
   *      ALL non-per_entity routings, exactly as `resolveRunChannel`).
   *   3. else `per_type` → the automation's durable run channel, resolved
   *      READ-ONLY via `findAutomationRunChannel` (NEVER creates — a read path must
   *      not spawn a channel; `undefined` on a miss just yields no channelId).
   *
   * SCOPING — automations loaded through the SAME scoped predicate + workspace
   * narrow as `list`. Channel TITLES are resolved through the channels
   * VisibilityRule (`scopedDb(...).predicate(channels)`), so a channelId the
   * caller can't see returns its id but no title — never a cross-user title leak.
   */
  feedTargets: protectedProcedure
    .input(
      z
        .object({ workspaceId: z.string().uuid().nullable().optional() })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      const database = await getDb();
      const visibility = scopedDb(AccessContext.from(ctx)).predicate(
        automations
      );
      const rows = await database
        .select()
        .from(automations)
        .where(
          and(
            visibility,
            input?.workspaceId
              ? or(
                  isNull(automations.workspaceId),
                  eq(automations.workspaceId, input.workspaceId)
                )
              : undefined
          )
        )
        .orderBy(desc(automations.updatedAt));

      const channelRepo = new ChannelRepository(database);

      // Anonymous (structural) type — a named local interface would leak as a
      // private name into the exported router's inferred type (TS4025).
      const targets: Array<{
        automationId: string;
        mode: "per_type" | "per_entity" | "trigger";
        channelId?: string;
        channelTitle?: string;
        subjectProfileSlug?: string;
        fansOut?: boolean;
      }> = [];
      for (const a of rows) {
        const mode = resolveResultRouting(a.metadata);
        const trigger = a.triggerConfig as AutomationTriggerConfig | null;

        // The branch order is NOT re-derived here — it comes from the same pure
        // door `resolveRunChannel` uses, so this preview cannot drift from where
        // runs actually land. This is a PREDICTION over an automation with no
        // run, so the run-level "does this run have a subject?" question becomes
        // "does this automation have a subject KIND to fan out over?".
        const slug = trigger?.filters?.profileSlug as string | undefined;
        const decision = selectRunChannelBranch({
          routing: mode,
          hasSubject: Boolean(slug),
          triggerChannelId: trigger?.channelId as string | undefined,
        });

        // per_entity + subject KIND → fan out over that kind (no single channel).
        if (decision.branch === "subject_entity") {
          targets.push({
            automationId: a.id,
            mode,
            subjectProfileSlug: slug,
            fansOut: true,
          });
          continue;
        }

        if (decision.branch === "trigger_channel") {
          targets.push({
            automationId: a.id,
            mode,
            channelId: decision.channelId,
          });
          continue;
        }

        // per_type durable run channel — READ-ONLY, never created.
        const runChannel = await channelRepo.findAutomationRunChannel(a.id);
        if (runChannel) {
          targets.push({ automationId: a.id, mode, channelId: runChannel.id });
        } else {
          targets.push({ automationId: a.id, mode });
        }
      }

      // Batch-resolve titles for every collected channelId in ONE scoped IN(...)
      // select. Unseen (unauthorized) channels simply don't appear → no title.
      const channelIds = [
        ...new Set(
          targets
            .map((t) => t.channelId)
            .filter((id): id is string => typeof id === "string")
        ),
      ];
      if (channelIds.length > 0) {
        const chanVisibility = scopedDb(AccessContext.from(ctx)).predicate(
          channels
        );
        const titleRows = await database
          .select({ id: channels.id, title: channels.title })
          .from(channels)
          .where(and(chanVisibility, inArray(channels.id, channelIds)));
        const titleById = new Map(
          titleRows.map((r) => [r.id, r.title] as const)
        );
        for (const t of targets) {
          if (!t.channelId) continue;
          const title = titleById.get(t.channelId);
          if (title) t.channelTitle = title;
        }
      }

      return { targets };
    }),

  // ── Match the PROPOSE rules a capture of this entity fires ──────────────────

  /**
   * Which PROPOSE-MODE rules fire when an entity of this kind is captured —
   * the capture router's automation half (intake-ui `useCaptureRoutes`).
   *
   * ONE PREDICATE. This used to carry its own: an SQL `eventPattern =
   * ANY([...])` + `filters.profileSlug` equality, blind to operator filters,
   * rule scope and the sync-origin opt-in, and it offered AUTO rules that had
   * already fired on the capture. It now reads the candidates through the
   * access layer (`loadRuleCandidates`: `scopedDb(...).predicate`, the target
   * workspace + pod-wide globals, active event rules) and DECIDES with the
   * trigger matcher's own `automationTriggerMatches`
   * (`services/routing/match-rules-for-entity.ts`) — the function the live
   * loop calls. Only propose rules are returned: an auto rule needs no
   * suggestion, it ran.
   *
   * Ranked with a human-readable `reason` by `rankRouteCandidates` — the SAME
   * rule as `playbooks.matchForEntity`. Returns the lean card shape; [] when
   * none.
   */
  matchForEntity: protectedProcedure
    .input(
      z.object({
        profileSlug: z.string().min(1).optional(),
        /** The captured entity — the event's subject (rule scope reads it). */
        entityId: z.string().uuid().optional(),
        workspaceId: z.string().uuid(),
        /**
         * What the user said they want — ranks by rarity-weighted overlap, and
         * a candidate with NO signal (no kind, no word match) is dropped
         * (see playbooks.matchForEntity).
         */
        intentText: z.string().max(2000).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { loadRuleCandidates, matchProposeRulesForEntity } =
        await import("../services/routing/match-rules-for-entity.js");
      const rows = await loadRuleCandidates(
        ctx as unknown as Record<string, unknown>,
        input.workspaceId
      );
      const { matches } = await matchProposeRulesForEntity({
        rows,
        ...(input.entityId ? { entityId: input.entityId } : {}),
        profileSlug: input.profileSlug ?? "",
        workspaceId: input.workspaceId,
      });

      const ranked = rankRouteCandidates({
        entity: {
          entityId: input.entityId,
          ...(input.profileSlug ? { profileSlug: input.profileSlug } : {}),
        },
        intentText: input.intentText,
        candidates: matches.map((m) => ({
          kind: "automation" as const,
          id: m.id,
          name: m.name,
          text: [m.description],
          description: m.description,
          subjectProfileSlug: m.filterProfileSlug,
          proposes: true as const,
          row: m,
        })),
      });

      const MATCH_LIMIT = 20;
      return ranked
        .filter((r) => r.signals.length > 0)
        .slice(0, MATCH_LIMIT)
        .map(({ candidate, score, reason, signals }) => ({
          id: candidate.row.id,
          name: candidate.row.name,
          description: candidate.row.description ?? undefined,
          triggerSummary: summarizeEntityCreateTrigger(
            candidate.row.filterProfileSlug
          ),
          /** It files a proposal; confirming it never starts a run. */
          proposes: true as const,
          score,
          reason,
          signals,
        }));
    }),

  // ── Rules ecosystem: honest WHEN menu ────────────────────────────────────────

  /**
   * The WHEN menu — every trigger event a rule may fire on, UNIONed from three
   * sources and deduped by `pattern` with precedence declared > observed >
   * catalog:
   *   • catalog  — the emittable-event grammar (see `buildEventCatalog`).
   *   • observed — patterns ACTUALLY seen in this user's `events` log, with a
   *                real `observedCount`. `events` has no VisibilityRule (it is
   *                append-only user-owned history), so the access floor is the
   *                RESOLVED userId — never a caller-supplied one (same contract
   *                as hub-protocol/rest/observability.ts). RuleScope narrows.
   *   • declared — the `metadata.emits: string[]` a capability declares (set by
   *                the applier from a `CapabilityDefinition.emits`, and by the
   *                boot backfill for genuine producers). Floored by
   *                `userVisibleWhere` (capabilities has no access-registry
   *                VisibilityRule). `scope.capabilityId` narrows to one.
   */
  availableTriggerEvents: protectedProcedure
    .input(z.object({ scope: ruleScopeSchema.optional() }).optional())
    .query(async ({ input, ctx }) => ({
      events: await resolveAvailableTriggerEvents(
        AccessContext.from(ctx),
        input?.scope ?? {}
      ),
    })),

  // ── Rules ecosystem: THEN menu ───────────────────────────────────────────────

  /**
   * The THEN menu — every action a rule may take. Always the automation
   * output-node vocabulary (`OUTPUT_NODE_TYPES`); when `scope.capabilityId` is
   * set, also that capability's in-scope VERBS (its member skills — a capability
   * flow node's `verbId` = the requiring skill's name, per `CapabilityNodeDef`),
   * resolved from the `skill --member_of--> capability` links.
   */
  availableActions: protectedProcedure
    .input(z.object({ scope: ruleScopeSchema.optional() }).optional())
    .query(async ({ input, ctx }) => ({
      actions: await resolveAvailableActions(
        AccessContext.from(ctx),
        input?.scope ?? {}
      ),
    })),

  // ── Get single automation ───────────────────────────────────────────────────

  get: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // scopedDb auto-ANDs the visibility predicate, so a foreign workspaceId
      // simply finds nothing instead of leaking the row.
      const row = await scopedDb(AccessContext.from(ctx)).findFirst<
        typeof automations.$inferSelect
      >(automations, {
        where: and(
          eq(automations.id, input.id),
          input.workspaceId
            ? or(
                isNull(automations.workspaceId),
                eq(automations.workspaceId, input.workspaceId)
              )
            : undefined
        ),
      });

      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }
      return {
        ...row,
        processNames: await readFlowProcessNames(ctx, row.flowDefinition),
        // The process whose activator compiled this start, or null: the page
        // shows it read-only and sends the person to that process.
        compiledStartOf: await readCompiledStartOwner(await getDb(), row.id),
      };
    }),

  /**
   * DRY RUN — what this automation WOULD do, step by step, on its latest real
   * matching events (default 5), writing nothing and calling nothing outside
   * the pod (decision 1a016724 R2, plan f051d7d0). Per event, per step: the
   * write it would make (before/after for an edit), the call outside it would
   * make ("would call X", never made), whether it would need approval, and
   * its act type (`unknown` until acts are classified).
   *
   * One path, `services/rules/dry-run.ts` `runAutomationDryRun`: events are
   * the rule dry run's own replay, each is decided by THE dispatcher and
   * walked by THE executor in its dry mode.
   *
   * Names a stored automation (`id`) or an unsaved one (`definition`, checked
   * by the create door's own validator, `prepareAutomationForMaterialization`,
   * which writes nothing). The read steps run as the automation's owner, so
   * only the person it runs for (or their agent) may preview a stored one.
   * A query, not a mutation: nothing is written.
   */
  dryRun: protectedProcedure
    .input(
      z
        .object({
          id: z.string().uuid().optional(),
          definition: z
            .object({
              workspaceId: z.string().uuid().nullable().optional(),
              name: z.string().min(1).max(200).default("Draft automation"),
              triggerType: z.enum(["event", "cron", "webhook", "manual"]),
              triggerConfig: z
                .record(z.string(), z.unknown())
                .default({})
                .describe(TRIGGER_CONFIG_DESCRIPTION),
              flowDefinition: z.object({
                nodes: z.array(z.record(z.string(), z.unknown())),
                edges: z.array(z.record(z.string(), z.unknown())),
              }),
              metadata: z.record(z.string(), z.unknown()).optional(),
              state: z.record(z.string(), z.unknown()).optional(),
            })
            .optional(),
          /** How many of the latest matching events to walk. */
          eventCount: z.number().int().min(1).max(20).default(5),
          /** How far back to look for them. */
          windowDays: z.number().int().min(1).max(90).default(30),
          /** Narrows the caller's own events; never widens them. */
          workspaceId: z.string().uuid().nullable().optional(),
        })
        .refine((i) => Boolean(i.id) !== Boolean(i.definition), {
          message:
            "Name a stored automation (id) or an unsaved one (definition), one of the two.",
        })
    )
    .query(async ({ input, ctx }) => {
      const database = await getDb();
      const agentUserId = await actingAgentUserId(ctx);
      const owner = await ownerAndActor(database, ctx.userId!, agentUserId);
      // OWNER authority, as `trigger`: the dry run's read steps read as the
      // owner and hand their output back, so a grant-narrowed person key may
      // not use it to read past its grant (an agent key keeps its path).
      await assertKeyMayActAsFlowOwner({ ...ctx, agentUserId });

      let row: typeof automations.$inferSelect;
      if (input.id) {
        const found = await scopedDb(AccessContext.from(ctx)).findFirst<
          typeof automations.$inferSelect
        >(automations, { where: eq(automations.id, input.id) });
        if (!found) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Automation not found",
          });
        }
        if (found.createdBy !== owner.ownerId) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Only the person this automation runs for can preview what it would do: its steps read as them.",
          });
        }
        row = found;
      } else {
        const def = input.definition!;
        const materialization: AutomationMaterializationInput = {
          workspaceId: def.workspaceId ?? null,
          name: def.name,
          triggerType: def.triggerType,
          triggerConfig: def.triggerConfig,
          // A copy: the validator normalises names to ids in place.
          flowDefinition: structuredClone(def.flowDefinition),
          metadata: withoutServerOwnedAutomationMetadata(def.metadata),
          state: def.state,
          source: "user",
        };
        // The create door's own checks (trigger, filters, caps, flow
        // contract, catalog references), which write nothing. It may adopt
        // a playbook's home space: the space check below reads the result.
        await prepareAutomationForMaterialization(
          database,
          materialization,
          owner.ownerId
        );
        await assertWorkspaceWrite(database, ctx.userId, {
          workspaceId: materialization.workspaceId,
          ownerId: owner.ownerId,
        });
        const now = new Date();
        row = {
          id: randomUUID(),
          workspaceId: materialization.workspaceId ?? null,
          createdBy: owner.ownerId,
          agentUserId: owner.agentUserId,
          name: materialization.name,
          description: null,
          triggerType: materialization.triggerType,
          triggerConfig:
            materialization.triggerConfig as unknown as typeof automations.$inferSelect.triggerConfig,
          flowDefinition:
            materialization.flowDefinition as unknown as typeof automations.$inferSelect.flowDefinition,
          status: "draft",
          errorMessage: null,
          version: 1,
          approvedByUserId: null,
          approvedDefinitionHash: null,
          lastRunAt: null,
          nextRunAt: null,
          runCount: 0,
          successCount: 0,
          failureCount: 0,
          state: (materialization.state ??
            {}) as unknown as typeof automations.$inferSelect.state,
          metadata: (materialization.metadata ??
            {}) as unknown as typeof automations.$inferSelect.metadata,
          createdAt: now,
          updatedAt: now,
        };
      }

      const { runAutomationDryRun } =
        await import("../services/rules/dry-run.js");
      return runAutomationDryRun({
        userId: owner.ownerId,
        automation: row,
        eventCount: input.eventCount,
        windowDays: input.windowDays,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      });
    }),

  // ── Create automation ───────────────────────────────────────────────────────

  create: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().nullable().optional(),
          name: z.string().min(1).max(200),
          description: z.string().optional(),
          triggerType: z.enum(["event", "cron", "webhook", "manual"]),
          // `audience` (pod-wide only): "me" (default) | "everyone" — see
          // `assertValidAudience`; validated with the rest of the trigger.
          triggerConfig: z
            .record(z.string(), z.unknown())
            .default({})
            .describe(TRIGGER_CONFIG_DESCRIPTION),
          flowDefinition: z.object({
            nodes: z.array(z.record(z.string(), z.unknown())),
            edges: z.array(z.record(z.string(), z.unknown())),
          }),
          // No schema default: an unstated status stays unstated in a
          // proposal's stored data so approval can activate it
          // (`automationStatusAtCreate`).
          status: z.enum(["draft", "active", "paused", "error"]).optional(),
          metadata: z.record(z.string(), z.unknown()).optional(),
          /** Per-automation persistent config/state — resolves {{automation.state.*}}. */
          state: z.record(z.string(), z.unknown()).optional(),
          /** Explicit agent user ID for AI-created automations */
          agentUserId: z.string().uuid().optional(),
          source: z
            .enum(["user", "ai", "intelligence", "system", "agent"])
            .optional(),
          /** WHY — shown to the reviewer when an agent's create is proposed. */
          reasoning: z.string().max(2000).optional(),
        })
        .superRefine(validateAiAutomationDataContract)
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();
      // Server-owned keys never come from the caller — nor reach a proposal.
      input.metadata = withoutServerOwnedAutomationMetadata(input.metadata);
      // The authenticated agent governs, never only the input (an agent key
      // omitting `agentUserId` must still propose / be bounded by its grant).
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const owner = await ownerAndActor(database, ctx.userId!, agentUserId);
      await assertKeyMayActAsFlowOwner({ ...ctx, agentUserId });

      const askedWorkspaceId = input.workspaceId ?? null;
      await prepareAutomationForMaterialization(database, input, owner.ownerId);
      // Filed in the space its playbooks run in (6c15da33): said, never silent.
      const placedNote =
        input.workspaceId && input.workspaceId !== askedWorkspaceId
          ? ` (filed in space ${input.workspaceId}, where its playbooks run)`
          : "";

      // Governance membrane. AI agents (agentUserId set) route through
      // checkPermissionOrPropose; on "proposed" no row is written and the
      // proposal id is surfaced. Operator-initiated creates (no agentUserId) are
      // DIRECT writes: an automation is operator configuration (a template /
      // workflow), not AI-authored content. Hub-protocol calls are all branded
      // source:"intelligence", so without this split an operator's own CLI
      // install would otherwise be gated as AI and routed to a proposal. Approved
      // AI creates are materialized separately with their original provenance;
      // RBAC is still enforced on the operator path, which never proposes.
      // The grant bounds every key, not only an agent's (the gate below runs
      // for agents only).
      await assertKeyMayWrite({
        subjectType: "automation",
        action: "create",
        workspaceId: input.workspaceId ?? null,
      });
      if (agentUserId) {
        // A flow that reaches outside asks ONCE, here, in every pod mode
        // (finding a959d0a3): an Optimistic pod applied it as a silent draft
        // nobody was asked about, and its runs could only be blocked. The
        // person's approval of this definition is what its runs act on.
        const reach = await automationReachesOutside(input.flowDefinition, {
          userId: ctx.userId!,
          workspaceId: input.workspaceId ?? null,
        });
        const perm = await checkPermissionOrPropose({
          userId: ctx.userId,
          agentUserId,
          workspaceId: input.workspaceId ?? null,
          subjectType: "automation",
          action: "create",
          ...(reach.outward
            ? {
                forcePropose: true,
                forcedForMemberReason: outwardAutomationReason(reach),
              }
            : {}),
          // input.source accepts "user"/"ai"/"agent" (business-provenance values
          // for the `createdVia` metadata below) but those are not valid
          // EventSources — normalize via the canonical guard before this reaches
          // the top-level event source.
          source: normalizeEventSource(input.source),
          ...(input.reasoning ? { reasoning: input.reasoning } : {}),
          // Widened (object-proposal manifest W1): carry the FULL create input so
          // an approved proposal materializes a real automation via
          // automationsRouter.create — not just a labelled shell. This branch is
          // the AI/agent-only governance path (guarded by `if (agentUserId)`
          // above), and only the PROPOSED (pending) row's stored data changes; the
          // operator direct-create insert below is byte-untouched.
          data: {
            name: input.name,
            description: input.description,
            triggerType: input.triggerType,
            triggerConfig: input.triggerConfig,
            flowDefinition: input.flowDefinition,
            status: input.status,
            metadata: input.metadata,
            state: input.state,
          },
        });
        if ("denied" in perm && perm.denied) {
          throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
        }
        if ("proposalId" in perm) {
          return {
            status: "proposed" as const,
            id: null as string | null,
            message:
              proposedMessageFor(
                perm.proposalType,
                "Automation creation proposed for review"
              ) + placedNote,
            proposalId: perm.proposalId,
          };
        }
      } else if (input.workspaceId) {
        // Operator direct write — enforce workspace RBAC (deny if not permitted),
        // but never propose. Pod-wide (no workspaceId) is owner-implicit.
        const result = await verifyPermission({
          db: database,
          userId: ctx.userId!,
          workspace: { id: input.workspaceId },
          requiredPermission: requiredPermissionFor("create"),
        });
        if (!result.allowed) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: result.reason || "Permission denied",
          });
        }
      }

      // No person reviewed this write: an agent's automation is born `draft`
      // unless its activation would apply without a person (`statusAtCreate`).
      // A person writing their own automation approves its definition (0466);
      // an agent's create, even one its rules let through, records none.
      const writer = await personWritingId(ctx, agentUserId);
      const inserted = await insertAutomationAfterGovernance(
        database,
        input,
        owner,
        undefined,
        false,
        writer
      );
      const automationId = inserted?.id ?? null;
      // The person writing it stands behind the playbooks it starts, as they
      // are now (`automation-playbook-pin.ts`).
      if (automationId && writer) {
        await pinAutomationPlaybooks(
          database,
          automationId,
          playbookRefsStartedBy(input.flowDefinition),
          input.workspaceId ?? null
        );
      }

      // B2a: an agent's create is born draft and could never run until a
      // person switched it on, with no card telling them so. File the
      // existing `automation/activate` proposal (the same door `activate`
      // uses) so it reaches Needs-you. An explicit `draft` request is the
      // agent's "prepare, do not run": no card.
      const activation =
        agentUserId &&
        automationId &&
        inserted?.status === "draft" &&
        input.status !== "draft"
          ? await proposeAgentActivation(
              ctx.userId!,
              {
                id: automationId,
                workspaceId: input.workspaceId ?? null,
                createdBy: owner.ownerId,
                flowDefinition: input.flowDefinition,
                triggerType: input.triggerType,
                triggerConfig: input.triggerConfig,
                approvedByUserId: null,
                approvedDefinitionHash: null,
              },
              undefined,
              input.reasoning,
              agentUserId
            )
          : null;

      // The source it listens to, so the caller can point the sender at it —
      // or, when the space has none yet, what binds it. Never a secret: a
      // source is a person's credential (inbound-source.ts).
      const declared = declaredWebhookSource(
        input.triggerType,
        input.triggerConfig
      );
      const source =
        declared && input.workspaceId
          ? await findInboundWebhookSourceByName(
              input.workspaceId,
              declared.name
            )
          : null;

      return {
        status: "created" as const,
        id: automationId,
        message: `Automation "${input.name}" created as ${inserted?.status ?? "draft"}${placedNote}${unfilteredWebhookNote(input.triggerType, input.triggerConfig)}${
          activation
            ? "; activation proposed for review (it runs once a person approves)"
            : ""
        }`,
        proposalId: null as string | null,
        ...(activation ? { activationProposalId: activation.proposalId } : {}),
        ...(source
          ? {
              webhookSource: {
                bound: true as const,
                id: source.id,
                name: source.name,
                inboundUrl: source.inboundUrl,
                inboundPath: source.inboundPath,
                secret:
                  "Not shown here: a person reveals it in the pod-admin app (space Connections, Webhook sources, Replace secret).",
              },
            }
          : declared
            ? {
                webhookSource: {
                  bound: false as const,
                  name: declared.name,
                  next: `This space has no webhook source named "${declared.name}" yet: a person creates it in the pod-admin app (space Connections, Webhook sources), and this automation binds to it then. To have the pod mint it and set its URL and secret in the site's host, file inbound_source.connect (name "${declared.name}", workspaceId, host project, urlEnvKey, secretEnvKey): a person approves it on the console.`,
                },
              }
            : {}),
      };
    }),

  // ── Update automation ───────────────────────────────────────────────────────

  update: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid().nullable().optional(),
        id: z.string().uuid(),
        name: z.string().min(1).max(200).optional(),
        description: z.string().optional(),
        triggerType: z.enum(["event", "cron", "webhook", "manual"]).optional(),
        triggerConfig: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(TRIGGER_CONFIG_DESCRIPTION),
        flowDefinition: z
          .object({
            nodes: z.array(z.record(z.string(), z.unknown())),
            edges: z.array(z.record(z.string(), z.unknown())),
            precondition: z.string().optional(),
          })
          .optional(),
        status: z.enum(["draft", "active", "paused", "error"]).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        state: z.record(z.string(), z.unknown()).optional(),
        /** WHY — shown to the reviewer when an agent's edit is proposed. */
        reasoning: z.string().max(2000).optional(),
        /**
         * The `version` the editor read. Stale against the stored one: refused
         * with the current version, nothing written or proposed.
         */
        expectedVersion: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();
      await assertKeyMayActAsFlowOwner(ctx);
      // Server-owned keys never come from the caller — nor reach a proposal.
      input.metadata = withoutServerOwnedAutomationMetadata(input.metadata);
      // The reason rides beside the change, never inside it: a replayed
      // proposal's update carries only the definition. A shallow copy, so the
      // flow normalized below is the same object in both.
      const { reasoning, expectedVersion: _expected, ...change } = input;

      // Load by id ALONE, then gate on the row's real workspace — never the
      // request-supplied workspaceId (that gates nothing).
      const existing = await database.query.automations.findFirst({
        where: eq(automations.id, input.id),
        columns: {
          id: true,
          workspaceId: true,
          createdBy: true,
          status: true,
          version: true,
          flowDefinition: true,
          triggerType: true,
          triggerConfig: true,
          metadata: true,
          approvedByUserId: true,
          approvedDefinitionHash: true,
        },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
        ownerId: existing.createdBy,
      });
      await assertOwnerChangesAutomation(
        database,
        ctx.userId,
        existing.createdBy,
        input,
        existing
      );
      await assertKeyMayWrite({
        subjectType: "automation",
        action: "update",
        workspaceId: existing.workspaceId,
      });
      // A compiled start's CONTENT is written on the process. A status move
      // (`status`) stays here until the process page has its own toggle.
      if (
        input.name !== undefined ||
        input.description !== undefined ||
        input.triggerType !== undefined ||
        input.triggerConfig !== undefined ||
        input.flowDefinition !== undefined ||
        input.metadata !== undefined
      ) {
        await assertNotCompiledStart(database, ctx, input.id);
      }

      // An edit made against an older definition than the stored one is
      // refused: two writers editing one flow must not overwrite each other.
      if (
        input.expectedVersion !== undefined &&
        input.expectedVersion !== (existing.version ?? 1)
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `This automation changed since you read it: it is now at version ${existing.version ?? 1} (you edited version ${input.expectedVersion}). Read it again, apply your change to the current definition and resend.`,
          cause: new StaleAutomationVersionError(existing.version ?? 1),
        });
      }

      // Validate event pattern on update too
      if (
        input.triggerConfig !== undefined &&
        typeof (input.triggerConfig as Record<string, unknown>)
          ?.eventPattern === "string"
      ) {
        try {
          validateEventPattern(
            (input.triggerConfig as Record<string, unknown>)
              .eventPattern as string
          );
        } catch (err) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: (err as Error).message,
          });
        }
      }

      // Validate generic `filters` on update too. Gated on the triggerConfig
      // actually being submitted (a partial update that omits it never
      // retroactively rejects an already-persisted automation), and on the
      // effective trigger type being `event` — the only type the matcher applies
      // `filters` for.
      if (input.triggerConfig !== undefined) {
        const effectiveTriggerType = input.triggerType ?? existing.triggerType;
        if (effectiveTriggerType === "event") {
          assertValidTriggerFilters(
            (input.triggerConfig as Record<string, unknown>).filters
          );
        }
        // A clause the caller did not send was judged when it was stored: it
        // never blocks an edit on a screen that cannot show it.
        await assertValidRecordClause(
          effectiveTriggerType,
          input.triggerConfig,
          existing.createdBy
        );
        assertValidDailyCap(input.triggerConfig);
        assertValidAudience(input.triggerConfig);
        assertValidReadScope(input.triggerConfig);
        await assertValidSaveSpace(
          database,
          input.triggerConfig,
          existing.workspaceId,
          ctx.userId!
        );
        assertValidCronTimezone(
          effectiveTriggerType,
          input.triggerConfig as Record<string, unknown>
        );
        assertValidWebhookFilter(
          effectiveTriggerType,
          input.triggerConfig as Record<string, unknown>
        );
        // A malformed source declaration is refused before any proposal.
        declaredWebhookSource(effectiveTriggerType, input.triggerConfig);
      } else if (
        input.triggerType === "webhook" &&
        existing.triggerType !== "webhook"
      ) {
        // Switched to a webhook trigger on the config it already has: that
        // config's filter is read by the matcher from now on.
        assertValidWebhookFilter(
          "webhook",
          (existing.triggerConfig ?? {}) as unknown as Record<string, unknown>
        );
      }

      // Node-contract + catalog validation — only the NEW flow being submitted
      // is checked (a no-op update that omits flowDefinition is untouched, so
      // this never retroactively rejects an already-persisted automation).
      if (input.flowDefinition !== undefined) {
        const updateFlow = await loadFlowValidationResolvers(
          database,
          input.flowDefinition,
          existing.workspaceId,
          existing.createdBy
        );
        const updateFlowError = flowValidationErrorMessage(
          input.flowDefinition,
          updateFlow.resolvers
        );
        if (updateFlowError) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: updateFlowError,
          });
        }
        assertFilteredAiFanout(input.flowDefinition);
        await assertFindStepsReadable(
          input.flowDefinition,
          existing.createdBy,
          { stored: existing.flowDefinition }
        );
        await assertSubAutomationsSameOwner(
          database,
          existing.createdBy,
          input.flowDefinition
        );
        await placeFlowByPlaybooks(
          database,
          updateFlow.playbooksById,
          existing.workspaceId,
          { adopt: false }
        );

        // Keep the template-friendly skillName form executable on update too,
        // matching create's pre-persist normalization.
        await injectSkillIdsFromNames(
          database,
          input.flowDefinition,
          existing.workspaceId,
          existing.createdBy
        );
        await injectPlaybookIdsFromNames(
          input.flowDefinition,
          existing.workspaceId,
          existing.createdBy
        );
      }

      const existingMetadata =
        existing.metadata &&
        typeof existing.metadata === "object" &&
        !Array.isArray(existing.metadata)
          ? (existing.metadata as Record<string, unknown>)
          : {};
      const effectiveMetadata =
        input.metadata === undefined
          ? existingMetadata
          : {
              ...existingMetadata,
              ...input.metadata,
              ...(existingMetadata.createdVia !== undefined
                ? { createdVia: existingMetadata.createdVia }
                : {}),
            };
      const effectiveDataContract = effectiveMetadata.dataContract;
      if (
        existingMetadata.createdVia === "ai" &&
        effectiveDataContract === undefined
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "AI-authored automations must keep an explicit Gets data / Stores in Synap / Reacts & sends contract.",
        });
      }

      if (effectiveDataContract !== undefined) {
        const submittedContract = automationDataContractSchema.safeParse(
          effectiveDataContract
        );
        if (!submittedContract.success) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            // Name the broken rule — see `describeContractIssues`. "is invalid"
            // alone gives an agent nothing to correct.
            message: `The submitted Gets data / Stores in Synap / Reacts & sends contract is invalid: ${describeContractIssues(
              submittedContract.error
            )}`,
          });
        }
        const contractIssues = findUnknownDataContractNodeReferences(
          submittedContract.data,
          (input.flowDefinition ?? existing.flowDefinition) as {
            nodes: Array<Record<string, unknown>>;
          }
        );
        if (contractIssues.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Data contract references unknown flow node "${contractIssues[0]?.nodeId}".`,
          });
        }
      }

      // A status move on an archived automation is `activate`'s (it resets
      // the error and stamps the next slot); never a revival through `update`.
      if (input.status !== undefined && existing.status === "archived") {
        throw new TRPCError({
          code: "CONFLICT",
          message: automationStatusConflict(existing.status),
        });
      }

      // An agent moving an automation to `active` proposes the whole update,
      // once everything the request carries has passed validation: a refused
      // definition never reaches a reviewer.
      if (input.status === "active" && existing.status !== "active") {
        const { workspaceId: _ws, ...update } = change;
        const proposed = await proposeAgentActivation(
          ctx.userId,
          existing,
          update,
          reasoning
        );
        if (proposed) return proposed;
      }

      const updates: AutomationColumnsPatch = {
        updatedAt: new Date(),
      };
      if (input.name !== undefined) updates.name = input.name;
      if (input.description !== undefined)
        updates.description = input.description;
      if (input.triggerType !== undefined)
        updates.triggerType = input.triggerType;
      if (input.triggerConfig !== undefined)
        updates.triggerConfig = input.triggerConfig as AutomationTriggerConfig;
      if (input.flowDefinition !== undefined)
        updates.flowDefinition =
          input.flowDefinition as unknown as FlowDefinition;
      if (input.metadata !== undefined) updates.metadata = effectiveMetadata;
      if (input.state !== undefined) updates.state = input.state;

      // A rule edit rewrites its own automation under the `rule.update` gate it
      // already passed (services/rules/update.ts) — not a second proposal.
      if (
        (ctx as { governedByParentWrite?: string }).governedByParentWrite !==
        "rule.update"
      ) {
        const { workspaceId: _ws, ...requested } = change;
        const proposed = await gateAgentAutomationChange(
          ctx,
          existing,
          "update",
          requested,
          reasoning
        );
        if (proposed) return proposed;
      }

      // A declared inbound webhook source binds AFTER the gate (an agent's
      // proposed change writes nothing): `webhookSource.name` → this space's
      // source of that name, when it exists (services/webhooks/
      // inbound-source.ts). A cron config that names no zone keeps the row's
      // (`withCronTimezone`). Before the version bump, which compares the
      // config as it will be stored.
      if (input.triggerConfig !== undefined) {
        const triggerType = input.triggerType ?? existing.triggerType;
        const { triggerConfig } = await bindDeclaredWebhookSource({
          workspaceId: existing.workspaceId,
          triggerType,
          triggerConfig: keepRecordClause(
            triggerType,
            input.triggerConfig,
            existing.triggerConfig
          ),
        });
        updates.triggerConfig = await withCronTimezone(database, {
          triggerType,
          triggerConfig: triggerConfig as AutomationTriggerConfig,
          ownerId: existing.createdBy,
          replaces: existing.triggerConfig,
        });
      }

      // Bump the monotonic definition version when a definition-affecting
      // field actually changes (compared against the loaded row, so a rename or
      // status toggle doesn't inflate it). Stamped into each run's
      // definitionSnapshot so "what ran" can be diffed against "today".
      const definitionChanged =
        (updates.flowDefinition !== undefined &&
          stableStringify(updates.flowDefinition) !==
            stableStringify(existing.flowDefinition)) ||
        (updates.triggerType !== undefined &&
          updates.triggerType !== existing.triggerType) ||
        (updates.triggerConfig !== undefined &&
          stableStringify(updates.triggerConfig) !==
            stableStringify(existing.triggerConfig));
      if (definitionChanged) updates.version = (existing.version ?? 1) + 1;

      // A live cron row whose schedule changed is re-stamped NOW: an edited
      // time or zone moves the next run, not the one after the old slot.
      const storedTriggerType = updates.triggerType ?? existing.triggerType;
      const triggerChanged =
        (updates.triggerType !== undefined &&
          updates.triggerType !== existing.triggerType) ||
        (updates.triggerConfig !== undefined &&
          stableStringify(updates.triggerConfig) !==
            stableStringify(existing.triggerConfig));
      if (
        triggerChanged &&
        storedTriggerType === "cron" &&
        (input.status ?? existing.status) === "active"
      ) {
        updates.nextRunAt = nextCronRunAtFor(
          updates.triggerConfig ?? existing.triggerConfig,
          new Date()
        );
      }

      // The person's approval of the exact flow (0466). The OWNER saving the
      // flow itself approves it as it will be stored — also when this
      // request replays an agent's reviewed `automation/update` (run as the
      // approver; an `automation/activate` replay approves nothing). A
      // trigger-only edit by the owner carries an approval forward only when
      // it still holds for the stored flow: it never stamps a flow an agent
      // changed that no person saw (security review B). Anyone else changing
      // what runs (an agent's applied edit, an automation run's own step:
      // the flow, the trigger, `state` or `metadata`, which steer a run
      // without being hashed) clears it (review C). Another member never
      // gets here with such a change (`assertOwnerChangesAutomation`).
      const writer = await personWritingId(ctx, await actingAgentUserId(ctx));
      const ownerWrites = writer !== null && writer === existing.createdBy;
      const nextDefinition = {
        flowDefinition: updates.flowDefinition ?? existing.flowDefinition,
        // `updates.triggerType` is `input.triggerType` as stored; the patch
        // type also admits SQL, the input does not.
        triggerType: input.triggerType ?? existing.triggerType,
        triggerConfig: updates.triggerConfig ?? existing.triggerConfig,
        workspaceId: existing.workspaceId,
      };
      const changesWhatRuns =
        input.flowDefinition !== undefined ||
        input.triggerType !== undefined ||
        input.triggerConfig !== undefined ||
        input.state !== undefined ||
        input.metadata !== undefined;
      if (
        ownerWrites &&
        (input.flowDefinition !== undefined ||
          ((input.triggerType !== undefined ||
            input.triggerConfig !== undefined) &&
            automationApprovalHolds(existing)))
      ) {
        updates.approvedByUserId = writer;
        updates.approvedDefinitionHash =
          automationDefinitionHash(nextDefinition);
      } else if (!ownerWrites && changesWhatRuns) {
        updates.approvedByUserId = null;
        updates.approvedDefinitionHash = null;
      }

      const persist = async (writer: typeof database) => {
        if (input.status !== undefined) {
          const moved = await setAutomationStatus(writer, {
            id: input.id,
            from: existing.status,
            to: input.status,
            set: updates,
          });
          if (moved.length === 0) {
            throw new TRPCError({
              code: "CONFLICT",
              message: automationStatusConflict(existing.status),
            });
          }
        } else {
          await writer
            .update(automations)
            .set(updates)
            .where(eq(automations.id, input.id));
        }
      };
      // The `starter` rows follow the flow (`syncPlaybookRunStarters`), in
      // the same transaction as the flow's write: the automation row's lock
      // orders two concurrent saves, so the rows end as the last flow says.
      // Every flow change takes the transaction: `existing` was read without
      // a lock, so "neither flow starts a playbook" can be stale, and the
      // sync's by-table delete must still run.
      if (updates.flowDefinition !== undefined) {
        await database.transaction(async (tx) => {
          await persist(tx as unknown as typeof database);
          await syncPlaybookRunStarters(
            tx,
            input.id,
            updates.flowDefinition,
            existing.flowDefinition
          );
        });
      } else {
        await persist(database);
      }
      // A cron slot is a Wait: an edited schedule moves it (a status move
      // re-syncs it in its own door).
      if (triggerChanged) {
        await syncScheduleWaits(database, input.id);
      }
      // The owner saving the flow stands behind the playbooks it starts, as
      // they are now: re-approves one another member edited or moved
      // (`automation-playbook-pin.ts`).
      if (ownerWrites && updates.flowDefinition !== undefined) {
        await pinAutomationPlaybooks(
          database,
          input.id,
          playbookRefsStartedBy(updates.flowDefinition),
          existing.workspaceId
        );
      }

      return {
        status: "updated",
        message: `Automation updated${
          input.triggerType !== undefined || input.triggerConfig !== undefined
            ? unfilteredWebhookNote(
                input.triggerType ?? existing.triggerType,
                (input.triggerConfig ??
                  existing.triggerConfig ??
                  {}) as unknown as Record<string, unknown>
              )
            : ""
        }`,
      };
    }),

  // ── Delete automation ───────────────────────────────────────────────────────

  delete: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "automations", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();

      const existing = await database.query.automations.findFirst({
        where: eq(automations.id, input.id),
        columns: {
          id: true,
          workspaceId: true,
          createdBy: true,
          flowDefinition: true,
        },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
        ownerId: existing.createdBy,
      });
      await assertKeyMayWrite({
        subjectType: "automation",
        action: "delete",
        workspaceId: existing.workspaceId,
      });
      const proposed = await gateAgentAutomationChange(ctx, existing, "delete");
      if (proposed) return proposed;

      // No FK on the soft link: its `starter` rows go with it (other roles'
      // rows are their writers', unchanged), in the same transaction so a
      // concurrent save cannot leave one behind.
      await database.transaction(async (tx) => {
        await tx.delete(automations).where(eq(automations.id, input.id));
        await syncPlaybookRunStarters(
          tx,
          input.id,
          null,
          existing.flowDefinition
        );
      });

      return { status: "deleted" };
    }),

  // ── Archive ─────────────────────────────────────────────────────────────────

  archive: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();

      const existing = await database.query.automations.findFirst({
        where: eq(automations.id, input.id),
        columns: {
          id: true,
          status: true,
          workspaceId: true,
          createdBy: true,
          agentUserId: true,
        },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
        ownerId: existing.createdBy,
      });
      await assertKeyMayWrite({
        subjectType: "automation",
        action: "archive",
        workspaceId: existing.workspaceId,
      });
      if (existing.status === "archived") {
        return { status: "already_archived" as const };
      }
      // An agent's own never-run automation archives at once (W-B3); every
      // other agent archive goes through the gate, where "archive" is the
      // destructive floor (rung 2.5): it proposes.
      const agentUserId = await actingAgentUserId(ctx);
      const direct =
        agentUserId !== undefined &&
        agentArchivesDirectly({
          actorAgentUserId: existing.agentUserId,
          agentUserId,
          runs: (await loadRunCounts([existing.id])).get(existing.id) ?? 0,
        });
      if (!direct) {
        const proposed = await gateAgentAutomationChange(
          ctx,
          existing,
          "archive"
        );
        if (proposed) return proposed;
      }

      const archived = await setAutomationStatus(database, {
        id: input.id,
        from: existing.status,
        to: "archived",
        set: { nextRunAt: null },
      });
      if (archived.length === 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message: automationStatusConflict(existing.status),
        });
      }

      return {
        status: "archived" as const,
        // The way back: a person switches it on again (`automation.activate`).
        previousStatus: existing.status,
      };
    }),

  // ── Activate / Pause ───────────────────────────────────────────────────────

  activate: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();
      await assertKeyMayActAsFlowOwner(ctx);

      const existing = await database.query.automations.findFirst({
        where: eq(automations.id, input.id),
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
        ownerId: existing.createdBy,
      });
      await assertOwnerChangesAutomation(
        database,
        ctx.userId,
        existing.createdBy,
        { status: "active" }
      );
      await assertKeyMayWrite({
        subjectType: "automation",
        action: "activate",
        workspaceId: existing.workspaceId,
      });
      if (existing.status === "active") {
        return { status: "already_active" };
      }
      // An agent switching it on proposes; a person activates directly.
      const proposed = await proposeAgentActivation(ctx.userId, existing);
      if (proposed) return proposed;

      const nextRunAt =
        existing.triggerType === "cron"
          ? nextCronRunAtFor(existing.triggerConfig, new Date())
          : null;

      // Switching it on approves no flow (0466, security review B): an
      // activation card shows the switch, not the flow an agent may have
      // changed. A person approves a flow by saving it, or by approving the
      // agent's create or flow edit.
      const activated = await setAutomationStatus(database, {
        id: input.id,
        from: existing.status,
        to: "active",
        set: {
          errorMessage: null,
          ...(nextRunAt ? { nextRunAt } : {}),
        },
      });
      if (activated.length === 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `This automation is no longer ${existing.status}; read it again. Nothing was changed.`,
        });
      }

      return { status: "activated", nextRunAt: nextRunAt?.toISOString() };
    }),

  pause: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();

      const existing = await database.query.automations.findFirst({
        where: eq(automations.id, input.id),
        columns: {
          id: true,
          status: true,
          workspaceId: true,
          createdBy: true,
        },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
        ownerId: existing.createdBy,
      });
      // Pausing is DE-ESCALATION: stopping a misbehaving automation never
      // waits for review. The key's grant still bounds it; resuming goes
      // through automation.activate, which proposes for an agent.
      await assertKeyMayWrite({
        subjectType: "automation",
        action: "update",
        workspaceId: existing.workspaceId,
        stopsOnly: true,
      });

      const paused = await setAutomationStatus(database, {
        id: input.id,
        from: existing.status,
        to: "paused",
      });
      if (paused.length === 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message: automationStatusConflict(existing.status),
        });
      }

      return { status: "paused" };
    }),

  // ── Move ────────────────────────────────────────────────────────────────────

  /**
   * Move an automation into another space: the one move door
   * (`moveObjectDoor` → `moveToSpace`), shared with Hub REST
   * `POST /automations/:id/move` and MCP `synap_move_entities automationIds`.
   * Refused, naming each, when its webhook source or trigger scope is not in
   * that space; an agent proposes; `warnings` says what lapsed.
   */
  move: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid(),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Dynamic: the doors module imports routers that import this one.
      const { moveObjectDoor } =
        await import("../services/workspace-ops-doors.js");
      return moveObjectDoor(
        {
          userId: ctx.userId,
          scopes: [],
          agentUserId: (await actingAgentUserId(ctx)) ?? null,
        },
        {
          objectType: "automation",
          objectId: input.id,
          workspaceId: input.workspaceId,
          ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        }
      );
    }),

  // ── Runs: list ──────────────────────────────────────────────────────────────

  listRuns: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid().nullable().optional(),
        automationId: z.string().uuid(),
        limit: z.number().min(1).max(100).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const database = await getDb();

      // Verify the automation is visible to this caller (membership-gated via
      // the access layer) BEFORE returning its run history.
      const automation = await scopedDb(AccessContext.from(ctx)).findFirst<{
        id: string;
      }>(automations, {
        where: and(
          eq(automations.id, input.automationId),
          input.workspaceId
            ? or(
                isNull(automations.workspaceId),
                eq(automations.workspaceId, input.workspaceId)
              )
            : undefined
        ),
        columns: { id: true },
      });
      if (!automation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }

      const rows = await database
        .select(listedRunColumns())
        .from(automationRuns)
        .where(eq(automationRuns.automationId, input.automationId))
        .orderBy(desc(automationRuns.startedAt))
        .limit(input.limit ?? 20);

      return {
        runs: rows.map((r) => ({
          ...r,
          errorMessage: listedError(r.errorMessage),
        })),
      };
    }),

  // ── Runs: get with step runs ────────────────────────────────────────────────

  getRun: protectedProcedure
    .input(
      z.object({
        runId: z.string().uuid(),
        workspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const access = AccessContext.from(ctx);
      const seen = await scopedDb(access).findFirst<{ id: string }>(
        automationRuns,
        {
          columns: { id: true },
          where: and(
            eq(automationRuns.id, input.runId),
            input.workspaceId
              ? or(
                  isNull(automationRuns.workspaceId),
                  eq(automationRuns.workspaceId, input.workspaceId)
                )
              : undefined
          ),
        }
      );
      const read = seen && (await readRunContent(access, seen.id));
      if (!read) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Run not found",
        });
      }

      return read;
    }),

  // ── AI: Diagnose run ────────────────────────────────────────────────────────

  diagnoseRun: protectedProcedure
    .input(
      z.object({
        automationName: z.string(),
        flowDefinition: z.record(z.string(), z.unknown()),
        run: z.object({
          id: z.string(),
          status: z.string(),
          startedAt: z.string(),
          finishedAt: z.string().optional(),
          errorMessage: z.string().optional(),
        }),
        steps: z.array(
          z.object({
            nodeId: z.string(),
            nodeType: z.string(),
            status: z.string(),
            resolvedInputs: z.record(z.string(), z.unknown()).optional(),
            output: z.record(z.string(), z.unknown()).optional(),
            errorMessage: z.string().optional(),
          })
        ),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Canonical IS credential resolution (decrypted DB key), not stale env.
      const { endpoint: isUrl, apiKey: isApiKey } =
        await getDefaultActiveService();

      const response = await fetch(`${isUrl}/api/automations/diagnose-run`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": isApiKey,
        },
        body: JSON.stringify({
          workspaceId: ctx.workspaceId ?? null,
          userId: ctx.userId,
          ...input,
          // The pod's LIVE menus. Without them the IS prompted the model from a
          // frozen list baked into its source, which had drifted from this
          // repo two ways (four unstorable trigger types; a worked example in
          // the documentation event form no emitter produces). Reusing the two
          // procedures rather than re-deriving keeps the AI door and the human
          // pickers on ONE catalog — including their scoping and their floors
          // (`isFireableTriggerPattern`, `userVisibleWhere`,
          // `projectRunnableActions`).
          catalog: await (async () => {
            const access = AccessContext.from(ctx);
            const scope: RuleScope = ctx.workspaceId
              ? { workspaceId: ctx.workspaceId }
              : {};
            const [triggerEvents, actions] = await Promise.all([
              resolveAvailableTriggerEvents(access, scope),
              resolveAvailableActions(access, scope),
            ]);
            return { triggerEvents, actions };
          })(),
        }),
      });

      if (!response.ok) {
        // 422 = the IS generated a flow referencing triggers or actions THIS
        // pod cannot run, checked against the catalog sent above. Surface the
        // reasons: collapsing it into "IS call failed" hides the one thing the
        // user can act on, and this door's failure mode used to be worse than
        // opaque — an unstorable flow returned as a success.
        const detail =
          response.status === 422
            ? await response
                .json()
                .then((b: unknown) =>
                  Array.isArray((b as { problems?: unknown }).problems)
                    ? (b as { problems: string[] }).problems.join(" ")
                    : ""
                )
                .catch(() => "")
            : "";
        throw new TRPCError({
          code:
            response.status === 422 ? "BAD_REQUEST" : "INTERNAL_SERVER_ERROR",
          message: detail
            ? `Generated flow references unavailable triggers or actions. ${detail}`
            : "IS call failed",
        });
      }

      return response.json() as Promise<{
        explanation: string;
        suggestions: string[];
      }>;
    }),

  // ── AI: Generate flow ───────────────────────────────────────────────────────

  /**
   * @deprecated for a person's or an agent's words: the text→automation door
   * is `skills.parseRule` (Hub `POST /rules/parse`), which answers a sentence
   * that reads back, names what it could not resolve, and is compiled against
   * the runtime before anything is saved (plan f051d7d0, "one text-to-flow
   * path"). Its only caller is the retired Studio app. What it returns is now
   * held to the SAME node contract the create and update doors enforce, so it
   * can never hand back steps those doors would refuse.
   */
  generateFlow: protectedProcedure
    .input(
      z.object({
        prompt: z.string().min(1).max(2000),
        existingFlow: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Canonical IS credential resolution (decrypted DB key), not stale env.
      const { endpoint: isUrl, apiKey: isApiKey } =
        await getDefaultActiveService();

      const response = await fetch(`${isUrl}/api/automations/generate-flow`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": isApiKey,
        },
        body: JSON.stringify({
          workspaceId: ctx.workspaceId ?? null,
          userId: ctx.userId,
          ...input,
        }),
      });

      if (!response.ok) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "IS call failed",
        });
      }

      const generated = (await response.json()) as {
        flowDefinition: { nodes: unknown[]; edges: unknown[] };
        name: string;
        explanation: string;
      };
      // The executor's own node contract, as `automations.create` / `.update`
      // run it: a generated flow that would be refused there is refused here,
      // not handed to an editor as if it could run.
      const flow: unknown = generated?.flowDefinition;
      const flowError = !flow
        ? "no steps were generated"
        : (flowValidationErrorMessage(flow) ?? unfilteredAiFanoutError(flow));
      if (flowError) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The generated steps cannot run: ${flowError}`,
        });
      }
      return generated;
    }),

  // ── Manual trigger ──────────────────────────────────────────────────────────

  trigger: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().nullable().optional(),
        /** Durable entity lens for this run (separate from arbitrary payload). */
        subjectEntityId: z.string().uuid().optional(),
        /** Optional payload to inject as trigger.payload in the execution context */
        payload: z.record(z.string(), z.unknown()).optional(),
        /** Explicit agent user ID when an AI agent asks for the run (governed). */
        agentUserId: z.string().uuid().optional(),
        /** AI reasoning surfaced on the proposal card. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();
      const { getBoss } = await import("@synap/jobs");
      const { rootRunCause, startAutomationRun } =
        await import("@synap/jobs/utils/automation-start.js");

      const existing = await database.query.automations.findFirst({
        where: eq(automations.id, input.id),
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Automation not found",
        });
      }
      if (input.workspaceId && input.workspaceId !== existing.workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "workspaceId does not match the automation workspace.",
        });
      }
      // Gate on the row's real workspace — triggering is cross-workspace
      // CODE EXECUTION, so this guard is critical.
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
        ownerId: existing.createdBy,
      });
      // An explicit manual trigger bypasses the normal trigger config, so a
      // DRAFT is test-runnable on demand (e.g. run a draft cron once before
      // activating it). Only paused/error block a non-manual-type automation —
      // those states signal "do not run".
      const runnableStatus =
        existing.status === "active" || existing.status === "draft";
      if (!runnableStatus && existing.triggerType !== "manual") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Cannot trigger automation with status="${existing.status}". Activate it, or use a manual trigger type.`,
        });
      }
      // Governance membrane for the AGENT caller. Triggering runs the whole
      // flow — including `webhook` and `command` nodes — so this is CODE
      // EXECUTION, strictly wider than `run_command`, which IS gated
      // (hub-protocol/rest/commands.ts `POST /commands/execute`). `automation`
      // + `execute` mirrors that door's `{command, execute}` pair and reuses an
      // already-inventoried verb (`requiredPermissionFor("execute") = "write"`).
      // `automation.execute` is NOT in DEFAULT_AUTO_APPROVE, so an agent run
      // routes to a proposal.
      //
      // Operator-initiated triggers are DIRECT, exactly like the create door:
      // gate only `if (agentUserId)`. Hub-protocol calls are all branded
      // source:"intelligence", so gating on source would send an operator's own
      // UI/CLI "run now" to a proposal. RBAC for the operator path is unchanged
      // (assertWorkspaceWrite above); the agent path additionally runs the gate,
      // which owns the agent's own RBAC + propose/execute decision.
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      await assertKeyMayActAsFlowOwner({ ...ctx, agentUserId });
      await assertKeyMayWrite({
        subjectType: "automation",
        action: "execute",
        workspaceId: existing.workspaceId ?? null,
      });

      // ── An AGENT may not run a lapsed rule's behaviour, even by proposal ──
      // The matcher and the cron scheduler already refuse to FIRE an expired
      // rule's automation. This is the third firing path: an agent asking for a
      // run on demand. Without this the two autonomous doors are shut and the
      // agent-initiated one is open, which is the wrong door to leave open —
      // expiry exists precisely because a standing permission granted to an
      // agent goes stale.
      //
      // The gate below would route this to a proposal rather than execute it,
      // so nothing runs unreviewed. But the proposal card carries no expiry
      // signal, so a human would be approving "run this automation" with no way
      // to see that the rule behind it lapsed — consent without the fact that
      // matters. Refusing here is honest; approving blind is not.
      //
      // A HUMAN's own explicit "run now" is deliberately still allowed: they
      // can see the rule is expired, and it is their standing permission to
      // spend. `skills.renewRule` is the durable answer, and the message says so.
      if (agentUserId) {
        const ruleId = (
          existing.metadata as Record<string, unknown> | null | undefined
        )?.["ruleId"];
        if (typeof ruleId === "string" && ruleId.length > 0) {
          const { readRuleMetadata } =
            await import("../services/rules/index.js");
          const { isRuleExpired } = await import("../services/rules/expiry.js");
          const ruleRow = await database.query.skills.findFirst({
            where: eq(skills.id, ruleId),
            columns: { metadata: true },
          });
          const ruleMeta = readRuleMetadata(
            ruleRow?.metadata as Record<string, unknown> | null
          );
          // Absent is NOT expired — a rule row that is gone, or one with no
          // review date, leaves the automation runnable exactly as before.
          if (ruleMeta && isRuleExpired(ruleMeta.expiresAt)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "This automation belongs to a rule whose review date has passed, so an agent cannot run it. Renew the rule to put it back in effect.",
            });
          }
        }
      }

      // A hand-started run works as the owner: a flow that uses the owner's
      // accounts is started only by them (`assertMayStartAutomation`), and
      // its input is the owner's to give (`assertRunInputAllowed`), except
      // what a server door composed itself (`ctx.runInputFromDoor`).
      await assertMayStartAutomation(database, ctx.userId, existing);
      await assertRunInputAllowed(
        database,
        ctx.userId,
        existing.createdBy,
        { subjectEntityId: input.subjectEntityId, payload: input.payload },
        ctx.runInputFromDoor
      );

      if (agentUserId) {
        const perm = await checkPermissionOrPropose({
          userId: ctx.userId!,
          agentUserId,
          workspaceId: existing.workspaceId ?? null,
          subjectType: "automation",
          action: "execute",
          source: "intelligence",
          data: {
            automationId: existing.id,
            name: existing.name,
            triggerType: existing.triggerType,
            payload: input.payload,
            subjectEntityId: input.subjectEntityId,
          },
          reasoning: input.reasoning,
        });
        if ("denied" in perm && perm.denied) {
          throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
        }
        if ("proposalId" in perm) {
          return {
            status: "proposed" as const,
            runId: null as string | null,
            proposalId: perm.proposalId as string | null,
            message: `Running "${existing.name}" proposed for review`,
          };
        }
      }

      // Older generic action renderers send the entity in payload. Accept that
      // compatibility shape via the shared subject door (which enforces the
      // UUID-only rule every run-creating path shares); callers can use the
      // explicit input for new integrations.
      const subjectEntityId =
        input.subjectEntityId ?? subjectEntityIdFromPayload(input.payload);

      const [run] = await database
        .insert(automationRuns)
        .values({
          automationId: existing.id,
          workspaceId: existing.workspaceId,
          subjectEntityId,
          triggeredBy: ctx.userId!,
          triggerPayload: {
            type: "manual",
            timestamp: new Date().toISOString(),
            ...(input.payload ?? {}),
            // Last: whatever was typed, who started it stays on the start.
            triggeredBy: ctx.userId!,
          },
          status: "running",
        })
        .returning({ id: automationRuns.id });

      // Through the one starter: a person's "run now" roots its own chain.
      await startAutomationRun(getBoss(), {
        runId: run.id,
        automationId: existing.id,
        workspaceId: existing.workspaceId,
        cause: rootRunCause(run.id, existing.id),
        // An agent asked for this run (its own rules let the request
        // through): the run stays under the automation's agent's rules
        // even when a person approved its steps (`resolveAutomationPrincipal`).
        ...(agentUserId
          ? { runContext: { requestedByAgentUserId: agentUserId } }
          : {}),
      });

      // The run's focus session is opened by the WORKER (`automation-execute`,
      // pg-boss), after this reply: there is no session id to return without
      // racing it, and a pre-opened one would skip the executor's channel and
      // precondition rules. The honest handle is `runId`: the caller reads
      // `runs.get({ flowType: "automation", id: runId }).sessionId`, null until
      // the worker has opened the session (and for a run that never does).
      return {
        status: "triggered" as const,
        runId: run.id as string | null,
        proposalId: null as string | null,
      };
    }),
});
