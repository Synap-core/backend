/**
 * Skills Router
 *
 * Synchronous CRUD operations for user-created skills.
 * Direct DB operations with inline permission checks.
 * Skills are stored in the backend, executed in the Intelligence Service.
 */

import {
  FILED_FOR_A_POD_ADMIN,
  POD_WIDE_RULE_CHANGED_BY_A_POD_ADMIN,
  isServedAsARule,
  podWideRuleChangeNeedsAPodAdmin,
} from "../services/rules/pod-wide.js";
import { countARun } from "../services/skills/count-a-run.js";
import {
  changedMeanwhile,
  lockAsJudged,
  sameJson,
  SkillChangedMeanwhile,
  WHAT_AN_EDIT_JUDGES,
} from "../services/skills/judged-write.js";
import { FOR_POD_ADMIN_KEY } from "../services/proposals/pod-wide-change.js";
import { doorMeta } from "../access/door-rule.js";
import { toolForReader } from "../services/capabilities/shared-key-waits.js";
import { proofCheckedByApproval } from "../utils/presence-input.js";
import {
  bornOnUnlessUnproved,
  personSkillBornOn,
} from "../services/presence/skill-birth.js";
import {
  presenceProofSchema,
  type PresenceProof,
} from "@synap-core/types/presence";
import { z } from "zod";
import { router, protectedProcedure } from "../trpc.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  or,
  desc,
  inArray,
  getActingAgentUserId,
  ownerAndActor,
  personOfOwner,
  readPodInternalDefault,
  setSkillVersionContext,
  userVisibleWhere,
  type OwnerAndActor,
  type SQL,
} from "@synap/database";
import { skills, tools } from "@synap/database/schema";
import { liveSourceVerbColumn } from "../services/event-sync/live-verbs.js";
import type { ProviderVerbSpec, SkillInputMap } from "@synap/database/schema";
import { OFFER_SHAPES, OFFER_TEXT_MAX } from "@synap-core/types/verb-offer";
import type { CapabilityEnableOffer } from "../services/capabilities/propose-capability-enable.js";
import {
  getLinksFor,
  createLinks,
  deleteLink,
} from "../services/links/links-service.js";
import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import { requireUserId } from "../utils/user-scoped.js";
import { visibleSkillsWhere } from "../services/skills/visibility.js";
import {
  assertMayChangeSkill,
  defaultSkillScope,
  holdsSkillAuthority,
  POD_SKILL_PUBLISH_MESSAGE,
} from "../services/skills/skill-write-authority.js";
import { alwaysSkillBudgetWarningsOnEdit } from "../services/skills/template-skills.js";
import { ruleNotExpiredWhere } from "../services/rules/expiry.js";
import { everyTurnSkillFits } from "@synap-core/types/space-brief";
import { ruleSentenceSchema } from "../services/rules/sentence-schema.js";
import {
  ruleEditFieldsSchema,
  ruleEditToGovernedInput,
} from "../services/rules/update-input.js";
import { aiRateLimitMiddleware } from "../middleware/ai-rate-limit.js";
import { safePublicFetch } from "@synap/shared-utils";
import {
  checkPermissionOrPropose,
  createPendingProposal,
} from "../utils/permission-check.js";
import { gateCapabilityExecution } from "../services/capabilities/gate-capability-execution.js";
import {
  APPROVED_VERSION_IN_USE_NOTE,
  SKILL_EDIT_APPROVAL_AUTHORITY_MESSAGE,
  agentEditHold,
  isPersonApprovedSkillEdit,
  skillEditNeedsApproval,
} from "../services/skills/skill-edit-approval.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../services/proposals/proposal-class.js";
import {
  assertUnchangedSinceBase,
  editBaseOf,
  type EditBase,
} from "../services/proposals/edit-base.js";
import { parseBoxDeclaration } from "../services/box-runs/box-spec.js";
import { noteBuiltInRemoved } from "../services/capabilities/built-in-tools-seeded.js";
import { declaredReadOnly } from "../services/capabilities/capability-drift.js";
import {
  checkPodFilesAtAsk,
  requiredToolIdsOf,
} from "../services/capabilities/file-parameters.js";
import { reviewedKeysFor } from "../connectors/external-dispatch.js";
import { describeParameterRepair } from "../services/capabilities/validate-verb-parameters.js";
import { isQueuedBoxRunResult } from "../services/box-runs/box-runs.js";
import { auditLog } from "../utils/audit-log.js";
import {
  readSkillOpening,
  type SkillOpening,
} from "../services/capabilities/skill-opened-record.js";
import { undoSkillOpening } from "../services/capabilities/open-skill-everywhere.js";
import { assertHumanSession } from "../services/sharing/share-service.js";
import { shareActorFromCtx } from "./shares.js";
import { setSkillApproved } from "../services/capabilities/set-skill-approved.js";
import {
  leaveGuidesOff,
  listGuidesOff,
  withoutCameWith,
} from "../services/capabilities/guides-left-off.js";
import { skillBornApproved } from "../services/capabilities/skill-born-approved.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { randomUUID } from "crypto";
import { parseSkillMd } from "../skills/skill-md-parser.js";
import { parseSkillToml } from "../skills/skill-toml-parser.js";
import { checkSkillCode } from "@synap-core/types/skill-code";
import { RULE_STRENGTHS } from "@synap-core/types/skill-rule";
import {
  SKILL_SLUG_PATTERN,
  SKILL_SLUG_PATTERN_MESSAGE,
  SKILL_SLUG_SYSTEM_MESSAGE,
} from "../services/skills/skill-authoring.js";

/**
 * Save-time code check for code skills (B1). THE rule is `checkSkillCode`
 * (`@synap-core/types/skill-code`), shared with the catalog validator so a
 * skill the pod would refuse never ships in the catalog. The names below are
 * re-exported for this router's callers and tripwires.
 */
export {
  SKILL_RUNTIME_VERSION,
  SKILL_RUNTIME_ALLOWED_GLOBALS,
  scanSkillGlobals,
} from "@synap-core/types/skill-code";

/**
 * The B1 save-time scan for a skill of `kind` — the one rule every write door
 * applies. Only a CODE skill's `code` is JavaScript; an instruction skill keeps
 * its markdown body there (every catalog instruction skill does), so parsing it
 * as JavaScript refused every capability that ships one.
 */
export function assertSkillCodeAllowed(
  kind: string | null | undefined,
  code: string | undefined | null,
  /**
   * A `box` skill's code is a Python or Node script that runs on the person's
   * computer, never in the isolate: the isolate's globals do not apply.
   */
  executionMode?: string | null
): void {
  if (kind !== "code" || executionMode === "box") return;
  assertSkillGlobalsAllowed(code);
}

/**
 * "Read-only" makes every approved run automatic at the gate. A script with
 * packages and network has no such meaning, so a box skill never carries it:
 * each agent run of it is reviewed.
 */
export function assertBoxNotReadOnly(
  metadata: Record<string, unknown> | null | undefined
): void {
  if (declaredReadOnly(metadata) === true) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A box skill cannot be read-only: a script with packages and network is reviewed on every agent run. Remove readOnly.",
    });
  }
}

/**
 * The ONE box rule for a skill write (0356): a `box` skill is a code skill
 * with a valid `metadata.box` declaration and no `readOnly`. Returns the
 * metadata bag to store (the declaration normalised by `parseBoxDeclaration`),
 * or throws in words. A non-box write passes its metadata through untouched.
 */
export function boxSkillMetadata(input: {
  executionMode: string | undefined;
  kind: string;
  metadata: Record<string, unknown> | undefined;
}): Record<string, unknown> | undefined {
  if (input.executionMode !== "box") return input.metadata;
  if (input.kind !== "code") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A box skill is a script: send its code.",
    });
  }
  assertBoxNotReadOnly(input.metadata);
  const parsed = parseBoxDeclaration(input.metadata?.box);
  if (!parsed.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: parsed.error });
  }
  return { ...(input.metadata ?? {}), box: parsed.box };
}

/**
 * The kind a skill UPDATE writes — ONE value, read by both the B1 scan and the
 * UPDATE, so a skill is never written as `code` while scanned as something
 * else. An explicit `kind` wins. Otherwise the skill KEEPS its kind: editing a
 * catalog instruction skill's markdown `code` never turns it into a code skill
 * (it did, before 2026-10-22). One exception: a code skill whose `code` is
 * emptied can no longer run, and becomes doc-only (`instruction`).
 */
export function skillKindAfterUpdate(
  patch: { kind?: string; code?: string },
  existingKind: string
): string {
  if (patch.kind !== undefined) return patch.kind;
  if (
    existingKind === "code" &&
    patch.code !== undefined &&
    !patch.code.trim()
  ) {
    return "instruction";
  }
  return existingKind;
}

/**
 * Throw a TRPCError with an actionable message if `code` references a global the
 * skill runtime does not provide. No-op for empty/whitespace code.
 */
export function assertSkillGlobalsAllowed(
  code: string | undefined | null
): void {
  const problem = checkSkillCode(code);
  if (problem) {
    throw new TRPCError({ code: "BAD_REQUEST", message: problem.message });
  }
}

/**
 * Execution-defining content rule — the SHARED definition, so this door and the
 * template applier (`create-from-definition.ts`) can never drift apart. Lives in
 * a leaf module because the applier cannot statically import this router.
 */
export {
  RE_APPROVAL_FIELDS,
  allowedHostsChanged,
  proposeOnlyLoosened,
  readOnlyWidened,
  skillExecFieldsChanged,
} from "../services/capabilities/skill-exec-fields.js";

/**
 * The tools among `toolIds` that `userId` can see — the ONE visibility check
 * for a declared `requires` scope: at filing (`skills.create`, as the author)
 * and again at approval (the `skill/create` replay, as the approver), so an id
 * that is gone or out of reach by then binds nothing.
 */
export async function visibleRequiredTools(
  userId: string,
  toolIds: readonly string[]
): Promise<Array<{ id: string; name: string }>> {
  if (toolIds.length === 0) return [];
  return db
    .select({ id: tools.id, name: tools.name })
    .from(tools)
    .where(
      and(
        inArray(tools.id, [...toolIds]),
        userVisibleWhere(tools.workspaceId, userId)
      )
    );
}

/**
 * A skill's `requires → tool` edges as the writer below sees them (it diffs
 * against exactly this set). Also read by the definition applier, so a
 * `requires` that ADDS a tool is told apart from a replay (review of #199, R2).
 */
export async function skillRequiresEdges(userId: string, skillId: string) {
  const edges = await getLinksFor(userId, "skill", skillId);
  return edges.filter((e) => e.linkType === "requires" && e.toType === "tool");
}

/**
 * Replace the set of tools a skill `requires` — the body of
 * `skills.setRequiredTools`, shared with the two doors that declare the set at
 * CREATE time: `skills.create`'s direct path and the `skill/create` approval
 * replay (ticket c5058d24). These edges are the scope a verb's decision covers
 * (`verbAct`, execute-capability.ts), so a code skill that declares its tools
 * is not gated a second time on its own `callProvider` calls. Diffs against
 * the existing edges: adds new, removes dropped. Idempotent.
 */
export async function replaceSkillRequiredTools(params: {
  userId: string;
  skill: { id: string; workspaceId: string | null };
  toolIds: readonly string[];
}): Promise<void> {
  const { userId, skill, toolIds } = params;
  const existing = await skillRequiresEdges(userId, skill.id);
  const existingIds = new Set(existing.map((e) => e.toId));
  const wanted = new Set(toolIds);

  // Remove edges no longer wanted.
  for (const e of existing) {
    if (!wanted.has(e.toId)) await deleteLink(e.id);
  }
  // Add new edges.
  const toAdd = toolIds.filter((id) => !existingIds.has(id));
  if (toAdd.length) {
    await createLinks(
      toAdd.map((toolId) => ({
        workspaceId: skill.workspaceId ?? null,
        fromType: "skill" as const,
        fromId: skill.id,
        toType: "tool" as const,
        toId: toolId,
        linkType: "requires" as const,
      }))
    );
  }
}

/**
 * True when `toolIds` declares a tool the skill does not `require` yet — the
 * scope its own provider calls skip a second review under grows.
 */
async function requiredToolsWidened(
  userId: string,
  skillId: string,
  toolIds: readonly string[]
): Promise<boolean> {
  const existing = new Set(
    (await skillRequiresEdges(userId, skillId)).map((e) => e.toId)
  );
  return toolIds.some((tid) => !existing.has(tid));
}

/**
 * The ONE governed persistence path for inserting a `skills` row. Shared by
 * every skill-creation door (`create`, `installFromUrl` here, and the Hub
 * Protocol `/agent-skills/import` door) so none of them can bypass the same
 * `checkPermissionOrPropose` gate `create` runs — no door hardcodes
 * `approved: true` on its own insert.
 *
 * Born-approved rule: `skillBornApproved` — an `instruction` skill installed
 * by a trusted human (no `agentUserId`). Anything executable, or anything an
 * agent authored, is born UNAPPROVED and needs a person's OK before it runs or
 * loads as an agent tool: approving its `skill/create` proposal (the executor
 * turns it on), or `setApproved` when no person reviewed the create.
 */
export type InsertSkillGovernedInput = typeof skills.$inferInsert & {
  agentUserId?: string;
  /**
   * A person's proof of presence for `skill:new:<name>` (W3 slice 3): a skill
   * a person's door would create ON is born on only with it, or in `report`
   * mode (`personSkillBornOn`).
   */
  presence?: PresenceProof | null;
  /**
   * The skill's AUTHOR, when this door runs as someone else. A composite
   * proposal's skill step re-enters here with no `agentUserId` (the governance
   * decision was already made, so the gate must grant, not re-propose), but
   * the skill is the proposal agent's. The born-approved rule judges the
   * author and whether a person approved the proposal, never the door: an
   * agent's skill in a composite that auto-applied is born unapproved.
   * Ignored when `agentUserId` is set (the door then IS the author). Only the
   * composite's INSTRUCTION step passes it: an executable skill a person
   * approved is turned on by the `skill/create` executor through
   * `setSkillApproved`, the one enable door. Not `author`: that name is the
   * `skills.author` column (who wrote a package's skill), which this input
   * also carries.
   */
  skillAuthor?: { agentUserId: string | null; personApproved: boolean };
  /**
   * The id a `skill/create` proposal pre-minted and returned to its author
   * (`skills.create`'s `id`): the approval replay passes it back so the skill
   * lands under the id the author already holds (ticket 9d740153). Only the
   * executor sets it; no door's input schema carries it. Same contract as
   * `createFocusSession`'s `proposedSessionId`: a free id is used; the
   * caller's own skill already at that id is returned (a replay run twice);
   * anyone else's row there ⇒ a fresh id. `id` itself stays ignored.
   */
  adoptId?: string;
  /**
   * Who the row is stamped for when this door runs as someone else: an
   * approval replays as the approver, but the person it was filed for owns
   * the skill and the agent that wrote it is its actor. Stamping only: the
   * gate and the born-approved rule still read `userId` / `agentUserId`.
   */
  owner?: OwnerAndActor;
  /** Folded into the audit-log `data` for observability, e.g. "install_from_url". */
  auditSource: string;
};

export type InsertSkillGovernedResult =
  | {
      status: "installed";
      skill: typeof skills.$inferSelect;
      /**
       * An agent's skill no person reviewed, born off: the "turn this on?"
       * request filed for the person (`requestAgentSkillTurnOn`).
       */
      turnOnRequest?: CapabilityEnableOffer;
    }
  | { status: "proposed"; proposalId: string }
  | { status: "denied"; reason: string };

export async function insertSkillGoverned(
  input: InsertSkillGovernedInput
): Promise<InsertSkillGovernedResult> {
  const {
    agentUserId,
    skillAuthor,
    presence,
    auditSource,
    adoptId,
    owner: stampFor,
    id: _ignoredId,
    approved: _ignoredApproved,
    status: _ignoredStatus,
    metadata: sentMetadata,
    ...sent
  } = input;
  // A filed request holds whatever its author sent: never the pod's own mark.
  const values = { ...sent, metadata: withoutCameWith(sentMetadata) };
  let adoptedId: string | null = null;
  // A uuid only: comparing the uuid column to other text throws in Postgres.
  if (adoptId && z.string().uuid().safeParse(adoptId).success) {
    const [taken] = await db
      .select()
      .from(skills)
      .where(eq(skills.id, adoptId))
      .limit(1);
    if (taken?.userId === (stampFor?.ownerId ?? values.userId)) {
      return { status: "installed", skill: taken };
    }
    if (!taken) adoptedId = adoptId;
  }
  const skillId = adoptedId ?? randomUUID();

  // Save-time global-reference scan (B1) — the shared BACKSTOP for every door
  // that funnels through this governed insert (`installFromUrl`, the Hub
  // `/agent-skills/import` door, and any future caller). `create`/`update`
  // already scan earlier (before their own perm check + direct insert, which
  // do NOT call this function) — this is not a double-scan of the same code
  // path, it closes the gap for callers that construct a `kind: "code"` skill
  // without going through those two mutations.
  assertSkillCodeAllowed(values.kind, values.code, values.executionMode);

  // A pod-wide skill reaches every user's agents: publishing one needs the
  // approval authority (F6). The column default is "pod", so an absent scope
  // counts as pod-wide. Callers pick `defaultSkillScope` when they name none.
  if (
    (values.scope ?? "pod") === "pod" &&
    !(await holdsSkillAuthority(values.userId, {
      workspaceId: values.workspaceId,
      scope: "pod",
    }))
  ) {
    return { status: "denied", reason: POD_SKILL_PUBLISH_MESSAGE };
  }

  const perm = await checkPermissionOrPropose({
    userId: values.userId,
    agentUserId,
    workspaceId: values.workspaceId ?? undefined,
    subjectType: "skill",
    action: "create",
    // Widened (object-proposal manifest W1): carry the FULL insert values so an
    // approved proposal materializes a real skill (kind/code/body/scope/
    // providerSpec/…) via the SAME insertSkillGoverned door — not just a label.
    // `values` is exactly the skill insert shape; only the PROPOSED (pending)
    // row's stored data widens — the granted-path insert below reads `values`
    // and `skillId` unchanged, so the direct-create path is byte-identical.
    data: { id: skillId, ...values },
  });

  if ("denied" in perm && perm.denied) {
    return { status: "denied", reason: perm.reason };
  }
  if ("proposalId" in perm) {
    return { status: "proposed", proposalId: perm.proposalId };
  }

  const authorAgentUserId = agentUserId ?? skillAuthor?.agentUserId;
  const personApprovedProposal =
    !agentUserId && skillAuthor?.personApproved === true;
  const bornOn = skillBornApproved({
    kind: values.kind,
    code: values.code,
    providerSpec: values.providerSpec,
    agentUserId: authorAgentUserId,
    personApprovedProposal,
    executionMode: values.executionMode,
    metadata: values.metadata,
    // No door through here declares `requires` tools (the `skill/create`
    // executor writes them after, and re-decides with them).
    requiredTools: [],
    // Rule 4 (the optimistic pod): read only for an agent's skill.
    podInternalDefaultOn: authorAgentUserId
      ? (await readPodInternalDefault(db)).enabled
      : false,
  });
  // A person's door creating a skill ON: only with a proof (or report mode).
  const approved =
    bornOn && !authorAgentUserId && !personApprovedProposal
      ? await personSkillBornOn({
          userId: values.userId,
          name: values.name,
          proof: presence ?? null,
          door: auditSource ?? "insertSkillGoverned",
        })
      : bornOn;

  const owner =
    stampFor ?? (await ownerAndActor(db, values.userId, authorAgentUserId));
  // The row and its fact commit together (durable events W-d2).
  const { skill, owed } = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(skills)
      .values({
        ...values,
        id: skillId,
        userId: owner.ownerId,
        agentUserId: owner.agentUserId,
        status: "active",
        approved,
      })
      .returning();
    const owedFact = await oweEvent(tx, {
      subjectType: "skill",
      action: "create",
      subjectId: row.id,
      userId: values.userId,
      workspaceId: values.workspaceId ?? null,
      data: {},
      delivery: "full",
    });
    return { skill: row, owed: owedFact };
  });

  // The audit row IS the fact's one events row (same type, the owed id).
  await auditLog({
    subjectType: "skill",
    action: "create",
    phase: "completed",
    subjectId: skill.id,
    userId: values.userId,
    workspaceId: values.workspaceId ?? undefined,
    data: { name: values.name, kind: values.kind, source: auditSource },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);

  // Dynamic, like the other enable-request imports here: the proposer's module
  // graph stays out of this router's load.
  const { requestAgentSkillTurnOn } =
    await import("../services/capabilities/request-skill-turn-on.js");
  const turnOnRequest = await requestAgentSkillTurnOn({
    skill,
    authorAgentUserId,
    personReviewed: personApprovedProposal,
    userId: values.userId,
    workspaceId: values.workspaceId ?? null,
  });

  return {
    status: "installed",
    skill,
    ...(turnOnRequest ? { turnOnRequest } : {}),
  };
}

/**
 * Marks a `skills.create` caller context as THE capability-definition applier
 * (`create-from-definition.ts`) — the one writer of a verb's routing `intent`
 * and of a reader's `urlPatterns`. A Symbol: no HTTP body, header or JSON can
 * carry it, so a member's `skills.create` cannot claim to be the applier.
 */
export const SKILL_DEFINITION_APPLIER: unique symbol = Symbol(
  "skills.definitionApplier"
);

/** `skills.offer` as the applier hands it over (`projectVerbOffer`). */
const verbOfferSchema = z.object({
  text: z.string().min(1).max(OFFER_TEXT_MAX),
  input: z.string().min(1),
  accepts: z.enum(OFFER_SHAPES),
  source: z.string().nullable(),
});

/** Did the definition applier build this caller context? */
function isDefinitionApplier(ctx: unknown): boolean {
  return (
    typeof ctx === "object" &&
    ctx !== null &&
    (ctx as Record<symbol, unknown>)[SKILL_DEFINITION_APPLIER] === true
  );
}

/** "Every turn" is an instruction's delivery, and only for one that fits. */
function assertMayBeEveryTurn(
  kind: string,
  skill: { name: string; description?: string | null; body?: string | null }
): void {
  if (kind !== "instruction") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Only an instruction skill can be sent every turn.",
    });
  }
  if (!everyTurnSkillFits(skill)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This skill is too long to send every turn. Shorten it, or keep it loaded when it fits.",
    });
  }
}

/**
 * The base of a skill edit: the fingerprint of every column it writes and of
 * every metadata key it patches, as the skill stands when the edit is filed.
 */
function skillEditBase(
  existing: Record<string, unknown>,
  columnPatch: Record<string, unknown>,
  metadataPatch: Record<string, unknown> | undefined
): EditBase {
  const paths = [
    ...Object.keys(columnPatch).filter((k) => columnPatch[k] !== undefined),
    ...Object.keys(metadataPatch ?? {}).map((k) => `metadata.${k}`),
  ];
  return editBaseOf(existing, paths);
}

export const skillsRouter = router({
  /**
   * List skills for the current user
   */
  list: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().optional(),
          kind: z
            .enum(["instruction", "code", "declarative", "builtin"])
            .optional(),
          scope: z.enum(["pod", "user", "workspace"]).optional(),
          status: z.enum(["active", "inactive", "error", "all"]).optional(),
          /** When true, return only approved skills (the agent-tool loader uses this). */
          approved: z.boolean().optional(),
          /**
           * Every space the reader can see, not one (`visibleSkillsWhere` with `allSpaces`):
           * the pod-wide lens of a control-plane list. Without it and without
           * `workspaceId`, a space's skills are not listed. Wins over `workspaceId`.
           */
          allSpaces: z.boolean().optional(),
          /**
           * Also list expired rules: an owner-facing list keeps them, to renew
           * or delete them. Omitted (every agent read), they are out.
           */
          includeExpired: z.boolean().optional(),
          limit: z.number().min(1).max(100).default(50),
          offset: z.number().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const conditions: SQL[] = [];

      const includeExpired = input?.includeExpired === true;
      conditions.push(
        input?.allSpaces
          ? visibleSkillsWhere(userId, undefined, {
              allSpaces: true,
              includeExpired,
            })
          : visibleSkillsWhere(userId, input?.workspaceId, { includeExpired })
      );
      // An EXPIRED rule must stop acting. This is the read the IS
      // `dynamic-skill-loader` reaches through `/agent-skills/executable`, so
      // filtering here is what stops a lapsed standing intent from being
      // injected into the model's prompt. Vacuously true for every non-rule row
      // (no `metadata.rule` ⇒ NULL), so it narrows nothing else.
      // NOTE: deliberately NOT applied to `GET /api/hub/rules` — the owner must
      // still SEE an expired rule to renew or delete it. Expiry stops a rule
      // from ACTING, it does not hide it.
      if (!includeExpired) conditions.push(ruleNotExpiredWhere());

      if (input?.kind) {
        conditions.push(eq(skills.kind, input.kind));
      }

      if (input?.scope) {
        conditions.push(eq(skills.scope, input.scope));
      }

      if (input?.status && input.status !== "all") {
        conditions.push(eq(skills.status, input.status));
      }

      if (input?.approved !== undefined) {
        conditions.push(eq(skills.approved, input.approved));
      }

      const results = await ctx.db.query.skills.findMany({
        where: and(...conditions),
        orderBy: [desc(skills.createdAt)],
        limit: input?.limit || 50,
        offset: input?.offset || 0,
      });

      return { skills: results };
    }),

  /**
   * Get a single skill by ID
   */
  get: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        /** Required to resolve a workspace-scoped skill; omitted = pod + own only. */
        workspaceId: z.string().uuid().optional(),
        /** Resolve it in any space the reader can see (a page reached by id alone). */
        allSpaces: z.boolean().optional(),
        /** An owner-facing page opens an expired rule too, to renew it. */
        includeExpired: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const skill = await ctx.db.query.skills.findFirst({
        where: and(
          eq(skills.id, input.id),
          input.allSpaces
            ? visibleSkillsWhere(userId, undefined, {
                allSpaces: true,
                includeExpired: input.includeExpired === true,
              })
            : visibleSkillsWhere(userId, input.workspaceId, {
                includeExpired: input.includeExpired === true,
              })
        ),
      });

      if (!skill) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Skill not found",
        });
      }

      return { skill };
    }),

  // ── Rule Loop (NS1) ────────────────────────────────────────────────────
  // A RULE is a `skills` row (`category: "rule"`) whose `metadata.rule` blob
  // carries intent / scope / trust / lineage / divergence snapshot — see
  // `services/rules/index.ts` for why this is a composition and not a table.
  // These three doors live on the skills router for the same reason.

  /**
   * Governed rule create. Returns `{ status: "proposed" }` for a caller the
   * gate routes to review — that is the normal agent path, not an error; the
   * `rule/create` approve executor applies it.
   */
  createRule: protectedProcedure
    .input(
      z.object({
        intent: z.string().min(1),
        scope: z.object({
          kind: z.enum(["pod", "workspace", "user"]),
          workspaceId: z.string().uuid().optional(),
          /** Cross-cutting project lens — composes with the workspace lens. */
          projectId: z.string().uuid().optional(),
        }),
        /** ISO-8601 instant after which the rule stops applying. */
        expiresAt: z.string().datetime({ offset: true }).optional(),
        factSkillId: z.string().uuid().optional(),
        automationIds: z.array(z.string().uuid()).default([]),
        /**
         * The rule's structured WHEN/WHERE/THEN. Present ⇒ the door COMPILES it
         * into an automation or refuses the create naming the failing clause;
         * absent ⇒ a prose-only `fact` rule. Validated by
         * `ruleSentenceSchema` inside the door, which is bound to the shared
         * `RuleSentenceValue` at compile time — re-declaring the shape here
         * would be a second copy of the grammar.
         */
        sentence: ruleSentenceSchema.optional(),
        /**
         * Save the rule WITH ITS HOLES. The sentence is stored verbatim and
         * NOTHING is compiled — no automation row is created, so the rule
         * cannot fire because the artifact does not exist, not because a flag
         * says so. Activation goes through `updateRule({ draft: false })`,
         * which RECOMPILES and refuses by clause. See the `draft` note on
         * `RuleMetadata` for why a compiled-but-inactive draft would be unsafe
         * here in a way it is not in Zapier.
         */
        draft: z.boolean().default(false),
        /**
         * How hard the rule is meant: `guidance` (the default) or `must`.
         * Words only — the pod enforces neither (`@synap-core/types/skill-rule`).
         */
        strength: z.enum(RULE_STRENGTHS).optional(),
        /** WHY — shown to the reviewer when an agent's create is proposed. */
        reasoning: z.string().max(2000).optional(),
        /**
         * The FRAMED VIEW asking (frame contract 39: a command bar drawn by a
         * renderer cell makes a rule), as pod admin's frame host stamps it:
         * an IDENTITY, never a trust claim. Its trust is resolved below from
         * the pod's own rows (`resolveViewTrust`) and handed to the gate as
         * the issuer: a view that cannot be proven trusted proposes.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().max(200).optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { createRuleGoverned } =
        await import("../services/rules/create.js");
      const ruleWorkspaceId =
        input.scope.workspaceId ?? ctx.workspaceId ?? null;
      // A framed view's rule: its trust from the pod's own rows.
      const issuer = input.viewContext
        ? await (
            await import("../services/view-trust-service.js")
          ).resolveViewTrust(input.viewContext, userId, ruleWorkspaceId)
        : undefined;
      const result = await createRuleGoverned({
        userId,
        ...(ctx.agentUserId ? { agentUserId: ctx.agentUserId } : {}),
        ...(issuer ? { issuer } : {}),
        workspaceId: ruleWorkspaceId,
        intent: input.intent,
        scope: input.scope,
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
        ...(input.factSkillId ? { factSkillId: input.factSkillId } : {}),
        automationIds: input.automationIds,
        ...(input.sentence ? { sentence: input.sentence } : {}),
        ...(input.draft ? { draft: true } : {}),
        ...(input.strength ? { strength: input.strength } : {}),
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        auditSource: "rules.createRule",
      });
      // CONTRACT, deliberate and different from the Hub REST door (which maps
      // `denied` to 403 because HTTP has no other way to say it): this
      // procedure RETURNS the three-way verdict as a discriminated union and
      // does not throw on a refusal.
      //
      // A refusal here is a REVIEWED, actionable outcome — it names the failing
      // clause (WHEN / WHERE / THEN) and the reason, and the caller is expected
      // to show that to the author. `browser`'s `ruleDoor.ts` already renders
      // all three arms; throwing would collapse its refusal copy into a generic
      // error and lose the clause. The union's discriminant makes the arm hard
      // to ignore, which a thrown error would not.
      //
      // Pinned by `skills.createRule.contract.test.ts` — if this ever starts
      // throwing, that surface silently loses its refusal message.
      return result;
    }),

  /**
   * PARSE typed text into a rule sentence a composer shows as chips — NEVER
   * saves. Saving stays `createRule` (governed).
   *
   * Runs the SHARED matcher first (the one relay and the browser run on every
   * keystroke) and asks the intelligence service only for the halves it left
   * open, from the caller's OWN menus (`availableTriggerEvents` /
   * `availableActions` / kinds). The result is validated with
   * `compileRuleSentence` — the compiler `createRule` runs — and returns
   * `{ sentence, picks, unresolved, source, aiUnavailable?, warnings,
   * validation }`. An unreachable IS is `aiUnavailable: true` with the
   * matcher's reading, never an empty parse. See `services/rules/parse-text.ts`.
   *
   * Rate-limited per user on the shared AI bucket. Hub REST twin:
   * `POST /rules/parse`.
   */
  parseRule: protectedProcedure
    .use(aiRateLimitMiddleware)
    .input(
      z.object({
        text: z.string().trim().min(1).max(2000),
        /** The lens the rule is authored under — narrows the menus. */
        workspaceId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { parseRuleText, askIsParseRule, loadParseRuleVocabulary } =
        await import("../services/rules/parse-text.js");
      const { AccessContext } = await import("../access/context.js");
      const vocabulary = await loadParseRuleVocabulary({
        access: AccessContext.from(ctx),
        userId,
        workspaceId: input.workspaceId ?? ctx.workspaceId ?? null,
      });
      return parseRuleText(input.text, vocabulary, askIsParseRule);
    }),

  /**
   * DRY RUN a rule's behaviour against REAL history — "how many stored events
   * match this trigger?", answered BEFORE the rule exists.
   *
   * Named `dryRunRule` and mounted HERE, on the skills router, for the same
   * reason `createRule` / `listRules` are: a rule IS a `skills` row, and a
   * second router door for the same object is a fork. It is NOT
   * `governanceRules.dryRun`, which belongs to the authorization store and
   * answers a different question entirely (see `services/rules/dry-run.ts`).
   *
   * Returns a MATCH COUNT, never a firing count. `matchingEventCount` is the
   * number of persisted events the compiled trigger matches; it is not what
   * "would have fired", because the live path also applies cycle detection,
   * the chain ceiling, the exactly-once claim, the automation's status and the
   * governance floor on its THEN. For a rule that already exists,
   * `actualRunCount` reports REAL firings from `automation_runs` — a different
   * number answering a different question, deliberately kept separate.
   *
   * Compiles through the ONE compiler (`compileRuleSentence`, the same call
   * `createRuleGoverned` makes before the gate), so a sentence that dry-runs
   * is a sentence that will create, and a refusal names the same clause.
   */
  dryRunRule: protectedProcedure
    .input(
      z.object({
        /** The draft sentence — the SAME schema `createRule` accepts. */
        sentence: ruleSentenceSchema,
        /** How far back to replay. */
        windowDays: z.number().int().min(1).max(90).default(7),
        /** Narrows the caller's own events; can never widen the floor. */
        workspaceId: z.string().uuid().optional(),
        /**
         * An EXISTING rule to additionally report real firings for. Read under
         * `visibleSkillsWhere` — a rule the caller cannot see contributes no
         * automation ids, so the run count is simply absent.
         */
        ruleId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { compileRuleSentence } =
        await import("../services/rules/compile.js");
      const compiled = compileRuleSentence(input.sentence);
      if (!compiled.ok) {
        // Same contract as `createRule`: a refusal is a RETURNED verdict that
        // names the failing clause, not a thrown error that loses it.
        return {
          status: "denied" as const,
          reason: compiled.failure.reason,
          failure: compiled.failure,
        };
      }

      let automationIds: string[] = [];
      if (input.ruleId) {
        // The rule row is resolved under `visibleSkillsWhere` FIRST; only then
        // is its lineage read. `readRuleAutomationIds` is caller-gated, so a
        // rule the caller cannot see contributes no automation ids and the run
        // count is simply absent — unchanged from the JSONB read it replaces.
        const { readRuleAutomationIds } =
          await import("../services/rules/lineage.js");
        const row = await db.query.skills.findFirst({
          where: and(
            eq(skills.id, input.ruleId),
            eq(skills.category, "rule"),
            // OWNER-FACING: a replay the caller explicitly asked for. It reads
            // history and fires nothing, so expiry has nothing to enforce here
            // — and "what did this match before it lapsed?" is a fair question
            // to ask about a rule precisely because it lapsed.
            visibleSkillsWhere(userId, input.workspaceId, {
              includeExpired: true,
            })
          ),
          columns: { id: true },
        });
        // MEMBERSHIP comes from the `skill --activates--> automation` EDGE, not
        // from `metadata.rule.behaviours[].automationId`. The JSONB copy holds
        // only the divergence snapshot now.
        automationIds = row ? await readRuleAutomationIds(row.id) : [];
      }

      const { runRuleDryRun } = await import("../services/rules/dry-run.js");
      const { AccessContext } = await import("../access/context.js");
      const { scopedDb } = await import("../access/index.js");
      const { automationRuns } = await import("@synap/database");

      return runRuleDryRun({
        userId,
        triggerType: compiled.trigger.triggerType,
        triggerConfig: compiled.trigger.triggerConfig,
        windowDays: input.windowDays,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        automationIds,
        runVisibility: scopedDb(AccessContext.from(ctx)).predicate(
          automationRuns
        ),
      });
    }),

  /**
   * List rules under the caller's visibility floor — the SAME
   * `visibleSkillsWhere` predicate every other skills read uses (a rule is a
   * skill row, so it can never be more visible than a skill).
   *
   * `includeProposed` (default FALSE) additionally returns rules that exist
   * only as a PENDING proposal — no `skills` row yet. Default-off is
   * deliberate: a caller that reads this list to decide what is IN EFFECT must
   * keep getting only materialized rules. It is opt-in for the surfaces whose
   * job is to show what EXISTS (the CLI listing, an agent checking "did anyone
   * already ask for this?") — the read that stops a duplicate proposal.
   * Proposed rows are never merged silently: each carries
   * `status: "proposed"` + `proposalId`, and approved rows carry
   * `status: "active"`.
   */
  listRules: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().optional(),
          limit: z.number().min(1).max(100).default(50),
          offset: z.number().min(0).default(0),
          /** Also return rules that exist only as a pending proposal. */
          includeProposed: z.boolean().default(false),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { readRuleView, RULE_CATEGORY } =
        await import("../services/rules/index.js");
      const rows = await ctx.db.query.skills.findMany({
        where: and(
          eq(skills.category, RULE_CATEGORY),
          // OWNER-FACING: the rule inventory its owner manages. An expired rule
          // must stop ACTING, not disappear — it has to be visible to be
          // renewed or deleted, and the design organises this very list by
          // health (All / Active / Broken / Expiring), which cannot show an
          // "Expiring" group built from rows the query removed.
          visibleSkillsWhere(userId, input?.workspaceId, {
            includeExpired: true,
          })
        ),
        orderBy: [desc(skills.createdAt)],
        limit: input?.limit || 50,
        offset: input?.offset || 0,
      });
      // Membership comes from the EDGE, projected onto the list in ONE query.
      //
      // Without this the payload carried only the raw `rule` blob, and the CLI
      // counted behaviours off `rule.behaviours.length` while the browser asked
      // the backend, which reads the edge. Two doors, two stores, one question —
      // and they disagree exactly where the new `"unsnapshotted"` status was
      // introduced to name the anomaly: a rule with an edge but no snapshot read
      // 0 attached on the CLI and 1 in the browser, and the reverse for a
      // snapshot with no edge. The fix belongs here, not in a wider client read.
      const { readRuleHealthBulk } =
        await import("../services/rules/lineage.js");
      const health = await readRuleHealthBulk(
        rows.map((row: typeof skills.$inferSelect) => row.id)
      );
      const materialized = rows.flatMap((row: typeof skills.$inferSelect) => {
        // A PROSE rule (category 'rule', no `metadata.rule`) is listed too
        // (decision D1): its words are its body, and it has no automation, so
        // the health fields below read empty for it.
        const view = readRuleView(row);
        const rule = view?.rule;
        return view && rule
          ? [
              {
                id: row.id,
                name: row.name,
                approved: row.approved,
                workspaceId: row.workspaceId,
                createdAt: row.createdAt,
                rule,
                /** `loop` (the rule loop wrote it) or `prose` (a guideline skill). */
                form: view.form,
                /** `guidance` (the default) or `must` — words, never enforcement. */
                strength: view.strength,
                /**
                 * The rule's automations, from the `activates` edge — the
                 * membership store. Prefer this over `rule.behaviours`, which
                 * now holds only the divergence snapshot.
                 */
                automationIds: health.get(row.id)?.automationIds ?? [],
                /**
                 * Health, so a list can GROUP by it without N+1-ing per row.
                 * `behaviourStatus: "error"` is the honest "Broken" — this
                 * rule's behaviour is failing to run. It is NOT connection
                 * health; no producer for that exists, so a surface must not
                 * name a cause ("connection expired") nobody measured.
                 */
                behaviourStatus: health.get(row.id)?.worstStatus ?? null,
                lastRunAt: health.get(row.id)?.lastRunAt ?? null,
                /** Lifetime RUNS — never a match count. */
                runCount: health.get(row.id)?.runCount ?? 0,
                /**
                 * ⚠️ This was `"active" as const` — a LITERAL, for every
                 * materialized row. Every rule in the list therefore claimed to
                 * be active whatever it actually was, which is exactly the kind
                 * of projection that makes a new lifecycle state invisible the
                 * day it ships. A DRAFT rule has no automation at all and
                 * cannot fire; saying "active" about it is not a cosmetic slip,
                 * it is the list telling the owner the opposite of the truth.
                 */
                status: rule.draft ? ("draft" as const) : ("active" as const),
                proposalId: undefined as string | undefined,
              },
            ]
          : [];
      });
      if (!input?.includeProposed) return { rules: materialized };

      const { listPendingRuleProposals } =
        await import("../services/proposals/pending-rules.js");
      const proposed = await listPendingRuleProposals({
        userId,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        limit: input.limit || 50,
      });
      // Proposed FIRST: they are the ones awaiting a decision.
      return { rules: [...proposed, ...materialized] };
    }),

  /**
   * Get one rule, WITH divergence detection: for each behaviour the rule
   * produced, compare the flow hash the rule recorded at creation against the
   * automation's flow hash today. Detection only — nothing reconciles.
   */
  /**
   * Move (or clear) a rule's review date. The ONLY safe way to renew one.
   *
   * ── WHY A DEDICATED DOOR AND NOT `skills.update` ────────────────────────
   * `skills.update` accepts a `metadata` patch that is SHALLOW-merged onto the
   * row bag. `expiresAt` lives one level deeper, inside `metadata.rule`, so a
   * caller renewing through that door has to send the WHOLE `rule` object back
   * — and any field they omit is destroyed. Omitting `intent` erases the rule's
   * prose (it IS the fact an agent reads); omitting `behaviours` erases the
   * divergence snapshot. A renew path that silently corrupts the rule it renews
   * is worse than no path, because it looks like it works.
   *
   * This procedure reads the stored metadata, replaces exactly one field, and
   * writes the whole object back — so nothing can be dropped by omission.
   *
   * It is also the other half of expiry being enforced at all. The matcher and
   * the cron scheduler now stop an expired rule from firing, and the owner-
   * facing doors deliberately keep showing it (`includeExpired`) — both of
   * which are pointless if the owner has no way to act on what they can see.
   *
   * `expiresAt: null` CLEARS the date (the rule becomes permanent). That is a
   * different act from setting a date far in the future and is spelled
   * differently, so neither can be mistaken for the other.
   */
  renewRule: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().optional(),
        /** ISO-8601. `null` clears the expiry; absent is rejected, not guessed. */
        expiresAt: z.string().datetime({ offset: true }).nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const {
        readRuleMetadata,
        isProseRule,
        PROSE_RULE_EDIT_MESSAGE,
        RULE_CATEGORY,
        RULE_METADATA_KEY,
      } = await import("../services/rules/index.js");
      const { withRuleExpiry } = await import("../services/rules/expiry.js");

      const row = await ctx.db.query.skills.findFirst({
        where: and(
          eq(skills.id, input.id),
          eq(skills.category, RULE_CATEGORY),
          // OWNER-FACING, and load-bearing here above all: an EXPIRED rule is
          // the main thing anyone renews. Enforcing expiry on this read would
          // make the procedure unable to act on its own primary case.
          visibleSkillsWhere(userId, input.workspaceId, {
            includeExpired: true,
          })
        ),
      });
      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Rule not found" });
      }

      const metadata = readRuleMetadata(
        row.metadata as Record<string, unknown> | null
      );
      if (!metadata) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: isProseRule(row)
            ? PROSE_RULE_EDIT_MESSAGE
            : "This skill is categorised as a rule but carries no rule metadata, so there is no review date to move.",
        });
      }

      // One field changes; every other one is carried through. The "nothing
      // else changed" guarantee is asserted in `expiry.test.ts` against the
      // pure function, not through a mocked database here.
      const next = withRuleExpiry(metadata, input.expiresAt);

      // An agent moving an approved rule's review date later (or removing it)
      // asks a person, as `skills.update` does. The proposal IS that one-field
      // `skill/update`, so its approval replays there and nothing else moves.
      const actingAgentUserId =
        getActingAgentUserId() ?? ctx.agentUserId ?? undefined;
      // The gate below runs for an agent only: every key is held to its grant.
      await assertKeyMayWrite({
        subjectType: "skill",
        action: "update",
        workspaceId: row.workspaceId,
      });
      // A later review date, or none, keeps a rule for the whole pod in front
      // of every agent longer: a pod admin's to decide, asked for by anybody
      // else (its own person included). An earlier one only takes away.
      const lengthens =
        metadata.expiresAt !== undefined &&
        (next.expiresAt === undefined || next.expiresAt > metadata.expiresAt);
      const notAPodAdmin = await podWideRuleChangeNeedsAPodAdmin(row, userId);
      // Moving the date of another person's rule for the whole pod, even
      // earlier, is a pod admin's: only its own person takes one away.
      const ownRule =
        row.userId === userId ||
        (!!row.userId && (await personOfOwner(db, row.userId)) === userId);
      if (notAPodAdmin && !ownRule) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: POD_WIDE_RULE_CHANGED_BY_A_POD_ADMIN,
        });
      }
      if (lengthens && notAPodAdmin) {
        const patch = { [RULE_METADATA_KEY]: next };
        const asked = await checkPermissionOrPropose({
          userId,
          agentUserId: actingAgentUserId,
          subjectType: "skill",
          action: "update",
          ...FILED_FOR_A_POD_ADMIN,
          data: {
            id: row.id,
            [FOR_POD_ADMIN_KEY]: true,
            metadata: patch,
            __editBase: skillEditBase(row, {}, patch),
          },
        });
        if ("denied" in asked && asked.denied) {
          throw new TRPCError({ code: "FORBIDDEN", message: asked.reason });
        }
        if ("proposalId" in asked) {
          return {
            id: input.id,
            // The date still in force, not the one asked for.
            expiresAt: metadata.expiresAt ?? null,
            status: "proposed" as const,
            proposalId: asked.proposalId,
            note: APPROVED_VERSION_IN_USE_NOTE,
          };
        }
        throw new TRPCError({
          code: "FORBIDDEN",
          message: POD_WIDE_RULE_CHANGED_BY_A_POD_ADMIN,
        });
      }
      if (actingAgentUserId && row.approved) {
        const patch = { [RULE_METADATA_KEY]: next };
        const needsApproval = await skillEditNeedsApproval({
          edit: { columns: {}, metadata: patch },
          existing: row,
          userId,
          byAgent: true,
        });
        if (needsApproval) {
          const perm = await checkPermissionOrPropose({
            userId,
            agentUserId: actingAgentUserId,
            workspaceId: row.workspaceId ?? undefined,
            subjectType: "skill",
            action: "update",
            ...agentEditHold({ needsApproval, byAgent: true, approved: true }),
            data: {
              id: row.id,
              metadata: patch,
              __editBase: skillEditBase(row, {}, patch),
            },
          });
          if ("denied" in perm && perm.denied) {
            throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
          }
          if ("proposalId" in perm) {
            return {
              id: input.id,
              // The date still in force, not the one asked for.
              expiresAt: metadata.expiresAt ?? null,
              status: "proposed" as const,
              proposalId: perm.proposalId,
              note: APPROVED_VERSION_IN_USE_NOTE,
            };
          }
        }
      }

      await db.transaction(async (tx) => {
        const current = await lockAsJudged(tx, row);
        await tx
          .update(skills)
          .set({
            metadata: {
              ...((current.metadata as Record<string, unknown> | null) ?? {}),
              [RULE_METADATA_KEY]: next,
            },
            updatedAt: new Date(),
          })
          .where(eq(skills.id, input.id));
      });

      return {
        id: input.id,
        expiresAt: next.expiresAt ?? null,
        status: "updated" as const,
      };
    }),

  /**
   * EDIT a rule — the same shape `createRule` takes, applied to an existing one.
   *
   * ── WHY THIS EXISTS ─────────────────────────────────────────────────────
   * There was no update path at all. `skills.update` is not a substitute:
   * `intent` and `expiresAt` never reach it, and `scope` is an OBJECT here and
   * a BARE ENUM there — the fork class this codebase repeatedly pays for. So
   * editing a rule meant delete-and-recreate (new id, lost run history, lost
   * lineage), and the only alternative was editing the compiled automation
   * directly, which the system already reports as DAMAGE (`getRule`'s
   * `divergence`). This door makes the edit properly and re-earns the snapshot,
   * so `diverged` clears because a recompile actually happened.
   *
   * It is ALSO the activation door: `draft: false` recompiles the stored
   * sentence and refuses by clause if it still has a hole. Activation is never
   * a status flip — see `services/rules/update.ts`.
   *
   * Same three-way verdict contract as `createRule`: a refusal is RETURNED,
   * naming the failing clause, not thrown — the editor needs the clause to
   * point at the row that failed. Only "not found" throws, because there is no
   * rule to report a clause about.
   */
  updateRule: protectedProcedure
    // The edit's fields are declared ONCE (`services/rules/update-input.ts`) and
    // shared with Hub REST `PATCH /rules/:id` — pinned by identity in
    // `update-input.parity.test.ts`. Only `id` is this door's own.
    .input(ruleEditFieldsSchema.extend({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { updateRuleGoverned } =
        await import("../services/rules/update.js");
      const result = await updateRuleGoverned({
        userId,
        ...(ctx.agentUserId ? { agentUserId: ctx.agentUserId } : {}),
        ruleId: input.id,
        // The CALLER'S AMBIENT lens first, not the edit's DESTINATION scope.
        // `visibleSkillsWhere` matches a workspace-scoped row on its STORED
        // workspace, so passing the destination would 404 every legitimate MOVE
        // (edit a rule out of workspace A into B and the read floor would be
        // checked against B, where the row does not live yet). Ordering it this
        // way keeps a move working WITHOUT widening anything: the floor is still
        // the stored row's own workspace membership, so naming a workspace you
        // can see never grants a rule you cannot.
        workspaceId: ctx.workspaceId ?? input.scope.workspaceId ?? null,
        ...ruleEditToGovernedInput(input),
        auditSource: "rules.updateRule",
      });
      if (result.status === "not_found") {
        throw new TRPCError({ code: "NOT_FOUND", message: "Rule not found" });
      }
      return result;
    }),

  /**
   * The RULES the pod's reactions reactor applies (decision D8: the person sees
   * one "Rules" list): the built-in ones and the ones a relation declares, each
   * with WHEN → VIA → DO in words, on or paused, its owner and what it did
   * lately (applied, proposed, skipped with why). Read beside
   * `automations.listPage` by the Rules page. Floored: a declared rule in a
   * space the reader is not in is not listed; the log is theirs.
   */
  listReactionRules: protectedProcedure
    .input(
      z
        .object({
          /** Log rows per rule (default 5). */
          recent: z.number().int().min(0).max(50).default(5),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { listReactionRules } =
        await import("../services/reactions/list-reaction-rules.js");
      const rules = await listReactionRules({
        userId,
        recent: input?.recent ?? 5,
      });
      // The declaration stays server-side: the list reads words, not shapes.
      return rules.map(({ declaration, ...view }) => ({
        ...view,
        declaredOn: declaration.declaredOn ?? null,
      }));
    }),

  /**
   * Pause or resume one of those rules, through THE governed rule door
   * (`updateRuleGoverned`: draft = paused). An agent's key proposes.
   */
  setReactionRule: protectedProcedure
    .input(z.object({ id: z.string().min(1).max(300), on: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { setReactionRuleOn } =
        await import("../services/reactions/reaction-rules-compile.js");
      const result = await setReactionRuleOn({
        userId,
        ...(ctx.agentUserId ? { agentUserId: ctx.agentUserId } : {}),
        reactionId: input.id,
        on: input.on,
      });
      if (result.status === "not_found") {
        throw new TRPCError({ code: "NOT_FOUND", message: "Rule not found" });
      }
      if (result.status === "denied") {
        throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
      }
      return result;
    }),

  getRule: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const { readRuleView, detectRuleDivergence, RULE_CATEGORY } =
        await import("../services/rules/index.js");
      const row = await ctx.db.query.skills.findFirst({
        where: and(
          eq(skills.id, input.id),
          eq(skills.category, RULE_CATEGORY),
          // OWNER-FACING: a rule's own detail page. Without the waiver an
          // expired rule 404s here, so the only surface that could offer
          // "renew" is unreachable exactly when it is needed.
          visibleSkillsWhere(userId, input.workspaceId, {
            includeExpired: true,
          })
        ),
      });
      const view = row ? readRuleView(row) : null;
      if (!row || !view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Rule not found" });
      }
      const rule = view.rule;
      // MEMBERSHIP from the `skill --activates--> automation` EDGE — the store.
      // `rule.behaviours[]` is consulted only for the flowHash snapshot, keyed
      // by the ids the edge yields.
      const { readRuleAutomationIds, readRuleFactSkillId } =
        await import("../services/rules/lineage.js");
      const divergence = await detectRuleDivergence(
        await readRuleAutomationIds(row.id),
        rule
      );
      // The OTHER edge `linkRuleHalves` writes — `skill(fact) --documents-->
      // skill(rule)`. Read from the edge for the same reason as the behaviour
      // half: the JSONB `factSkillId` is a copy, the edge is the store.
      const factSkillId = await readRuleFactSkillId(row.id);
      return {
        rule: {
          id: row.id,
          name: row.name,
          approved: row.approved,
          workspaceId: row.workspaceId,
          createdAt: row.createdAt,
          rule: { ...rule, ...(factSkillId ? { factSkillId } : {}) },
          /** `loop` (the rule loop wrote it) or `prose` (a guideline skill). */
          form: view.form,
          /** `guidance` (the default) or `must` — words, never enforcement. */
          strength: view.strength,
        },
        divergence,
      };
    }),

  /**
   * Create a new skill
   */
  create: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid().optional(),
        // A skill is Documentation (always) + optional Code. `kind` is derived
        // from whether code is present; still accepted for back-compat.
        // `declarative` = a Tier-1 in-process verb (carries `providerSpec`).
        kind: z
          .enum(["instruction", "code", "declarative", "builtin"])
          .optional(),
        /** Absent: pod-wide for a caller with the authority to publish one
         *  (`holdsSkillAuthority`), else the caller's own (`user`). */
        scope: z.enum(["pod", "user", "workspace"]).optional(),
        agentTypes: z.array(z.string()).optional(),
        /** Stable ref `load_skill` resolves by (e.g. "biz/business-plan").
         *  Without one, a documentation skill is authored but unreachable:
         *  `resolveSkillContent` matches on `slug` ONLY. `system/` is reserved
         *  for seeded skills — a user row there would shadow them (that
         *  resolver ORs `system/<stem>` against a user-visible row, LIMIT 1). */
        slug: z
          .string()
          .min(1)
          .max(255)
          .regex(SKILL_SLUG_PATTERN, SKILL_SLUG_PATTERN_MESSAGE)
          .refine((s) => !s.startsWith("system/"), {
            message: SKILL_SLUG_SYSTEM_MESSAGE,
          })
          .optional(),
        name: z.string().min(1).max(255),
        description: z.string().optional(),
        /** Documentation (Markdown): what the skill does + when to use it. */
        body: z.string().optional(),
        /** Optional executable — present ⇒ the skill is runnable (sandboxed). */
        code: z.string().optional(),
        /** Declarative provider-verb spec (kind="declarative"). */
        providerSpec: z.record(z.string(), z.unknown()).optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
        category: z.string().optional(),
        /** `box` (0356): a script run on the person's computer; needs
         *  `metadata.box` (language, packages, hosts, limits). */
        executionMode: z.enum(["sync", "async", "box"]).default("sync"),
        timeoutSeconds: z.number().min(1).max(300).default(30),
        /**
         * The tools this skill `requires` (its `callProvider` targets), written
         * through `replaceSkillRequiredTools` — the `setRequiredTools` body —
         * on the direct path AND by the `skill/create` approval replay, so a
         * reviewer approves the declared scope with the skill. Each id must be
         * a tool the caller can see.
         */
        requiredToolIds: z.array(z.string().uuid()).max(20).optional(),
        /**
         * The skill's vendor-INDEPENDENT routing intent (the
         * `capability_intents` vocabulary): what this verb MEANS, so an agent can
         * ask "what can send a message?" without already knowing `gmail_send`.
         *
         * ROUTING, NEVER AUTHORIZATION — an intent resolves to a concrete verb id
         * and the grant gate then decides on that verb exactly as before.
         *
         * ONLY the capability-definition applier sets this (it is the only
         * caller that passes it). It is deliberately NOT on `update`: leaving
         * the human/agent edit door without it is what makes the column a genuine
         * SINGLE writer, so a definition re-apply is the one and only thing that
         * can change a verb's meaning. The vocabulary is closed and validated at
         * the applier's write boundary (`resolveVerbIntent`); this field is
         * `z.string()` only because an unknown slug must throw a template-shaped
         * error naming the offenders, which a Zod enum here could not.
         */
        intent: z.string().min(1).optional(),
        /**
         * The URLs a READER verb reads (`skills.url_patterns`, 0330), already
         * projected by the applier (`projectUrlPatterns`). Applier-only, like
         * `intent`, and not on `update`: a definition re-apply is the one thing
         * that changes what a reader receives (a RE_APPROVAL field).
         */
        urlPatterns: z.array(z.string().min(1).max(300)).max(64).optional(),
        /**
         * The catalog that reader came from (`skills.url_patterns_source`,
         * 0619). Applier-only, like `intent`.
         */
        urlPatternsSource: z.string().min(1).optional(),
        /**
         * How the verb's parameters are read from its intent's one input
         * (`skills.input_map`, 0368), already validated by the applier
         * (`inputMapProblems`). Applier-only, like `intent`, and not on
         * `update`: a definition re-apply is the one thing that changes what
         * an app's input becomes (a RE_APPROVAL field).
         */
        inputMap: z.record(z.string(), z.unknown()).optional(),
        /**
         * What the verb offers for something typed (`skills.offer`, 0610),
         * already projected by the applier (`projectVerbOffer`). Applier-only,
         * like `intent`.
         */
        offer: verbOfferSchema.optional(),
        /** The acting AGENT identity, when this create is agent-initiated
         *  (e.g. via an MCP tool) — mirrors entities.ts's createEntity input.
         *  Threaded into checkPermissionOrPropose below so an agent-created
         *  skill is gated by the agent's grant/role, not silently evaluated
         *  as if the human owner created it directly. */
        agentUserId: z.string().uuid().optional(),
        /** WHY — shown to the reviewer when an agent's create is proposed. */
        reasoning: z.string().max(2000).optional(),
        /** Free-form metadata bag persisted on the skill row — e.g. the
         *  marketplace source-link (`marketSource`) a standalone-install stamps
         *  so a published fix can reconcile the installed skill. */
        metadata: z.record(z.string(), z.unknown()).optional(),
        /**
         * An instruction skill's delivery: `true` = its words are sent every
         * turn (`metadata.autoLoad`, what the IS honours), `false` or absent =
         * loaded when the work calls for it.
         */
        everyTurn: z.boolean().optional(),
        /**
         * A proof of presence for `skill:new:<name>` (W3 slice 3): a skill
         * this door would create ON is born on only with it (or in report
         * mode).
         */
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const skillId = randomUUID();

      // `intent` and `urlPatterns` are the applier's alone: a reader pattern
      // decides which kept links a verb receives, so a member-authored skill
      // must never declare one through this door (only a definition does).
      if (
        (input.intent !== undefined ||
          input.urlPatterns !== undefined ||
          input.urlPatternsSource !== undefined ||
          input.inputMap !== undefined ||
          input.offer !== undefined) &&
        !isDefinitionApplier(ctx)
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "intent, urlPatterns, inputMap and offer come only from a capability definition; install or update its package instead.",
        });
      }

      // A pod-wide skill reaches every user's agents (F6): publishing one
      // needs the approval authority. The capability-definition applier keeps
      // its own install path (its pod skills are the catalog's). After the input-only refusal above, so
      // a refused call reads nothing.
      const mayPublishPod =
        isDefinitionApplier(ctx) ||
        (await holdsSkillAuthority(userId, {
          workspaceId: input.workspaceId,
          scope: "pod",
        }));
      if (input.scope === "pod" && !mayPublishPod) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: POD_SKILL_PUBLISH_MESSAGE,
        });
      }
      const scope = input.scope ?? (mayPublishPod ? "pod" : "user");

      // Documentation + optional Code. Derive `kind` from code presence (explicit
      // input.kind still honored). A skill must carry documentation or code.
      const hasCode = !!input.code?.trim();
      const kind = input.kind ?? (hasCode ? "code" : "instruction");
      // An instruction skill's text is its `body`; `code` is what the runtime
      // evaluates. An `instruction` label on code would skip the code scan
      // and read as prose on every review while it runs as JavaScript.
      // Only the definition applier keeps the catalog's older shape, an
      // instruction skill's Markdown in `code` (it is born unapproved there).
      if (kind === "instruction" && hasCode && !isDefinitionApplier(ctx)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            'An instruction skill carries no code: put its text in `body`, or create it with kind "code".',
        });
      }
      // `declarative` (providerSpec) and `builtin` (in-process handler) carry no
      // body/code, so they are exempt from the documentation-or-code requirement.
      if (
        kind !== "declarative" &&
        kind !== "builtin" &&
        !input.body?.trim() &&
        !hasCode
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "A skill needs documentation or code.",
        });
      }
      // A declarative verb IS its providerSpec — require it so the skill cannot be
      // created malformed (a declarative skill with no spec misroutes at run time).
      if (kind === "declarative" && !input.providerSpec) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "A declarative skill requires a providerSpec.",
        });
      }

      // Save-time global-reference scan (B1): reject a code skill that references
      // a global the isolate runtime doesn't provide (e.g. `fetch`/`crypto`)
      // BEFORE it persists — the single funnel every code-skill create hits
      // (human UI, AI via /agent-skills/executable → this create). The author/AI
      // learns the gap now, not the reviewer at approval or the run at execution.
      assertSkillCodeAllowed(kind, input.code, input.executionMode);
      // A box skill carries its declaration in `metadata.box`, normalised
      // here so the proposal, the review and the stored row read ONE shape.
      if (input.everyTurn) assertMayBeEveryTurn(kind, input);
      const metadata = boxSkillMetadata({
        executionMode: input.executionMode,
        kind,
        metadata:
          input.everyTurn === undefined
            ? withoutCameWith(input.metadata)
            : { ...withoutCameWith(input.metadata), autoLoad: input.everyTurn },
      });

      // A declared tool must exist and be visible to the author NOW — a
      // proposal naming a tool nobody can see would approve a scope that
      // binds nothing.
      const requiredToolIds = [...new Set(input.requiredToolIds ?? [])];
      // Display-only twin of the ids, in the same order: the summary names
      // the scope the person approves (it is protected from revise, like the
      // ids it describes).
      let requiredToolNames: string[] = [];
      if (requiredToolIds.length > 0) {
        const visible = await visibleRequiredTools(userId, requiredToolIds);
        const nameById = new Map(visible.map((t) => [t.id, t.name]));
        requiredToolNames = requiredToolIds.flatMap((id) => {
          const name = nameById.get(id);
          return name ? [name] : [];
        });
        const missing = requiredToolIds.filter((id) => !nameById.has(id));
        if (missing.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `requiredToolIds: no installed tool you can see has id ${missing.join(", ")}.`,
          });
        }
      }

      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId,
        workspaceId: input.workspaceId,
        subjectType: "skill",
        action: "create",
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        // Widened (object-proposal manifest W1): carry the FULL resolved insert
        // shape (matching insertSkillGoverned's `values`) so an approved proposal
        // materializes a real skill via the shared insertSkillGoverned door. Only
        // the PROPOSED (pending) row's stored data widens — the granted-path
        // insert below is byte-untouched. `kind` is the DERIVED kind (not raw
        // input.kind) so the materialized skill's kind matches the direct path.
        data: {
          id: skillId,
          userId,
          workspaceId: input.workspaceId ?? null,
          kind,
          scope,
          agentTypes: input.agentTypes ?? null,
          slug: input.slug ?? null,
          name: input.name,
          description: input.description,
          body: input.body ?? null,
          code: input.code ?? null,
          providerSpec: input.providerSpec ?? null,
          parameters: input.parameters || {},
          category: input.category,
          executionMode: input.executionMode,
          timeoutSeconds: input.timeoutSeconds,
          // Carried so an approved proposal materializes a skill whose routing
          // intent is intact — a proposal that dropped it would install a
          // verb that no intent lookup can ever find.
          ...(input.intent ? { intent: input.intent } : {}),
          ...(input.urlPatterns?.length
            ? { urlPatterns: input.urlPatterns }
            : {}),
          ...(input.urlPatternsSource
            ? { urlPatternsSource: input.urlPatternsSource }
            : {}),
          ...(input.inputMap
            ? { inputMap: input.inputMap as SkillInputMap }
            : {}),
          ...(input.offer ? { offer: input.offer } : {}),
          // Replayed by the `skill/create` executor through the same
          // `replaceSkillRequiredTools` once the skill row exists.
          ...(requiredToolIds.length
            ? { requiredToolIds, requiredToolNames }
            : {}),
          // What the approved row stores, as the direct insert below does: a
          // box declaration or a `readOnly` is what the person approves.
          ...(metadata ? { metadata } : {}),
        },
        agentUserId: input.agentUserId,
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          id: skillId,
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      }

      // 2. Direct DB operation.
      //    Born-draft carve-out (D-D): `instruction` skills are prompt-only with
      //    no side effects → born approved. `code` skills execute → born draft
      //    (DEFAULT false) and require an owner to approve before they run or
      //    load as agent tools.
      //    …but ONLY for a trusted human author. An AGENT-initiated instruction
      //    skill is born UNAPPROVED: its body lands in a future agent's system
      //    prompt, so prose is a prompt-injection vector exactly as code is an
      //    execution one. Both born-approved sites read the ONE rule
      //    (`skillBornApproved`); were they to differ, this direct path would
      //    become the bypass the shared door exists to prevent. Normally an agent create
      //    returns `proposed` before reaching here — this closes the case where
      //    a governance rule has widened `skill/create` to auto for an agent.
      const owner = await ownerAndActor(db, userId, input.agentUserId);
      // Decided before the transaction: the gate reads through `db`, and a
      // read on another connection must not run while the write holds one.
      const approved = await bornOnUnlessUnproved(
        skillBornApproved({
          kind,
          code: input.code,
          providerSpec: input.providerSpec,
          agentUserId: input.agentUserId,
          executionMode: input.executionMode,
          metadata,
          // Declared now, linked just below: the rule must see them.
          requiredTools: requiredToolIds,
          // Rule 4 (the optimistic pod): read only for an agent's skill.
          podInternalDefaultOn: input.agentUserId
            ? (await readPodInternalDefault(db)).enabled
            : false,
        }),
        input.agentUserId,
        {
          userId,
          name: input.name,
          proof: input.presence ?? null,
          door: "skills.create",
        }
      );
      // The row and its fact commit together (durable events W-d2).
      const { skill, owed } = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(skills)
          .values({
            id: skillId,
            userId: owner.ownerId,
            agentUserId: owner.agentUserId,
            // Pod-wide by default: only stamp a workspace when the caller explicitly
            // narrows to one. No workspace context → pod-wide (NULL).
            workspaceId: input.workspaceId ?? null,
            kind,
            scope,
            agentTypes: input.agentTypes ?? null,
            slug: input.slug ?? null,
            name: input.name,
            description: input.description,
            body: input.body ?? null,
            code: input.code ?? null,
            providerSpec:
              (input.providerSpec as ProviderVerbSpec | undefined) ?? null,
            parameters: input.parameters || {},
            category: input.category,
            executionMode: input.executionMode,
            timeoutSeconds: input.timeoutSeconds,
            // The definition-declared routing intent (applier-only). Omitted when
            // the definition declares none → the column stays NULL, which is the
            // honest reading for a skill that declares no intent.
            ...(input.intent ? { intent: input.intent } : {}),
            // The reader's declared URLs (applier-only); omitted → NULL, not a reader.
            ...(input.urlPatterns?.length
              ? { urlPatterns: input.urlPatterns }
              : {}),
            ...(input.urlPatternsSource
              ? { urlPatternsSource: input.urlPatternsSource }
              : {}),
            // The intent input map (applier-only); omitted → NULL, not offered
            // to apps for the intent.
            ...(input.inputMap
              ? { inputMap: input.inputMap as SkillInputMap }
              : {}),
            // What the verb offers for something typed (applier-only).
            ...(input.offer ? { offer: input.offer } : {}),
            // Persist the caller-supplied metadata bag (e.g. the marketplace
            // source-link); omitted → the column default `{}` applies.
            ...(metadata ? { metadata } : {}),
            status: "active",
            approved,
          })
          .returning();
        const owedFact = await oweEvent(tx, {
          subjectType: "skill",
          action: "create",
          subjectId: row.id,
          userId,
          workspaceId: input.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
        return { skill: row, owed: owedFact };
      });

      if (requiredToolIds.length > 0) {
        await replaceSkillRequiredTools({
          userId,
          skill,
          toolIds: requiredToolIds,
        });
      }

      // 3. Audit log: the fact's one events row (same type, the owed id).
      await auditLog({
        subjectType: "skill",
        action: "create",
        phase: "completed",
        subjectId: skill.id,
        userId,
        workspaceId: input.workspaceId,
        data: { name: input.name },
        id: owed.id,
        timestamp: owed.at,
      });

      // 4. Side-effects: the owed fact's delivery.
      await dispatchOwed(owed);

      // 5. An agent's skill born off with no person reviewing it (a rule
      //    granted the create): ONE "turn this on?" request for the person.
      const { requestAgentSkillTurnOn } =
        await import("../services/capabilities/request-skill-turn-on.js");
      const turnOnRequest = await requestAgentSkillTurnOn({
        skill,
        authorAgentUserId: input.agentUserId,
        personReviewed: false,
        userId,
        workspaceId: input.workspaceId ?? null,
        sessionId: ctx.sessionId ?? null,
      });

      return {
        id: skill.id,
        status: "created" as const,
        approved: skill.approved,
        // Present only when one was filed (undefined never reaches the wire).
        turnOnRequest: turnOnRequest ?? undefined,
      };
    }),

  /**
   * Update a skill
   */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        /**
         * AI attribution — set by AI callers, mirroring `create`. Load-bearing
         * for re-approval: an agent rewriting an `instruction` skill's `body`
         * must re-earn approval, because that body is injected verbatim into an
         * agent's system prompt.
         */
        agentUserId: z.string().uuid().optional(),
        kind: z
          .enum(["instruction", "code", "declarative", "builtin"])
          .optional(),
        scope: z.enum(["pod", "user", "workspace"]).optional(),
        agentTypes: z.array(z.string()).nullable().optional(),
        name: z.string().min(1).max(255).optional(),
        description: z.string().optional(),
        /** Documentation (Markdown): what the skill does + when to use it. */
        body: z.string().optional(),
        /** Optional executable; empty clears it (doc-only). */
        code: z.string().optional(),
        /**
         * Declarative provider-verb spec (kind="declarative") — mirrors `create`.
         * Updatable because a published template fix to a declarative skill's
         * provider spec must be able to REACH an already-installed row: the
         * standalone-config reconcile builds its desired set from the install
         * baseline's keys, and `providerSpec` is one of them. Absent here, zod
         * stripped it silently — the reconcile then advanced the baseline and
         * reported `updated: [providerSpec]` for a row it never changed, which
         * classifies the field as user-edited forever.
         */
        providerSpec: z.record(z.string(), z.unknown()).optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
        category: z.string().optional(),
        executionMode: z.enum(["sync", "async"]).optional(),
        timeoutSeconds: z.number().min(1).max(300).optional(),
        /**
         * The tools this skill `requires`, as on `create`: the set REPLACES
         * the declared one, through `replaceSkillRequiredTools`. Not a column,
         * so it is peeled off the UPDATE. A tool ADDED widens what the skill's
         * own provider calls may do without a second review, so it re-earns
         * approval like a code change (ticket 01fc187c).
         */
        requiredToolIds: z.array(z.string().uuid()).max(20).optional(),
        /**
         * Free-form metadata patch — SHALLOW-MERGED onto the existing row bag
         * (mirrors `views`/`automations` update; never a wholesale replace). The
         * standalone-config reconcile uses this to advance `metadata.marketSource`
         * (source-link + baseline) after applying a template update; without it a
         * skill's baseline could never advance past the first reconcile.
         */
        metadata: z.record(z.string(), z.unknown()).optional(),
        /**
         * The delivery, as on `create` (`metadata.autoLoad`). An agent turning
         * it ON widens what is put in every prompt: it re-earns approval.
         */
        everyTurn: z.boolean().optional(),
        /**
         * The definition applier's columns, as on `create`: an agent's
         * re-applied definition is held as an update carrying them. Refused
         * from anyone else.
         */
        intent: z.string().min(1).nullable().optional(),
        urlPatterns: z
          .array(z.string().min(1).max(300))
          .max(64)
          .nullable()
          .optional(),
        urlPatternsSource: z.string().min(1).nullable().optional(),
        inputMap: z.record(z.string(), z.unknown()).nullable().optional(),
        offer: verbOfferSchema.nullable().optional(),
        /** WHY — shown to the reviewer when an agent's edit is proposed. */
        reasoning: z.string().max(2000).optional(),
        /**
         * The base this edit was proposed on (`services/proposals/edit-base`):
         * stamped by the gate when it files the proposal, so the approval's
         * replay writes only if the touched fields still hold those values.
         * `__`: server-stamped, never drawn on the review card.
         */
        __editBase: z.record(z.string(), z.string()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      // `agentUserId` is attribution, NOT a column — peel it off so the spread
      // below never carries it into the skills UPDATE. `metadata` is peeled too:
      // it is MERGED onto the existing bag below, not spread-replaced.
      const {
        id,
        agentUserId: _agentUserId,
        reasoning,
        metadata: sentMetadataPatch,
        everyTurn,
        requiredToolIds: requestedToolIds,
        __editBase: filedBase,
        ...updateData
      } = input;
      const personApprovedEdit = isPersonApprovedSkillEdit(ctx);
      if (
        (input.intent !== undefined ||
          input.urlPatterns !== undefined ||
          input.urlPatternsSource !== undefined ||
          input.inputMap !== undefined ||
          input.offer !== undefined) &&
        !isDefinitionApplier(ctx) &&
        !personApprovedEdit
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "intent, urlPatterns, inputMap and offer come only from a capability definition; install or update its package instead.",
        });
      }
      // The delivery lives in the bag, so it is patched (and replayed from an
      // approved proposal) as metadata.
      const rawMetadataPatch = withoutCameWith(sentMetadataPatch);
      const metadataPatch =
        everyTurn === undefined
          ? rawMetadataPatch
          : { ...rawMetadataPatch, autoLoad: everyTurn };

      // Verify skill exists and user has access (owner or pod-scoped)
      const existingSkill = await ctx.db.query.skills.findFirst({
        where: and(
          eq(skills.id, id),
          or(eq(skills.scope, "pod"), eq(skills.userId, userId))
        ),
      });

      if (!existingSkill) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Skill not found",
        });
      }
      // Seeing a pod skill is not owning it (F6): a non-author needs the
      // skill's approval authority to change it.
      await assertMayChangeSkill(userId, existingSkill);
      // Moving a skill to pod-wide is publishing it.
      if (
        input.scope === "pod" &&
        existingSkill.scope !== "pod" &&
        !(await holdsSkillAuthority(userId, {
          workspaceId: existingSkill.workspaceId,
          scope: "pod",
        }))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: POD_SKILL_PUBLISH_MESSAGE,
        });
      }

      // Save-time global-reference scan (B1) — same gate as `create`: an EDIT
      // that re-points a skill's code to reference an unprovided global (fetch/
      // crypto/…) is the same ReferenceError-at-run bug the create scan closes.
      // Judged on the kind the UPDATE WRITES (the same value, below).
      const writtenKind = skillKindAfterUpdate(input, existingSkill.kind);
      const writtenMode = input.executionMode ?? existingSkill.executionMode;
      assertSkillCodeAllowed(writtenKind, input.code, writtenMode);
      if (everyTurn) {
        assertMayBeEveryTurn(writtenKind, {
          name: input.name ?? existingSkill.name,
          description: input.description ?? existingSkill.description,
          body: input.body ?? existingSkill.body,
        });
      }
      // `category: "rule"` makes a skill a rule, pushed into every piece of
      // work in its scope (decision D1). Refused before the gate, so no
      // proposal is filed for a change that could never apply.
      const { skillCategoryChangeProblem } =
        await import("../services/rules/index.js");
      const categoryProblem = skillCategoryChangeProblem({
        nextCategory: input.category,
        currentCategory: existingSkill.category,
        metadata: existingSkill.metadata,
        kind: writtenKind,
        currentKind: existingSkill.kind,
      });
      if (categoryProblem) {
        throw new TRPCError({ code: "BAD_REQUEST", message: categoryProblem });
      }
      // The row as this edit leaves it: what is served is judged on that, not
      // on the category alone.
      const rowAfterEdit = {
        category: input.category ?? existingSkill.category,
        scope: input.scope ?? existingSkill.scope,
        slug: existingSkill.slug,
        metadata: {
          ...((existingSkill.metadata as Record<string, unknown> | null) ?? {}),
          ...(metadataPatch ?? {}),
        },
      };
      // A skill made a rule for the whole pod is published: every agent of the
      // pod reads it, so it is a pod admin's, as a new pod-wide skill is.
      if (
        isServedAsARule(rowAfterEdit) &&
        !isServedAsARule(existingSkill) &&
        (rowAfterEdit.scope ?? "pod") === "pod" &&
        !(await holdsSkillAuthority(userId, {
          workspaceId: existingSkill.workspaceId,
          scope: "pod",
        }))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: POD_SKILL_PUBLISH_MESSAGE,
        });
      }
      // A box declaration edit is parsed by the same rule as create, and a
      // box skill is never read-only: judged on the bag the UPDATE stores
      // (the patch shallow-merged onto the live bag, below), so a live
      // `readOnly: true` is refused too, not only one in the patch.
      if (writtenMode === "box") {
        assertBoxNotReadOnly({
          ...((existingSkill.metadata as Record<string, unknown> | null) ?? {}),
          ...(metadataPatch ?? {}),
        });
      }
      if (metadataPatch && "box" in metadataPatch && writtenMode === "box") {
        metadataPatch.box = boxSkillMetadata({
          executionMode: "box",
          kind: writtenKind,
          metadata: { box: metadataPatch.box },
        })?.box;
      }

      // A declared tool must exist and be visible to the editor NOW, as on
      // `create`; the names ride the gate data so the review names the scope.
      const requiredToolIds =
        requestedToolIds !== undefined
          ? [...new Set(requestedToolIds)]
          : undefined;
      let requiredToolNames: string[] = [];
      if (requiredToolIds?.length) {
        const visible = await visibleRequiredTools(userId, requiredToolIds);
        const nameById = new Map(visible.map((t) => [t.id, t.name]));
        const missing = requiredToolIds.filter((tid) => !nameById.has(tid));
        if (missing.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `requiredToolIds: no installed tool you can see has id ${missing.join(", ")}.`,
          });
        }
        requiredToolNames = requiredToolIds.map((tid) => nameById.get(tid)!);
      }

      // The acting agent, derived exactly as `delete` derives it: the ambient
      // ALS value first (set server-side at every key-auth entry point, so an
      // agent key cannot drop it by omitting `input.agentUserId`), then
      // `input`/`ctx` where no scope was entered. Read by the gate AND by the
      // approval decision below — which once read `input.agentUserId`
      // alone, so a direct tRPC call from an agent key that left the field out
      // kept its body rewrite approved.
      const actingAgentUserId =
        getActingAgentUserId() ??
        input.agentUserId ??
        ctx.agentUserId ??
        undefined;

      // The columns as the UPDATE writes them: empty code is stored as null
      // (documentation + optional Code), and the kind is the one the scan
      // judged (`skillKindAfterUpdate`).
      const written: Record<string, unknown> = {
        ...updateData,
        ...(updateData.code !== undefined
          ? { code: updateData.code.trim() ? updateData.code : null }
          : {}),
        ...(writtenKind !== existingSkill.kind ? { kind: writtenKind } : {}),
      };

      // Does this edit need a person's approval (again)? Asked once, BEFORE
      // the gate, and read by both the gate and the write below.
      const execChanged = await skillEditNeedsApproval({
        edit: {
          columns: written,
          metadata: metadataPatch,
          requiredToolsWidened:
            requiredToolIds !== undefined &&
            (await requiredToolsWidened(userId, id, requiredToolIds)),
        },
        existing: existingSkill,
        userId,
        byAgent: !!actingAgentUserId,
      });

      // A rule for the whole pod is changed, as a skill, by a pod admin: any
      // other person's change (its own person's too) is filed for one, and
      // applied only by the right of whoever approves it.
      // What only takes away from it, for its own person, is theirs at once:
      // keeping it to themselves, or not loading it in every turn. Where the
      // package it came from stands is bookkeeping: nothing is read from it
      // (serving reads the bag's own keys, never inside `marketSource`), as
      // long as it stays the package the row already comes from, or ends.
      const fromPackage = (
        (existingSkill.metadata as Record<string, unknown> | null)
          ?.marketSource as { packageSlug?: unknown } | null | undefined
      )?.packageSlug;
      const sentSource = metadataPatch?.marketSource as
        { packageSlug?: unknown } | null | undefined;
      const bookkeeping =
        sentSource === null ||
        (typeof fromPackage === "string" &&
          sentSource?.packageSlug === fromPackage);
      // A key sent back as it is stored is no edit (a client that sends the
      // whole bag, the package reconcile among them).
      const storedBag =
        (existingSkill.metadata as Record<string, unknown> | null) ?? {};
      const readKeys = Object.keys(metadataPatch ?? {}).filter((k) =>
        k === "marketSource"
          ? !bookkeeping
          : !sameJson(storedBag[k], metadataPatch?.[k])
      );
      const onlyTakesAway =
        existingSkill.userId === userId &&
        requiredToolIds === undefined &&
        Object.entries(written).every(
          ([k, v]) => k === "updatedAt" || (k === "scope" && v === "user")
        ) &&
        readKeys.every((k) => k === "autoLoad" && metadataPatch?.[k] === false);
      const editsWhatIsRead =
        !onlyTakesAway &&
        (Object.keys(written).length > 0 ||
          readKeys.length > 0 ||
          requiredToolIds !== undefined);
      const forPodAdmin =
        editsWhatIsRead &&
        !isDefinitionApplier(ctx) &&
        (await podWideRuleChangeNeedsAPodAdmin(
          existingSkill,
          userId,
          rowAfterEdit
        ));
      if (forPodAdmin && personApprovedEdit) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: POD_WIDE_RULE_CHANGED_BY_A_POD_ADMIN,
        });
      }

      // The replay of an edit a person approved: that approval is the new
      // version's, so the skill stays on. Whoever may change a skill may not
      // always turn it on (its author, for what it runs): then the approval is
      // refused, and the approved version stays in use.
      if (
        personApprovedEdit &&
        execChanged &&
        existingSkill.approved &&
        !(await holdsSkillAuthority(userId, existingSkill))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: SKILL_EDIT_APPROVAL_AUTHORITY_MESSAGE,
        });
      }

      // 1. Permission check. An agent's edit that needs approval stays in its
      //    proposal, under an auto rule too: the approved version keeps serving.
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId: actingAgentUserId,
        workspaceId: forPodAdmin
          ? undefined
          : existingSkill.workspaceId || undefined,
        subjectType: "skill",
        action: "update",
        ...agentEditHold({
          needsApproval: execChanged,
          byAgent: !!actingAgentUserId,
          approved: existingSkill.approved,
        }),
        ...(forPodAdmin ? FILED_FOR_A_POD_ADMIN : {}),
        ...(reasoning ? { reasoning } : {}),
        // Widened (gate-payload sufficiency): `{ id }` described NO change, so an
        // approved skill-update proposal had nothing to apply. Carry the raw
        // patch (`updateData` = input minus `id`/`agentUserId`/`metadata`, plus
        // the metadata patch under its own key) — i.e. exactly the procedure
        // INPUT, so an approve-executor replays this same mutation and re-derives
        // `kind`/`code`-emptying and the `execChanged` decision itself
        // rather than storing a half-applied result. Only the PROPOSED row's
        // stored data widens; the granted path below is byte-untouched.
        data: {
          id,
          ...(forPodAdmin ? { [FOR_POD_ADMIN_KEY]: true } : {}),
          ...updateData,
          ...(metadataPatch ? { metadata: metadataPatch } : {}),
          // The base the approval is checked against (lost update, 3e98af1b).
          __editBase:
            filedBase ??
            skillEditBase(existingSkill, updateData, metadataPatch),
          // Replayed by the `skill/update` executor (procedure input); the
          // names are display-only and stripped by this input schema.
          ...(requiredToolIds !== undefined
            ? { requiredToolIds, requiredToolNames }
            : {}),
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          ...(existingSkill.approved
            ? { note: APPROVED_VERSION_IN_USE_NOTE }
            : {}),
        };
      }

      // The column is typed `ProviderVerbSpec`; the input accepts the open
      // `z.record` shape the spec is stored as. Narrow it for the write — same
      // cast `create` applies above.
      const columnPatch = written as Omit<
        typeof updateData,
        "providerSpec" | "inputMap"
      > & {
        providerSpec?: ProviderVerbSpec;
        inputMap?: SkillInputMap | null;
      };

      // 2. Direct DB operation
      const writeSkillRow = (
        exec: Pick<typeof db, "update">,
        currentMetadata: unknown
      ) =>
        exec
          .update(skills)
          .set({
            ...columnPatch,
            // Shallow-merge the metadata patch onto the existing bag (never
            // replace) — same semantics as views/automations update.
            ...(metadataPatch
              ? {
                  metadata: {
                    ...((currentMetadata as Record<string, unknown>) ?? {}),
                    ...metadataPatch,
                  },
                }
              : {}),
            ...(execChanged && !personApprovedEdit ? { approved: false } : {}),
            updatedAt: new Date(),
          })
          .where(eq(skills.id, id))
          .returning();

      // An approved proposal carries its base: re-read the row under a lock and
      // write only if the touched fields still hold it, so a second approval
      // never erases the first (finding 3e98af1b). No base: as before.
      // The write and its fact commit together (durable events W-d2), on
      // both paths.
      const { updated: _updated, owed } = await db.transaction(async (tx) => {
        // Who wrote these words: the row keeps its owner whoever edits it.
        await setSkillVersionContext(tx, { authorId: userId });
        let rows: Awaited<ReturnType<typeof writeSkillRow>>;
        if (filedBase) {
          const [current] = await tx
            .select()
            .from(skills)
            .where(eq(skills.id, id))
            .for("update");
          if (!current) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Skill not found",
            });
          }
          assertUnchangedSinceBase(
            "skill",
            current as unknown as Record<string, unknown>,
            filedBase
          );
          if (changedMeanwhile(existingSkill, current, WHAT_AN_EDIT_JUDGES)) {
            throw new SkillChangedMeanwhile();
          }
          rows = await writeSkillRow(tx, current.metadata);
        } else {
          // What was judged above is what is written over, or nothing is.
          const current = await lockAsJudged(
            tx,
            existingSkill,
            WHAT_AN_EDIT_JUDGES
          );
          rows = await writeSkillRow(tx, current.metadata);
        }
        const owedFact = await oweEvent(tx, {
          subjectType: "skill",
          action: "update",
          subjectId: id,
          userId,
          workspaceId: existingSkill.workspaceId || null,
          data: {},
          delivery: "full",
        });
        return { updated: rows[0], owed: owedFact };
      });

      if (requiredToolIds !== undefined) {
        await replaceSkillRequiredTools({
          userId,
          skill: existingSkill,
          toolIds: requiredToolIds,
        });
      }

      // 3. Audit log: the fact's one events row (same type, the owed id).
      await auditLog({
        subjectType: "skill",
        action: "update",
        phase: "completed",
        subjectId: id,
        userId,
        workspaceId: existingSkill.workspaceId || undefined,
        data: {
          ...written,
          ...(requiredToolIds !== undefined ? { requiredToolIds } : {}),
        },
        id: owed.id,
        timestamp: owed.at,
      });

      // 4. Side-effects: the owed fact's delivery.
      await dispatchOwed(owed);

      // 5. Authoring warning (WARN, never refuse): a body now over the
      // always-on budget, on a skill some space links `mode: "always"`, will
      // load on demand there. Logged only — the output shape is in api-types.
      if (updateData.body !== undefined) {
        await alwaysSkillBudgetWarningsOnEdit(
          existingSkill.slug,
          updateData.body
        );
      }

      // 6. An agent changed a skill that was already off (a rule granted the
      //    edit, so no person reviewed it): ONE "turn this on?" request for the
      //    person, so an edited skill never sits off unseen either.
      if (execChanged && actingAgentUserId && _updated && !_updated.approved) {
        const { requestAgentSkillTurnOn } =
          await import("../services/capabilities/request-skill-turn-on.js");
        await requestAgentSkillTurnOn({
          skill: _updated,
          authorAgentUserId: actingAgentUserId,
          personReviewed: false,
          userId,
          workspaceId: existingSkill.workspaceId ?? null,
          sessionId: ctx.sessionId ?? null,
        });
      }

      return {
        status: "updated" as const,
      };
    }),

  /**
   * Delete a skill
   */
  delete: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "skills", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        /**
         * The acting AGENT, when this delete comes from one.
         *
         * SECURITY — this field is load-bearing, not metadata. `agentUserId`
         * is the canonical signal that a write is an AI action
         * (`permission-check.ts:1599`: `if (agentUserId) { …AI policy… }`).
         * Without it the gate SKIPS the entire AI-policy block and executes on
         * the human path — so this procedure called `checkPermissionOrPropose`
         * and then hard-deleted anyway for every agent caller, because its
         * input could not express who was asking.
         *
         * That was reachable in production: `DELETE /api/hub/skills/:id`
         * (scope `hub-protocol.write`, i.e. any agent key) called
         * `caller.delete({ id })` with no acting identity, and the body below
         * is `db.delete(skills)` — a HARD delete, of any pod-scoped skill,
         * including the rows backing the Synap Core verbs.
         */
        agentUserId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // Verify skill exists and user has access (owner or pod-scoped)
      const existingSkill = await ctx.db.query.skills.findFirst({
        where: and(
          eq(skills.id, input.id),
          or(eq(skills.scope, "pod"), eq(skills.userId, userId))
        ),
      });

      if (!existingSkill) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Skill not found",
        });
      }
      // A pod skill another person wrote is not the caller's to delete (F6).
      await assertMayChangeSkill(userId, existingSkill);

      // 1. Permission check
      // The acting agent is read AMBIENTLY first. `skillsRouter` is mounted on
      // plain tRPC as well as behind the hub door, and a caller-supplied
      // `input.agentUserId` is omittable: an agent could simply leave the field
      // out and take the HUMAN path straight to a hard delete. The ALS value is
      // set server-side at every key-auth entry point (api-key-auth,
      // hub-protocol auth, MCP http-handler) and cannot be forged or dropped by
      // the caller, so it is the floor; `input`/`ctx` only fill it in where the
      // scope was not entered.
      const actingAgentUserId =
        getActingAgentUserId() ??
        input.agentUserId ??
        ctx.agentUserId ??
        undefined;
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId: actingAgentUserId,
        workspaceId: existingSkill.workspaceId || undefined,
        subjectType: "skill",
        action: "delete",
        data: { id: input.id },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // 2. Direct DB operation: the delete and its fact commit together
      //    (durable events W-d2).
      const owed = await db.transaction(async (tx) => {
        await tx.delete(skills).where(eq(skills.id, input.id));
        // A removed built-in tool stays away: the next seed reads this.
        if (existingSkill.kind === "builtin" && !existingSkill.workspaceId)
          await noteBuiltInRemoved(tx, existingSkill.name);
        return oweEvent(tx, {
          subjectType: "skill",
          action: "delete",
          subjectId: input.id,
          userId,
          workspaceId: existingSkill.workspaceId || null,
          data: {},
          delivery: "full",
        });
      });

      // 3. Audit log: the fact's one events row (same type, the owed id).
      await auditLog({
        subjectType: "skill",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId,
        workspaceId: existingSkill.workspaceId || undefined,
        data: { id: input.id },
        id: owed.id,
        timestamp: owed.at,
      });

      // 4. Side-effects: the owed fact's delivery.
      await dispatchOwed(owed);

      return {
        status: "deleted" as const,
      };
    }),

  /**
   * Execute a skill by ID
   *
   * Runs through THE post-gate runner (`runResolvedSkill`), the one the
   * capability door and an approved proposal use: its kind routing, the pod
   * files resolved at run, the declared outside media held as pod files, the
   * write-back and the proven mark. Updates execution metadata (count +
   * lastTestedAt) on success.
   */
  execute: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        /** Free-form parameter map passed to the skill's code */
        input: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // Verify skill exists and user has access (owner or pod-scoped)
      const skill = await ctx.db.query.skills.findFirst({
        where: and(
          eq(skills.id, input.id),
          or(eq(skills.scope, "pod"), eq(skills.userId, userId))
        ),
      });

      if (!skill) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
      }

      // Lifecycle gate (NOT governance): a draft/disabled skill never runs.
      if (skill.status !== "active") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Skill is not active (status: ${skill.status})`,
        });
      }

      // COMPUTE (plan a640c5bb B3): a compute start leaves a lease and a
      // release closes one, in the capability runner only; this door runs
      // the skill's code alone, so it would start a machine nothing releases.
      const { readComputeRun } =
        await import("../services/compute/compute-contract.js");
      if (readComputeRun(skill, input.input).kind !== "none") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `"${skill.name}" starts or releases compute: run it as a capability (run_capability), which records its time to live.`,
        });
      }

      // POD FILES (plan e7c3c98e): the files this run names must be ones the
      // person can read, before anything is proposed or run.
      const podFiles = await checkPodFilesAtAsk(skill, input.input, userId);
      if (!podFiles.ok) {
        throw new TRPCError({
          code: podFiles.repair.files?.some((f) => f.problem === "forbidden")
            ? "FORBIDDEN"
            : "BAD_REQUEST",
          message: describeParameterRepair(skill.name, podFiles.repair),
        });
      }

      // DO NOT CONTACT (founder, 2026-11-09): a skill whose intent reaches a
      // person sends nothing to a flagged one, even on its owner's own run,
      // and nothing is filed (`send-recipient-consent.ts`).
      const { refuseFlaggedCapabilityRecipient } =
        await import("../services/capabilities/send-recipient-consent.js");
      const doNotContact = await refuseFlaggedCapabilityRecipient(
        skill,
        input.input,
        { userId }
      );
      if (doNotContact) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: doNotContact.message,
        });
      }

      // Capability-execution gate (Wave 3b chokepoint) — supersedes the bare
      // `approved` boolean. Owner-bypass: the skill's owner runs their own skill.
      // A non-owner with an UNAPPROVED skill routes to `propose` (don't run); an
      // approved skill + auto resolves to run. This is the operator/UI door
      // (protectedProcedure) — there is no agent identity here, so an approved
      // skill run by its accessible operator stays auto (no behavior change).
      const skillDecision = await gateCapabilityExecution({
        capabilityKind: "skill",
        capabilityId: skill.id,
        skill: { id: skill.id, approved: skill.approved, userId: skill.userId },
        actorUserId: userId,
        workspaceId: skill.workspaceId ?? null,
        issuer: "skills.execute",
        carriesPodFiles: podFiles.files.length > 0,
      });

      if (skillDecision.decision === "deny") {
        // Operator door: no agent identity reaches it, so a not-enabled skill
        // gets the human refusal ("Nothing ran" + Settings), never a proposal.
        const { resolveNotEnabledRefusal } =
          await import("../services/capabilities/propose-capability-enable.js");
        const refusal = await resolveNotEnabledRefusal({
          capability: {
            kind: "skill",
            id: skill.id,
            name: skill.name,
            approved: skill.approved,
          },
          installed: true,
          reason: skillDecision.reason,
          userId,
          workspaceId: skill.workspaceId ?? null,
          agentUserId: null,
        });
        throw new TRPCError({
          code: "FORBIDDEN",
          message: refusal.message,
        });
      }
      if (skillDecision.decision === "propose") {
        // Don't run — materialize a reviewable capability/run proposal. A
        // pod-wide (null-workspace) skill has no review surface; require approval
        // upfront rather than silently running (safe-by-default).
        if (!skill.workspaceId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Skill is not approved for execution.",
          });
        }
        const proposal = await createPendingProposal({
          userId,
          workspaceId: skill.workspaceId,
          targetType: "capability",
          targetId: skill.id,
          // ONE literal, imported — a private `"run"` here classified every
          // skill run as objectWork, which never expires.
          proposalType: CAPABILITY_RUN_PROPOSAL_TYPE,
          data: {
            capabilityKind: "skill",
            capabilityId: skill.id,
            input: input.input ?? {},
            workspaceId: skill.workspaceId,
            // The key each of its tools is reviewed with (`reviewed-keys.ts`).
            reviewedKeys: await reviewedKeysFor(
              await requiredToolIdsOf(skill.id),
              { userId, verb: skill.name }
            ),
            // The pod files it would send, named for the reviewer (ids only).
            ...(podFiles.files.length > 0 ? { files: podFiles.files } : {}),
          },
          notificationDescription: `Run skill ${skill.name}`,
        });
        return {
          success: false as const,
          proposed: true as const,
          proposalId: proposal.id,
          executionTimeMs: 0,
        };
      }
      if (skillDecision.decision === "dry-run") {
        return {
          success: true as const,
          result: { dryRun: true, skillId: skill.id },
          executionTimeMs: 0,
        };
      }
      // decision === "run" → fall through to execute.

      // THE post-gate runner (`runResolvedSkill`), the one the capability door
      // and an approved proposal use, so nothing a run owes is skipped on this
      // path: the kind routing (a builtin or declarative verb by its tier, a
      // code skill through the one skill door, R2), the pod files read again
      // with a fresh signed URL each and one `file.sent` event per file, the
      // outside media the verb declares held as pod files (`heldMedia`), the
      // write-back and the proven mark. The person's own run carries no agent:
      // an in-skill write is the person's, gated as theirs.
      const { runResolvedSkill } =
        await import("../services/capabilities/execute-capability.js");
      const startedAt = Date.now();
      let outcome: Awaited<ReturnType<typeof runResolvedSkill>>;
      try {
        // Whether a live source is read through this verb: the run is then
        // refused (`runResolvedSkill`, `live-verbs.ts`). This door loads the
        // whole row, so it reads the lock's column beside it.
        const [lock] = await ctx.db
          .select({ live: liveSourceVerbColumn })
          .from(skills)
          .where(eq(skills.id, skill.id));
        // No lock row (the skill vanished): the run is refused, never opened.
        if (!lock) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Skill not found",
          });
        }
        outcome = await runResolvedSkill(
          { ...skill, liveSource: lock.live },
          input.input,
          {
            userId,
            workspaceId: skill.workspaceId ?? null,
          }
        );
      } catch (err) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Skill execution failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      if (outcome.kind === "not_found") {
        throw new TRPCError({ code: "NOT_FOUND", message: outcome.message });
      }
      if (outcome.kind === "deny") {
        throw new TRPCError({ code: "FORBIDDEN", message: outcome.reason });
      }
      const executionTimeMs = Date.now() - startedAt;
      const result: {
        success: boolean;
        result?: unknown;
        error?: string;
        executionTimeMs: number;
        errorClass?: string;
        providerRef?: string;
        reasonCode?: string;
        held?: unknown;
      } =
        outcome.kind === "run"
          ? { success: true, result: outcome.result, executionTimeMs }
          : {
              success: false,
              error: outcome.message,
              executionTimeMs,
              ...(outcome.errorClass ? { errorClass: outcome.errorClass } : {}),
              ...(outcome.providerRef
                ? { providerRef: outcome.providerRef }
                : {}),
              ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
              ...(outcome.held ? { held: outcome.held } : {}),
            };

      // Update execution metadata on success. A box script is only queued
      // here (by the one skill door): it has not run yet.
      if (result.success && !isQueuedBoxRunResult(result.result)) {
        // A run that is done is never turned into a failure by its count.
        await countARun(input.id).catch(() => undefined);
      }

      return result;
    }),

  /**
   * Approve or revoke approval for a skill's execution. Gated in
   * `setSkillApproved` on the skill's scope (`holdsSkillAuthority`): a pod
   * admin for a pod-scoped or unscoped skill whatever space it names, the
   * workspace owner for one that stays in its space. An unapproved skill is refused by the
   * backend/IS executor and is not loaded as an agent tool.
   */
  setApproved: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        approved: z.boolean(),
        /** Proof of presence (W3): turning a verb ON is setup. */
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // One door with `capabilities.setToolEnabled`: same gate, audit, resync.
      const skill = await setSkillApproved({
        userId: requireUserId(ctx.userId),
        skillId: input.id,
        approved: input.approved,
        agentUserId: ctx.agentUserId,
        presence: input.presence ?? null,
        // The capability.enable executor: its approval checked the proof.
        ...(proofCheckedByApproval(ctx)
          ? { presenceChecked: "applyProposalApproval" as const }
          : {}),
        door: "trpc.skills.setApproved",
      });
      return { skill };
    }),

  /** The guides a package brought that wait, off, for this person's switch. */
  guidesOff: protectedProcedure
    .input(z.object({ slug: z.string().min(1).max(300) }))
    .query(async ({ ctx, input }) => {
      const [pack] = await listGuidesOff({
        userId: requireUserId(ctx.userId),
        slug: input.slug,
      });
      return { pack: pack ?? null };
    }),

  /** "Leave them off": a person's act, by the switch's own check. */
  leaveGuidesOff: protectedProcedure
    .input(z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }))
    .mutation(({ ctx, input }) =>
      leaveGuidesOff({
        userId: requireUserId(ctx.userId),
        ids: input.ids,
        agentUserId: ctx.agentUserId,
      })
    ),

  /**
   * Who opened this skill to every space, when and from where; null when
   * nobody did, or the caller may not know (`readSkillOpening`).
   */
  opening: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(({ ctx, input }): Promise<SkillOpening | null> =>
      readSkillOpening({
        skillId: input.id,
        userId: requireUserId(ctx.userId),
      })
    ),

  /** Undo that opening: a person's act, as opening it is. */
  undoOpening: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertHumanSession(
        shareActorFromCtx({ ...ctx, userId: requireUserId(ctx.userId) }),
        "Undoing a skill's opening to every space"
      );
      await undoSkillOpening({
        skillId: input.id,
        userId: requireUserId(ctx.userId),
      });
      return { undone: true as const };
    }),

  /**
   * Install a skill from a URL (SKILL.md or SKILL.toml format)
   *
   * Supports:
   *   - SKILL.md skills (YAML frontmatter)
   *   - SKILL.toml skills (with companion markdown)
   *
   * The `code` field stores the instruction text.
   * `metadata.skillType = 'instruction'` tells the Intelligence Hub
   * to inject this skill's content into the agent system prompt rather
   * than executing it as code.
   */
  installFromUrl: protectedProcedure
    .input(
      z.object({
        url: z.string().url("Must be a valid URL"),
        workspaceId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // Fetch the remote skill file
      let rawContent: string;
      const fetchHeaders = {
        Accept: "text/plain, text/markdown, application/toml, */*",
      };
      try {
        // SSRF guard: validate every hop (including redirects) against internal
        // targets. No credentials are sent, so a small redirect budget preserves
        // the original redirect-following behaviour for skill hosts.
        const res = await safePublicFetch(
          input.url,
          { headers: fetchHeaders, signal: AbortSignal.timeout(30_000) },
          5
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        }
        rawContent = await res.text();
      } catch (err) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Failed to fetch skill from URL: ${err instanceof Error ? err.message : String(err)}`,
        });
      }

      // Parse as SKILL.md or SKILL.toml
      const isToml =
        input.url.endsWith(".toml") ||
        rawContent.trimStart().startsWith("[skill]");

      let parsed;
      if (isToml) {
        // For TOML manifests, try to load a companion SKILL.md at the same URL base.
        // Many SKILL.toml skills store the instruction markdown separately.
        let companionMarkdown: string | undefined;
        // Build companion URL: replace .toml extension, or append .md for extension-less URLs
        const companionUrl = input.url.endsWith(".toml")
          ? input.url.replace(/\.toml$/i, ".md")
          : `${input.url}.md`;
        try {
          const companionRes = await safePublicFetch(
            companionUrl,
            { headers: fetchHeaders, signal: AbortSignal.timeout(30_000) },
            5
          );
          if (companionRes.ok) {
            const ct = companionRes.headers.get("content-type") ?? "";
            // Only accept text responses (markdown, plain text) — reject HTML/JSON/binary
            if (ct.includes("text/") || ct === "") {
              companionMarkdown = await companionRes.text();
              // Sanity check: ignore if it looks like an HTML error page
              if (companionMarkdown.trimStart().startsWith("<!")) {
                companionMarkdown = undefined;
              }
            }
          }
        } catch {
          // Non-fatal — inline instructions in TOML are the fallback
        }
        parsed = parseSkillToml(rawContent, companionMarkdown);
      } else {
        parsed = parseSkillMd(rawContent);
      }

      if (!parsed) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Could not parse the skill file. Expected SKILL.md (YAML frontmatter + markdown) or SKILL.toml format.",
        });
      }

      if (!parsed.instructions.trim()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Skill has no instructions. Please check the skill file content.",
        });
      }

      // Check if a skill with this name already exists for this user+workspace
      const existing = await db.query.skills.findFirst({
        where: and(
          eq(skills.userId, userId),
          eq(skills.workspaceId, input.workspaceId),
          eq(skills.name, parsed.name)
        ),
      });

      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `A skill named '${parsed.name}' is already installed. Delete it first or install under a different name.`,
        });
      }

      // Store skill — instruction content goes in `body` (the canonical doc column).
      // `code` is the executable JS/TS column; instruction skills have none.
      // Persistence + approval gating goes through the ONE governed door
      // (insertSkillGoverned) — never a direct insert with a hardcoded
      // `approved: true` (that was the prompt-injection hole this closes).
      const result = await insertSkillGoverned({
        userId,
        workspaceId: input.workspaceId,
        kind: "instruction",
        scope: await defaultSkillScope(userId, input.workspaceId),
        name: parsed.name,
        description: parsed.description,
        body: parsed.instructions,
        code: null,
        category: "instruction",
        executionMode: "sync",
        metadata: {
          source: parsed.source,
          version: parsed.version,
          installedFromUrl: input.url,
          dependencies: parsed.dependencies,
        },
        auditSource: "install_from_url",
      });

      if (result.status === "denied") {
        throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
      }
      if (result.status === "proposed") {
        return {
          status: "proposed" as const,
          proposalId: result.proposalId,
        };
      }

      return {
        id: result.skill.id,
        name: result.skill.name,
        status: "installed" as const,
        kind: "instruction" as const,
        source: parsed.source,
        version: parsed.version,
      };
    }),

  /**
   * The tools a skill requires (`skill → requires → tool` edges) + the skill.
   * Powers the skill detail page and the editor's tool-attach UI.
   */
  getRequiredTools: protectedProcedure
    .input(z.object({ skillId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const skill = await db.query.skills.findFirst({
        where: and(
          eq(skills.id, input.skillId),
          // Pod-scoped: any user. User/workspace-scoped: owner only. Same floor
          // as skills.get — without it, any skillId leaks its required-tool edges.
          or(eq(skills.scope, "pod"), eq(skills.userId, userId))
        ),
      });
      if (!skill)
        throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
      const edges = await getLinksFor(userId, "skill", input.skillId);
      const toolIds = edges
        .filter((e) => e.linkType === "requires" && e.toType === "tool")
        .map((e) => e.toId);
      const requiredTools = toolIds.length
        ? await db.select().from(tools).where(inArray(tools.id, toolIds))
        : [];
      return { skill, tools: requiredTools.map((t) => toolForReader(t)) };
    }),

  /**
   * Replace the set of tools a skill requires. Diffs against existing `requires`
   * edges — adds new, removes dropped. (One skill ↔ many tools.) Idempotent.
   */
  setRequiredTools: protectedProcedure
    .input(
      z.object({
        skillId: z.string().uuid(),
        toolIds: z.array(z.string().uuid()),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const skill = await db.query.skills.findFirst({
        where: and(
          eq(skills.id, input.skillId),
          // Visibility floor before editing the skill's `requires` edges —
          // same lookup as getRequiredTools / skills.get.
          or(eq(skills.scope, "pod"), eq(skills.userId, userId))
        ),
      });
      if (!skill)
        throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
      // Seeing a pod skill is not owning it (F6). The definition applier
      // re-seeds the catalog's own skills on re-install.
      if (!isDefinitionApplier(ctx)) await assertMayChangeSkill(userId, skill);

      // Adding a tool to a rule for the whole pod widens what every agent of
      // the pod does under it: asked as an edit is (`update`). Taking tools
      // away is its own person's.
      if (
        !isDefinitionApplier(ctx) &&
        (await podWideRuleChangeNeedsAPodAdmin(skill, userId))
      ) {
        const had = new Set(
          (await getLinksFor(userId, "skill", input.skillId))
            .filter((e) => e.linkType === "requires" && e.toType === "tool")
            .map((e) => e.toId)
        );
        if (input.toolIds.some((t) => !had.has(t)))
          throw new TRPCError({
            code: "FORBIDDEN",
            message: POD_WIDE_RULE_CHANGED_BY_A_POD_ADMIN,
          });
      }

      await replaceSkillRequiredTools({
        userId,
        skill,
        toolIds: input.toolIds,
      });
      return { skillId: input.skillId, toolIds: input.toolIds };
    }),
});
