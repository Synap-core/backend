/**
 * MCP tool handlers — capture domain.
 *
 * Split out of `adapter.ts`'s single switch (router-decomposition Wave 7).
 * Each export is a `Partial<Record<toolName, handler>>` merged into the
 * combined dispatch map in `adapter.ts`. Behavior is byte-identical to the
 * original `case` blocks — only the wrapping (switch case → object entry,
 * captured locals → `ctx` fields) changed.
 */

import {
  captureExecuteRoutingHints,
  deriveWorkspacePlacementView,
  type CapturePlacement,
  type CaptureStructureRouting,
  type IsFailureAction,
} from "@synap-core/types";
import { createHubProtocolCallerContext } from "../../hub-protocol/utils.js";
import { shortenTitle } from "@synap-core/types/titles";
import {
  TITLE_HARD_MAX,
  lintTitle,
  titleTooLongReason,
  type TitleLintIssue,
} from "@synap-core/types/titles";
import { titleSourceFromProperties } from "../../hub-protocol/write-receipt.js";
import {
  db,
  entities,
  eq,
  and,
  isNull,
  resolveIdentity,
  extractIdentitySignals,
  IDENTITY_SIGNAL_PROPERTY_KEYS,
  resolveProjectPlacement,
} from "@synap/database";
import { resolveCaptureProjectRef } from "../../../services/capture-agent/resolve-capture-project.js";
import { logger } from "../../hub-protocol/rest/_shared.js";
import { toolError } from "../tool-errors.js";
import { upsertKnowledgeKey } from "../../../services/knowledge/write-knowledge-key.js";
import type { AiFailureClass } from "../../../utils/ai-failure.js";
import { describeDegradedCapture } from "../../../services/capture-agent/capture-degraded-guidance.js";
import { ownerPrivateVisibleWhere } from "../../../utils/user-visible-where.js";
import { accessScopeWhere } from "../../../utils/project-scope.js";
import { validateCaptureGraphRefs } from "../../hub-protocol/rest/_capture-graph-dedup.js";
import {
  newProcessFlowId,
  openProcessChannel,
} from "../../../services/messaging/open-process-channel.js";
import {
  readCaptureFollowUp,
  CAPTURE_FOLLOW_UP_FALLBACK,
} from "../../capture-follow-up.js";
import {
  ok,
  requireScope,
  type CaptureScope,
  type CaptureWriteReceipt,
  CAPTURE_CROSSKIND_PRECHECK_MAX,
  normalizeCaptureText,
  hasDurableText,
  hasDurableEntity,
  captureRejected,
  listMemberWorkspacesForAgent,
  type McpToolContext,
  type CallToolResult,
  type McpHandlerMap,
} from "./shared.js";
import type { ToolArgs } from "../define-tool.js";
// Static, NOT part of the dynamic `submit-capture-graph` import in the graph
// branch: a pure helper there would be stubbed away by any `vi.mock` of that
// module, exactly where a test believes it is exercising the door.
import {
  captureStatusForReceiptState,
  materializedReceiptState,
} from "../../../services/capture-agent/capture-receipt-state.js";
import { readStoredProposalScope } from "../../../services/capture-agent/stored-capture-scope.js";
import {
  routeSingleEntityCapture,
  captureStatusForCreateState,
} from "../../../services/capture-agent/single-entity-create.js";
import { createEntityData } from "./entity.js";
import { withSimilarWarning } from "../../../services/document-siblings/find-siblings.js";
import {
  plannedDocuments,
  readWhyNew,
  reasonWithWhyNew,
  recordBodies,
  siblingGate,
} from "./document-siblings.js";
import {
  CAPTURE_PLAN_KEYS,
  captureInputKeyProblems,
  captureSkillStepProblems,
} from "../../../services/capture-agent/capture-plan.js";
import { captureDryRunReply } from "../../../services/capture-agent/capture-dry-run-reply.js";
import { findLinkByMatches } from "../../../services/capture-agent/capture-table-links.js";
import {
  expandCaptureTable,
  linkByValues,
  parseCaptureTable,
  tableHasUnlinkedCells,
  type ExpandedCaptureTable,
} from "../../../services/capture-agent/capture-table.js";
import { buildImportTitle } from "../../../import/import-title.js";
import type { PendingTextMatch } from "../../../utils/pending-capture-dedup.js";
import type { StartWorkOffers } from "../../../services/routing/start-work-offers.js";

/** How many new entity titles the pending text scan reads, and how many matches it returns. */
const PENDING_MATCH_TITLES = 5;
const PENDING_MATCH_LIMIT = 5;

/**
 * The caller's own pending proposals whose text looks like the graph's new
 * entities: one scan per titled new entity (the first
 * {@link PENDING_MATCH_TITLES}), each proposal kept once at its best score,
 * and only a pending create of the same kind as the scanned entity.
 */
export async function findCapturePendingMatches(
  scan: (query: string) => Promise<PendingTextMatch[]>,
  graphEntities: Array<Record<string, unknown>>
): Promise<PendingTextMatch[]> {
  const scanned = graphEntities
    .filter((e) => !e.existingEntityId)
    .map((e) => ({
      title: typeof e.title === "string" ? e.title.trim() : "",
      profileSlug: typeof e.profileSlug === "string" ? e.profileSlug : null,
    }))
    .filter((e) => e.title.length > 0)
    .slice(0, PENDING_MATCH_TITLES);
  const best = new Map<string, PendingTextMatch>();
  for (const { title, profileSlug } of scanned) {
    for (const match of await scan(title)) {
      // A twin is a pending create of the same kind: a summary-only row (a
      // deploy approval) or another kind's create sharing one word is noise.
      if (match.profileSlug !== profileSlug) continue;
      const seen = best.get(match.proposalId);
      if (!seen || match.score > seen.score) best.set(match.proposalId, match);
    }
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, PENDING_MATCH_LIMIT);
}

/** The receipt's advice block; the proposal this call returned is not its own match. */
export function pendingMatchesAdvice(
  matches: PendingTextMatch[],
  proposalId: string | undefined
): { pendingMatches?: PendingTextMatch[]; pendingMatchesHint?: string } {
  const others = matches.filter((m) => m.proposalId !== proposalId);
  return others.length
    ? {
        pendingMatches: others,
        pendingMatchesHint:
          "Advice only, nothing was refused: these of your pending proposals look like this capture. If one is the same thing, revise it (synap_revise_proposal) or reject the extra one rather than keeping both.",
      }
    : {};
}

/**
 * An `entities[]` item named the way the caller knows it: its own `ref`, else
 * its position (and title). The auto-assigned ref (`e0`) is never shown — the
 * caller never sent it (ticket 8215c66a).
 */
function entityNamed(
  e: Record<string, unknown>,
  index: number,
  callerRef: unknown
): string {
  if (typeof callerRef === "string" && callerRef)
    return `entity '${callerRef}'`;
  const title =
    typeof e.title === "string" && e.title
      ? ` ("${shortenTitle(e.title, 60)}")`
      : "";
  return `entities[${index}]${title}`;
}

/** The field names an entity is often sent with that this door does not read. */
function misnamedFieldHint(e: Record<string, unknown>): string {
  const hints: string[] = [];
  for (const k of ["type", "kind"] as const) {
    if (typeof e[k] === "string" && e[k]) {
      hints.push(
        `you sent \`${k}: "${String(e[k])}"\`: the field is \`profileSlug\``
      );
    }
  }
  if (e.key !== undefined && e.ref === undefined) {
    hints.push("`key` is not read: name an entity with `ref`");
  }
  return hints.length > 0 ? ` (${hints.join("; ")})` : "";
}

/**
 * What work can start from what this capture LANDED (plan 1fb5ec9a §3.3, D6):
 * the best-matching process, then a blank job about it, read within the
 * caller's floor (`services/routing/start-work-offers.ts`). Only for a capture
 * that landed; a proposed one gets its offers on approval. Never throws.
 */
async function landedCaptureOffers(
  ctx: McpToolContext,
  input: {
    entityIds: readonly string[];
    workspaceId: string | null | undefined;
    intentText?: string;
    callerCtx?: Record<string, unknown>;
  }
): Promise<StartWorkOffers> {
  const { loadStartWorkOffers } =
    await import("../../../services/routing/start-work-offers.js");
  // A service key stays in its space: its lens is the one the matcher reads.
  const lens = ctx.confinedWorkspaceId ?? input.workspaceId ?? null;
  const callerCtx =
    input.callerCtx ??
    ((await createHubProtocolCallerContext(
      ctx.userId,
      ctx.apiKeyScopes,
      lens,
      undefined,
      ctx.sessionId,
      ctx.agentUserId,
      ctx.keyType,
      ctx.keyWorkspaceId
    )) as unknown as Record<string, unknown>);
  return loadStartWorkOffers({
    ctx: callerCtx,
    viewer: { userId: ctx.userId, roster: false },
    landed: input.entityIds.map((id) => ({
      kind: "entity",
      id,
      role: "created" as const,
    })),
    workspaceId: lens,
    ...(input.intentText ? { intentText: input.intentText } : {}),
  });
}

const captureHandler = async (
  ctx: McpToolContext<ToolArgs<"synap_capture">>
): Promise<CallToolResult> => {
  const {
    toolName,
    args,
    userId,
    apiKeyScopes,
    agentUserId,
    sessionId,
    requestedWorkspaceId,
    confinedWorkspaceId,
    workspaceAccessible,
  } = ctx;
  requireScope(apiKeyScopes, "mcp.write", toolName);

  const whyNew = readWhyNew(args.whyNew);
  const captureRawText = args.text ?? "";
  const captureNormalizedText = normalizeCaptureText(captureRawText);
  // `table` (ticket a8884743): rows of ONE kind as columns, expanded here into
  // the SAME entities[] + relations[] graph (one proposal); `linkBy` cells
  // become links to existing entities matched exactly. Refused whole, every
  // problem at once, when its shape is wrong or it exceeds the row cap.
  let captureTable: ExpandedCaptureTable | null = null;
  if (args.table !== undefined) {
    const parsed = parseCaptureTable(args.table);
    if (!parsed.ok) {
      return ok({
        ...(args.validate === true ? { status: "invalid", dryRun: true } : {}),
        error: parsed.problems.join("; "),
        problems: parsed.problems,
        ...(parsed.limit ? { limit: parsed.limit } : {}),
      });
    }
    const { table } = parsed;
    const matches = await Promise.all(
      table.linkBy.map((linkBy) =>
        findLinkByMatches(db, {
          userId,
          linkBy,
          values: linkByValues(table, linkBy),
        })
      )
    );
    captureTable = expandCaptureTable(table, matches);
  }
  const tableReply = captureTable
    ? {
        table: captureTable.report,
        ...(tableHasUnlinkedCells(captureTable.report)
          ? {
              tableNote:
                "Some linkBy cells matched no entity (`unmatched`) or several (`ambiguous`): those rows are written without that link. Fix the cell and re-send, or link them afterwards with synap_link_entities.",
            }
          : {}),
      }
    : {};
  const captureEntities: Array<Record<string, unknown>> = [
    ...(args.entities ?? []),
    ...(captureTable?.entities ?? []),
  ];
  const captureRelations: Array<Record<string, unknown>> = [
    ...(args.relations ?? []),
    ...(captureTable?.relations ?? []),
  ];
  // Every plan step array (`CAPTURE_PLAN_KEYS`, the list the REST door reads
  // too): each item is an object (the input parse), validated in full — refs,
  // cycles, limits, ownership, evidence — by the shared preflight.
  const capturePlanRaw = Object.fromEntries(
    CAPTURE_PLAN_KEYS.map((key) => [key, args[key] ?? []])
  ) as Record<(typeof CAPTURE_PLAN_KEYS)[number], unknown[]>;
  // A teaching skill needs its `slug` — the ONE authoring rule
  // `synap_create_skill` applies — or nothing is filed.
  const capturePlanShapeProblems: string[] = captureSkillStepProblems(
    capturePlanRaw.skills
  );
  const capturePlan = capturePlanRaw as unknown as NonNullable<
    Parameters<
      typeof import("../../../services/capture-agent/submit-capture-graph.js").submitCaptureGraph
    >[0]["plan"]
  >;
  const capturePlanStepCount = Object.values(capturePlanRaw).reduce(
    (n, items) => n + items.length,
    0
  );
  // Project NAME-ref (piece D): an agent may name a project instead of
  // knowing its UUID (`projectName`, or `project: { name }`). Resolved HERE,
  // once, before either lane runs and before any intake room is opened, via
  // the one resolver (EXACT slug match on the caller's OWN projects). No match
  // REFUSES the whole capture naming the closest projects — the same refusal
  // an unknown projectId gets (B9e); it used to write everything unlinked (the
  // graph lane) or drop the name silently (the text lane). An explicit
  // `projectId` wins over a name.
  // A blank name ("" is a string to the schema) names no project.
  const captureProjectName = args.projectName?.trim() ? args.projectName : null;
  const captureProjectId = args.projectId
    ? args.projectId
    : captureProjectName
      ? (
          await resolveCaptureProjectRef(db, {
            userId,
            projectName: captureProjectName,
          })
        ).projectId
      : null;

  /**
   * THE SCOPE THE RECEIPT REPORTS on the project axis.
   *
   * `captureProjectId` is only what the CALLER pinned (rung 1). Every receipt
   * below echoed it raw, so a capture made inside a session that IS scoped to a
   * project reported `scope.projectId: null` — while the proposal row it filed
   * carried the right project, because `insertPendingProposal` derives it from
   * the session at the SSOT insert (Wave A). Receipt and row disagreed.
   *
   * Derived through the SAME one door the write path uses
   * (`resolveProjectPlacement`, rung 1 explicit pin → rung 2 session), so the
   * two can never fork. Rungs 3/4 (channel / relational gravity) are NOT run
   * here: those resolve inside the write itself, and the applied lane already
   * prefers the LINKED outcome it reports back.
   *
   * PLACEMENT IS UNCHANGED: this value feeds the receipt echo only. What is
   * forwarded to `submitCaptureGraph` / `execute` is still the caller's pin.
   */
  const scopeProjectId =
    (
      await resolveProjectPlacement(db, {
        userId,
        explicitProjectId: captureProjectId,
        ...(sessionId ? { sessionId } : {}),
      })
    ).projectId ?? null;

  // `global` is the pod-wide RUNBOOK lane — a keyed text doc, not entities.
  // Mixing it with a structured payload has no meaning; say so rather than
  // silently dropping one of the two.
  if (
    args.global === true &&
    (captureEntities.length > 0 || capturePlanStepCount > 0)
  ) {
    return ok({
      error:
        "global:true is the pod-wide runbook lane and takes `text` only. Send the runbook text on its own call, or drop `global` to capture entities[].",
    });
  }

  // `fromAnswer` rides ONE decision through the typed door, or nothing is
  // written: the other lanes would drop the person's words.
  if (args.fromAnswer) {
    const route = routeSingleEntityCapture({
      entities: captureEntities as Parameters<
        typeof routeSingleEntityCapture
      >[0]["entities"],
      relationCount: captureRelations.length,
      planStepCount: capturePlanStepCount,
      text: captureNormalizedText,
    });
    if (
      args.validate === true ||
      args.global === true ||
      route.route !== "typed-create" ||
      route.args.profileSlug !== "decision"
    ) {
      const { refuseCitedAnswer } =
        await import("../../../services/decisions/cited-answer.js");
      return ok({ ...refuseCitedAnswer("FROM_ANSWER_INVALID") });
    }
  }

  // ══ STRUCTURED / GRAPH BRANCH ═══════════════════════════════════════════
  // Reaches the SAME core `POST /api/hub/capture/graph` calls — the mature,
  // idempotent `submitCaptureGraph` (within-batch collapse → identity dedup →
  // one `import.graph` proposal). The adapter-side work is only the ref
  // validation the HTTP door does in its handler (the core documents that
  // callers MUST have validated refs) and the membership check
  // `resolveActingContext` performs there.
  //
  // `text` sent ALONGSIDE `entities[]` is not dropped: the structured payload
  // wins (it is the precise one) and the raw text rides along as `rawSource`
  // provenance on the proposal, where the reviewer can see it.
  if (captureEntities.length > 0 || capturePlanStepCount > 0) {
    // Refs must be unique, and every relation ref must name an entity in
    // this call — fail loud, exactly like the HTTP door: a dangling ref would
    // silently drop the link at materialization time.
    //
    // DRIFT vs the old `synap_capture_graph`: `ref` is now OPTIONAL. A single
    // structured entity should not have to invent a local id. Auto-assign is
    // DOOR-LOCAL (it runs before the shared uniqueness/dangling validation);
    // `explicitRefs` only guards the minted ids against collision (a
    // duplicate EXPLICIT ref is caught by `validateCaptureGraphRefs` below).
    const explicitRefs = new Set<string>();
    for (const e of captureEntities) {
      if (typeof e.ref === "string" && e.ref) explicitRefs.add(e.ref);
    }
    let autoRefSeq = 0;
    const graphEntities: Array<Record<string, unknown> & { ref: string }> =
      captureEntities.map((e) => {
        if (typeof e.ref === "string" && e.ref) return { ...e, ref: e.ref };
        let candidate = `e${autoRefSeq++}`;
        while (explicitRefs.has(candidate)) candidate = `e${autoRefSeq++}`;
        explicitRefs.add(candidate);
        return { ...e, ref: candidate };
      });
    // EVERY structural problem is collected and returned at once — one error
    // per retry made an agent fix a graph one ref at a time. `error` stays the
    // human sentence (all problems joined); `problems`, `issues` and
    // `declaredRefs` are additive.
    const dryRun = args.validate === true;
    const problems: string[] = [
      ...capturePlanShapeProblems,
      // On the RAW items: the operations builder keeps only the fields it
      // knows. `updateExisting` has its own refusal below.
      ...captureInputKeyProblems({
        entities: (args.entities ?? []).map(
          ({ updateExisting: _refusedBelow, ...item }) => item
        ),
        relations: args.relations ?? [],
        plan: capturePlanRaw,
      }),
    ];
    graphEntities.forEach((e, i) => {
      // Named the way the CALLER knows it: its own `ref`, else its position
      // and title — never the auto-assigned `e0` it never sent (8215c66a).
      const named = entityNamed(e, i, captureEntities[i]?.ref);
      if (typeof e.profileSlug !== "string" || !e.profileSlug) {
        problems.push(
          `${named} needs a \`profileSlug\` — discover slugs with synap_list_profiles${misnamedFieldHint(captureEntities[i] ?? e)}`
        );
      }
      if (typeof e.title === "string" && e.title.length > TITLE_HARD_MAX) {
        problems.push(`${named}: ${titleTooLongReason(e.title.length)}`);
      }
    });
    // The title rubric per entity — stored as sent, reported so the writer
    // can rewrite. Same rubric as the create_entity receipt.
    const titleLint = graphEntities.flatMap((e) => {
      if (typeof e.title !== "string") return [];
      const issues: TitleLintIssue[] = lintTitle(e.title, {
        kind: typeof e.profileSlug === "string" ? e.profileSlug : null,
        source:
          titleSourceFromProperties(
            e.properties as Record<string, unknown> | undefined
          ) ?? null,
      });
      return issues.length ? [{ ref: e.ref, title: e.title, issues }] : [];
    });
    // Relation SHAPE (sourceRef/targetRef/type presence) stays door-local —
    // MCP-specific message with the field names the agent must supply.
    const shapedRelations: Array<{
      sourceRef: string;
      targetRef: string;
      type: string;
    }> = [];
    captureRelations.forEach((r, i) => {
      if (
        typeof r.sourceRef !== "string" ||
        typeof r.targetRef !== "string" ||
        typeof r.type !== "string" ||
        !r.type
      ) {
        problems.push(
          `relations[${i}] needs \`sourceRef\`, \`targetRef\` and \`type\``
        );
      } else {
        shapedRelations.push({
          sourceRef: r.sourceRef,
          targetRef: r.targetRef,
          type: r.type,
        });
      }
    });
    // SHARED: ref-uniqueness + dangling-relation (the one door both surfaces
    // run). Rendered here with MCP's own wording (the extra "same call" hint).
    const refReport = validateCaptureGraphRefs(graphEntities, shapedRelations);
    for (const issue of refReport?.issues ?? []) {
      problems.push(
        issue.kind === "duplicate-ref"
          ? `duplicate entity ref: ${issue.ref}`
          : `relation references an unknown ref: ${issue.sourceRef} -> ${issue.targetRef}. Every ref must belong to an entity in the same call.`
      );
    }
    if (problems.length > 0) {
      return ok({
        ...(dryRun ? { status: "invalid", dryRun: true } : {}),
        error: problems.join("; "),
        problems,
        ...(refReport
          ? { issues: refReport.issues, declaredRefs: refReport.declaredRefs }
          : {}),
      });
    }

    // A table with no summary of the caller's is titled by what approving it
    // creates ("Import 57 expenses and 55 links, linking 50 already in your
    // pod"), through the one import-title derivation, never by its first row.
    const tableSummary = captureTable
      ? buildImportTitle([
          ...graphEntities.map((e) => ({
            op: "create_entity",
            profileSlug: e.profileSlug,
            existingEntityId: e.existingEntityId,
          })),
          ...shapedRelations.map(() => ({ op: "create_relation" })),
        ])
      : null;

    // The RAW requested id, not the dropped-on-failure lens: a placement pin
    // must fail loud (Forbidden, below) rather than silently land pod-wide.
    const graphWsId = requestedWorkspaceId ?? null;
    const graphScope: CaptureScope = {
      workspaceId: graphWsId,
      projectId: scopeProjectId,
      sessionId: sessionId ?? null,
    };

    // ── REJECT: no-durable-content ───────────────────────────────────────
    if (
      capturePlanStepCount === 0 &&
      !graphEntities.some((e) => hasDurableEntity(e))
    ) {
      return captureRejected({
        reason: "no-durable-content",
        scope: graphScope,
        message:
          "Nothing storable was sent — every entity was empty. Give each one at least a `title`, or `properties` (email / phone / website are strongest: they also dedup), or a `content` body, or an `existingEntityId` to link to.",
      });
    }

    // ── REJECT: already-known ────────────────────────────────────────────
    // Fires ONLY when the call would be a pure no-op: a SINGLE entity, no
    // relations, carrying nothing beyond its own identity signals, whose
    // strong signal (email/phone/website/handle/external-id — `extractIdentitySignals`
    // reads `website`, never a bare `url`) already resolves to
    // an existing entity. Anything richer is an ENRICHMENT or a LINK and is
    // let through — `submitCaptureGraph` reuses the existing row instead of
    // minting a duplicate, so there is nothing left to guard there.
    //
    // TITLE SIMILARITY NEVER REJECTS: no `name`/`userScope` is passed here,
    // so only the strong (globally-unique) path of the resolver runs.
    // Same-title-across-kinds stays advisory (crossKindCandidates, below).
    if (
      graphEntities.length === 1 &&
      captureRelations.length === 0 &&
      capturePlanStepCount === 0
    ) {
      const only = graphEntities[0];
      const onlyProps =
        only.properties &&
        typeof only.properties === "object" &&
        !Array.isArray(only.properties)
          ? (only.properties as Record<string, unknown>)
          : {};
      const onlySignals = extractIdentitySignals(onlyProps, {
        kind: only.profileSlug as string | undefined,
      });
      // `IdentitySignal.type` is a plain string upstream — index the
      // strong-signal key map through a widened view rather than casting the
      // signal type, so an unknown atom yields no keys instead of throwing.
      const signalKeyMap = IDENTITY_SIGNAL_PROPERTY_KEYS as Record<
        string,
        string[] | undefined
      >;
      const signalKeys = new Set(
        onlySignals.flatMap((s) => signalKeyMap[s.type] ?? [])
      );
      const carriesOnlyIdentity =
        !only.existingEntityId &&
        Object.keys(onlyProps).every((k) => signalKeys.has(k)) &&
        !hasDurableText(normalizeCaptureText(only.content)) &&
        !hasDurableText(normalizeCaptureText(only.description)) &&
        !(Array.isArray(only.facets) && only.facets.length > 0);
      if (onlySignals.length > 0 && carriesOnlyIdentity) {
        try {
          const known = await resolveIdentity(db, {
            userId,
            kindSlug: only.profileSlug as string,
            signals: onlySignals,
          });
          if (known.match === "strong" && known.entity) {
            // A BETTER TITLE is new information. The existing row may be
            // titled by its own signal ("ada@acme.com"); rejecting a call
            // that supplies "Ada Lovelace" would discard the improvement.
            const incomingTitle = normalizeCaptureText(only.title);
            const titleIsNew =
              hasDurableText(incomingTitle) &&
              incomingTitle !== normalizeCaptureText(known.entity.title ?? "");
            if (!titleIsNew) {
              // SECURITY: the STRONG path is deliberately pod-GLOBAL and
              // unscoped (frozen policy: one subject per email/phone), so
              // `known.entity` may belong to another user. Dedup still
              // applies pod-wide, but the matched row's CONTENT must not
              // leak — the same rule `buildIdentityResolveResponse` encodes.
              // Probe visibility here; when invisible, reject WITHOUT the
              // title/kind/id (no id ⇒ `ok()` emits no `/open/` link).
              const visible = await db.query.entities.findFirst({
                columns: { id: true },
                where: and(
                  eq(entities.id, known.entity.id),
                  isNull(entities.deletedAt),
                  // Owner-gate NULL-ws (mirrors the shared response builder)
                  // — a global strong signal must not leak a pod-wide
                  // owner-private dup's title/kind/id cross-tenant.
                  ownerPrivateVisibleWhere(
                    entities.workspaceId,
                    entities.userId,
                    userId
                  )
                ),
              });
              if (!visible) {
                return captureRejected({
                  reason: "already-known",
                  scope: graphScope,
                  message:
                    "An entity with this exact identity already exists in this pod and the call carried nothing new, so nothing was written. " +
                    "This is a correct outcome, not an error — do not retry it. To add information, send it here as content / extra properties / relations.",
                });
              }
              return captureRejected({
                reason: "already-known",
                scope: graphScope,
                message:
                  `A ${known.entity.type} with this exact identity already exists ("${known.entity.title ?? known.entity.id}") and the call carried nothing new, so nothing was written. ` +
                  "This is a correct outcome, not an error — do not retry it. To add information, either send it here as content / extra properties / relations (it will enrich the existing entity, not duplicate it) or call synap_update_entity on the id below.",
                extra: {
                  entityId: known.entity.id,
                  existing: {
                    id: known.entity.id,
                    title: known.entity.title,
                    profileSlug: known.entity.type,
                  },
                },
              });
            }
          }
        } catch (err) {
          // Best-effort: a lookup failure must never block a write.
          logger.warn({ err }, "capture: already-known pre-check failed");
        }
      }
    }

    // ── ADVISORY (never a reject): Wave-0 crossKindCandidates ────────────
    // Same title under a DIFFERENT kind — §2.3's `links.proposed` slot. A
    // link SUGGESTION for the agent/reviewer, never an auto-merge.
    const crossKindLinks: Array<{
      ref: string;
      candidateId: string;
      title: string | null;
      profileSlug: string;
      reason: string;
    }> = [];
    if (graphEntities.length <= CAPTURE_CROSSKIND_PRECHECK_MAX) {
      // Owner-gated READ floor (not bare userVisibleWhere) so weak
      // cross-kind fuzzy matches never surface another tenant's NULL-ws row.
      const visibleScope = accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
        facetLens: true,
      });
      for (const e of graphEntities) {
        if (e.existingEntityId) continue;
        const candidateTitle = normalizeCaptureText(e.title);
        if (!candidateTitle) continue;
        try {
          const res = await resolveIdentity(db, {
            userId,
            kindSlug: e.profileSlug as string,
            name: candidateTitle,
            signals: extractIdentitySignals(
              e.properties as Record<string, unknown> | undefined,
              { kind: e.profileSlug as string | undefined }
            ),
            userScope: visibleScope,
          });
          // A same-title row is also a name candidate; a row that only owns
          // one of this item's strong signals (a company whose website the
          // person carries) is not — the resolver keeps them apart.
          for (const cand of res.crossKindCandidates) {
            crossKindLinks.push({
              ref: e.ref,
              candidateId: cand.id,
              title: cand.title,
              profileSlug: cand.type,
              reason: res.candidates.some((c) => c.id === cand.id)
                ? "same title across kinds"
                : "same identity signal across kinds",
            });
          }
        } catch (err) {
          logger.warn({ err }, "capture: cross-kind pre-check failed");
        }
      }
    }

    // Membership gate — the HTTP door does this via resolveActingContext.
    // Without it an MCP key could queue a proposal in a foreign lens. The
    // verdict was already computed once at the top of this function.
    if (graphWsId && !workspaceAccessible) {
      // ACTIONABLE, not a dead-end: adopt the same disambiguation shape
      // `rejectMissingWriteWorkspace`/`synap_set_workspace_focus` already
      // return — a bare "Forbidden" left the agent with nowhere to go.
      const available = await listMemberWorkspacesForAgent(userId);
      return ok({
        error: `Forbidden: no access to workspace ${graphWsId}`,
        availableWorkspaces: available,
      });
    }
    // REFUSE `updateExisting` on THIS lane — do not accept and discard.
    //
    // The structured `entities[]` lane materializes through
    // `submitCaptureGraph` -> `CompositeProposalOperation`, and that op union
    // has NO update arm: `materializeCompositeGraph` can create or LINK, never
    // patch. So an `updateExisting: true` here was accepted by the schema,
    // dropped by the projection at `submit-capture-graph.ts` (which rebuilds
    // each op field-by-field), and the entity was LINKED — its extracted
    // properties discarded — while the receipt reported `applied`. Verified
    // live on 2026-09-04: the target's `version` stayed 1 and no property was
    // written, for a call the agent was told succeeded.
    //
    // A receipt that says `applied` for a write that dropped its payload is
    // worse than a refusal, so this refuses BY NAME and points at the lane that
    // does support it (the `text` lane routes to `capture.execute`, which owns
    // `applyCaptureUpdateOps`). Teaching the composite materializer to patch is
    // a real feature, not a wiring fix — until it exists, this door says so.
    const updateAsks = captureEntities.filter(
      (e) => (e as { updateExisting?: unknown }).updateExisting === true
    );
    if (updateAsks.length > 0) {
      return ok({
        status: "denied",
        reason:
          `${updateAsks.length} of your entities asked for updateExisting, but the structured entities[] lane cannot patch — ` +
          "it materializes through a composite graph whose operations can only create or link, so the properties you sent would be DISCARDED and you would be told it succeeded. " +
          "To patch an existing entity, either send this as `text` (that lane routes to the update-capable door and will patch a confident identity match that carries new facts), " +
          "or call synap_update_entity directly with the entityId and the fields to change.",
        failure: {
          clause: "entities[].updateExisting",
          reason: "this lane can create or link, never patch",
        },
      });
    }

    // ── REFUSE a new version of an existing document ─────────────────────
    // The long bodies and the plan's documents, by the rule of
    // `synap_create_document`. The graph is one request, so one refused
    // document refuses the call; a dry run hears it too. Two versions sent in
    // the SAME call are not compared with each other.
    const siblings = await siblingGate(
      ctx,
      [
        ...recordBodies(ctx, graphEntities),
        ...plannedDocuments(ctx, capturePlanRaw.documents),
      ],
      whyNew,
      { nameTitles: true }
    );
    if (siblings.refusal) return siblings.refusal;

    // ── DRY RUN (`validate: true`) ───────────────────────────────────────
    // Every validator above has run (shape, refs, no-durable-content,
    // already-known, membership, updateExisting) — each non-writing. Stop
    // here, before `submitCaptureGraph`, and add the checks that otherwise run
    // only inside the write: relation slugs (the SAME validator the capture
    // lanes use, whose message names the valid slugs) and, per NEW entity, the
    // profile + property validators `submitCaptureGraph`'s preflight calls.
    // Problems come back in the real call's shapes: `relationsFailed[]` (as a
    // `partial` write reports them) and `invalidEntities[]` (as
    // `CaptureGraphValidationError` carries them). Nothing is written.
    if (dryRun) {
      // The SAME collapse → ops builder → preflight a real submit runs
      // (exported from submit-capture-graph, never re-implemented here), plus
      // relation slugs through the one relation vocabulary validator.
      const { dryRunCaptureGraph } =
        await import("../../../services/capture-agent/submit-capture-graph.js");
      const checked = await dryRunCaptureGraph(db, {
        userId,
        workspaceId: graphWsId,
        entities: graphEntities as unknown as Parameters<
          typeof dryRunCaptureGraph
        >[1]["entities"],
        relations: shapedRelations,
        ...(capturePlanStepCount > 0 ? { plan: capturePlan } : {}),
      });
      return ok({
        ...captureDryRunReply(checked),
        scope: graphScope,
        ...tableReply,
        // What the review card will be titled when the caller sent no summary.
        ...(tableSummary && !args.summary ? { summary: tableSummary } : {}),
        // Advisory: a title the rubric flags still writes, so it never makes
        // the dry run `invalid` — it is here to be fixed before sending.
        ...(titleLint.length ? { titleLint } : {}),
        ...(crossKindLinks.length
          ? { links: { proposed: crossKindLinks } }
          : {}),
      });
    }

    // ── ONE PLAIN ENTITY → the TYPED CREATE door ─────────────────────────
    // A single entity with no relation, plan step, link or text provenance is
    // not a graph: it is filed the way `synap_create_entity` files it (a
    // `create` proposal on target `entity`, "Create Decision ..."), so the
    // review queue stops filling with `import.graph` requests. The write is the
    // typed door's own (`createEntityData`): its dedup, governance, facets,
    // long-content-to-document and placement. Everything that cannot ride it
    // stays on the graph below; the reasons are in `routeSingleEntityCapture`.
    const singleRoute = routeSingleEntityCapture({
      entities: graphEntities,
      relationCount: captureRelations.length,
      planStepCount: capturePlanStepCount,
      text: captureNormalizedText,
    });
    if (singleRoute.route === "typed-create") {
      const createReason = reasonWithWhyNew(args.summary, whyNew);
      const created = await createEntityData({
        ...ctx,
        args: {
          ...singleRoute.args,
          // The typed door files into a project only for a truthy id.
          projectId: captureProjectId ?? undefined,
          ...(createReason ? { reasoning: createReason } : {}),
          ...(args.fromAnswer ? { fromAnswer: args.fromAnswer } : {}),
        },
      });
      if (created.status === "refused") return ok(created);
      const createReceipt = (created.writeReceipt ?? {}) as {
        state?: "pending" | "applied" | "partial" | "no_effect";
        projectId?: string;
        effectiveWorkspaceId?: string | null;
      };
      const state = createReceipt.state;
      const createdId = typeof created.id === "string" ? created.id : undefined;
      const createdProposalId =
        typeof created.proposalId === "string" ? created.proposalId : undefined;
      // Scope is READ OFF what the write stored (as the graph lane does): a
      // proposal row carries the session and project its insert derived.
      let createdScope: CaptureScope = {
        workspaceId: createReceipt.effectiveWorkspaceId ?? null,
        projectId: createReceipt.projectId ?? scopeProjectId,
        sessionId: sessionId ?? null,
      };
      if (state === "pending" && createdProposalId) {
        const stored = await readStoredProposalScope(db, {
          userId,
          proposalIds: [createdProposalId],
        });
        if (stored.status === "read") createdScope = stored.scope;
      }
      let createPendingMatches: PendingTextMatch[] = [];
      try {
        const { findPendingTextMatches } =
          await import("../../../utils/pending-capture-dedup.js");
        createPendingMatches = await findCapturePendingMatches(
          (query) =>
            findPendingTextMatches(db, {
              userId,
              query,
              limit: PENDING_MATCH_LIMIT,
            }),
          graphEntities
        );
      } catch (err) {
        logger.warn({ err, userId }, "capture: pending text scan failed");
      }
      const createOffers =
        createdId && (state === "applied" || state === "partial")
          ? await landedCaptureOffers(ctx, {
              entityIds: [createdId],
              workspaceId: createdScope.workspaceId,
              intentText: captureRawText,
            })
          : null;
      return ok({
        ...withSimilarWarning(created, siblings.similar, "synap_delete_entity"),
        status: captureStatusForCreateState(state),
        entityCount: 1,
        relationCount: 0,
        ...tableReply,
        applied: state === "applied" || state === "partial",
        scope: createdScope,
        sessionId: createdScope.sessionId,
        ...(createdId && (state === "applied" || state === "partial")
          ? { entityIds: [createdId] }
          : {}),
        ...(crossKindLinks.length
          ? { links: { proposed: crossKindLinks } }
          : {}),
        ...(titleLint.length ? { titleLint } : {}),
        ...pendingMatchesAdvice(createPendingMatches, createdProposalId),
        // What work can start from it: only once it landed.
        ...(createOffers ? { offers: createOffers } : {}),
      });
    }

    const { submitCaptureGraph } =
      await import("../../../services/capture-agent/submit-capture-graph.js");
    const { FencedPlanStepError } =
      await import("../../../services/capture-agent/fenced-capture-graph.js");
    const { buildCaptureNarrativeSummary } =
      await import("../../../services/capture-agent/capture-narrative.js");
    const graphSummary = args.summary
      ? args.summary
      : tableSummary
        ? tableSummary
        : buildCaptureNarrativeSummary({
            sourceLabel: "Agent capture",
            instruction: captureRawText,
          });

    // AGENT-MODE routing (piece A): submitCaptureGraph derives the terminal
    // from identity + policy. We pass the acting `agentUserId` so the core
    // scores the graph against the ONE agent policy evaluator: when EVERY op
    // is auto-approvable it MATERIALIZES the graph now (a direct operator
    // write it builds itself, the same one the approve loop performs) and
    // records an `auto_approved` proposal; otherwise it files a pending one.
    // The run ROOM (intake decision 1): the ambient session when there is one,
    // else — for an agent — this run's RECEIPT, the one session its other
    // writes are filed under too (W-A3: one room per run, never an intake room
    // beside a receipt). A person's capture (no agent) still mints an intake
    // session KEYED by the graph's canonical content, so a retried payload —
    // including one the submit below refuses — reuses one room instead of
    // minting another. The raw is recorded BEFORE the submit
    // (below), so it survives a refused submit. The agent structured this graph itself, so no
    // guideline read and no IS facts exist — the manifest says `agent`.
    const { recordStructureIntake } =
      await import("../../../services/intake/record-structure-intake.js");
    const { AGENT_GRAPH_RUN_FACTS } =
      await import("../../../services/intake/record-session-run-manifest.js");
    const { ensureIntakeSession } =
      await import("../../../services/intake/ensure-intake-session.js");
    const { computeCaptureGraphIdempotencyKey } =
      await import("../../../utils/pending-capture-dedup.js");
    const { resolveAgentRunReceipt } =
      await import("../../../utils/permission-check.js");
    const runReceipt =
      !sessionId && agentUserId
        ? await resolveAgentRunReceipt({
            userId,
            agentUserId,
            workspaceId: graphWsId ?? null,
            projectId: captureProjectId ?? null,
            goal: `Capture · ${graphSummary || "agent graph"}`,
          })
        : null;
    const graphRun = await ensureIntakeSession({
      userId,
      workspaceId: graphWsId ?? null,
      agentUserId: agentUserId ?? null,
      verifiedHandle: sessionId ?? runReceipt,
      door: "capture",
      goal: `Capture · ${graphSummary || "agent graph"}`,
      correlationKey: `capture-graph:${new Date().toISOString().slice(0, 10)}:${computeCaptureGraphIdempotencyKey(
        {
          workspaceId: graphWsId ?? null,
          projectId: captureProjectId,
          entities: graphEntities as unknown as Parameters<
            typeof computeCaptureGraphIdempotencyKey
          >[0]["entities"],
          relations: captureRelations as unknown as Parameters<
            typeof computeCaptureGraphIdempotencyKey
          >[0]["relations"],
          ...(capturePlanStepCount > 0 ? { plan: capturePlan } : {}),
        }
      ).slice(0, 40)}`,
    });
    const graphSessionId = graphRun.sessionId ?? undefined;
    // The RAW door, BEFORE the submit: the text is staged as a source (and the
    // manifest recorded on the room) so the receipt can name it in
    // `data.sourceDocumentIds`. The ensured room is reused — a FAILED ensure
    // still stages the text with no session instead of skipping it (the
    // truncated `rawSource` used to be all that survived). A submit refused
    // below still leaves the raw stored: raw is never lost.
    // A failure to record is SURFACED on `intake` (status failed + the error),
    // never a crash of the capture and never a silent "nothing to keep".
    const intakeNotRecorded = (error: string) => ({
      sessionId: graphRun.sessionId ?? null,
      intake: {
        status: "failed" as const,
        sessionSource: graphRun.status,
        requestedSessionIgnored: graphRun.requestedSessionIgnored,
        sourceDocumentIds: [] as string[],
        errors: [`intake: ${error}`],
      },
    });
    let graphIntake: Awaited<ReturnType<typeof recordStructureIntake>>;
    try {
      graphIntake =
        (await recordStructureIntake({
          database: db,
          userId,
          workspaceId: graphWsId ?? null,
          agentUserId: agentUserId ?? null,
          ensuredSession: graphRun,
          source: captureNormalizedText ? { text: captureRawText } : {},
          guidelines: [],
          runFacts: AGENT_GRAPH_RUN_FACTS,
          correlationKey: null,
        })) ?? intakeNotRecorded("no intake echo returned");
    } catch (err) {
      graphIntake = intakeNotRecorded(
        err instanceof Error ? err.message : String(err)
      );
    }
    // Fuzzy pending twins, as ADVICE (C2-b): the duplicate door inside the
    // submit matches the caller's own queue on an exact name or a strong
    // identity only. This is the looser text scan `ask`'s pending block runs
    // (`findPendingTextMatches`, owner-floored), once per new entity title.
    // Never a refusal; a failed scan only drops the advice.
    let pendingMatches: PendingTextMatch[] = [];
    try {
      const { findPendingTextMatches } =
        await import("../../../utils/pending-capture-dedup.js");
      pendingMatches = await findCapturePendingMatches(
        (query) =>
          findPendingTextMatches(db, {
            userId,
            query,
            limit: PENDING_MATCH_LIMIT,
          }),
        graphEntities
      );
    } catch (err) {
      logger.warn({ err, userId }, "capture: pending text scan failed");
    }
    // `whyNew` reaches the reviewer even when the call had no summary.
    const reviewerSummary = reasonWithWhyNew(graphSummary || undefined, whyNew);
    // A key limited to spaces that files a step outside them is refused at
    // filing (`FencedPlanStepError`): the step and its failure class named,
    // nothing filed. Caught on the call, never by a `try` block around it: the
    // field-parity and intake-wiring tripwires read the block that CONTAINS
    // this call as the door that forwards its result.
    const graphResult = await submitCaptureGraph({
      ...(graphIntake.intake.sourceDocumentIds.length
        ? { sourceDocumentIds: graphIntake.intake.sourceDocumentIds }
        : {}),
      userId,
      ...(agentUserId ? { agentUserId } : {}),
      workspaceId: graphWsId,
      ...(captureProjectId ? { projectId: captureProjectId } : {}),
      // Origin is the door, not a caller claim: an MCP caller is an agent.
      source: "agent",
      ...(graphSessionId ? { sessionId: graphSessionId } : {}),
      // Shape-validated above (profileSlug present, refs unique and
      // resolvable) — the remaining fields are optional and pass straight
      // through to the same core the HTTP door feeds.
      entities: graphEntities as unknown as Parameters<
        typeof submitCaptureGraph
      >[0]["entities"],
      relations: captureRelations as unknown as Parameters<
        typeof submitCaptureGraph
      >[0]["relations"],
      // The connected plan rides the SAME proposal as the entities, filed in
      // the session above so it is discussable (and revisable) in its room.
      ...(capturePlanStepCount > 0 ? { plan: capturePlan } : {}),
      // Agent-supplied summary wins (it is the precise one). When the agent
      // sent none, quote the text it DID send rather than letting the core's
      // entity-count fallback stand as the reviewer's only description.
      ...(reviewerSummary ? { summary: reviewerSummary } : {}),
      // Provenance for a mixed text+entities payload (bounded by the core to
      // proposal data — reviewable, never silently discarded). The 8000-char
      // slice that used to live here was one of THREE different caller-side
      // caps; `submitCaptureGraph` now enforces RAW_SOURCE_MAX_CHARS itself.
      ...(captureNormalizedText
        ? { rawSource: { rawText: captureRawText } }
        : {}),
    }).catch((err: unknown) => {
      if (err instanceof FencedPlanStepError) return err;
      throw err;
    });
    if (graphResult instanceof FencedPlanStepError)
      return toolError(
        `Tool '${toolName}': refused (${graphResult.errorClass}). ${graphResult.message} ${
          graphResult.limitedToSpaces
            ? "Keep every step inside the spaces this key may write in, or ask the person for a key that reaches the others."
            : "Drop that step, or ask the person to allow it for this key."
        }`
      );
    // The terminal is policy-derived: `applied` (materialized now, whitelisted
    // graph), `partial` (entities landed, at least one submitted relation did
    // NOT) or `proposed` (pending review).
    //
    // READ OFF `writeReceipt.state`, never re-derived from `graphResult.applied`.
    // `applied` is the ROUTING flag ("did this terminal materialize?") and stays
    // true for a graph whose edges failed; the honest outcome word lives on the
    // receipt. Deriving `status` here from the boolean is what produced the
    // reported defect: `status: "applied"` alongside `relationCount: 0` and
    // every edge sitting in `relationsFailed[]` — a caller that did not read
    // that array believed the graph landed.
    const graphLandedIds =
      graphResult.writeReceipt.state === "applied" ||
      graphResult.writeReceipt.state === "partial"
        ? (graphResult.writeReceipt.entityIds ?? [])
        : [];
    const graphOffers =
      graphLandedIds.length > 0
        ? await landedCaptureOffers(ctx, {
            entityIds: graphLandedIds,
            workspaceId: graphResult.scope.workspaceId,
            intentText: captureRawText,
          })
        : null;
    return ok({
      status: captureStatusForReceiptState(graphResult.writeReceipt.state),
      ...graphResult,
      ...(siblings.similar.length > 0
        ? {
            warnings: withSimilarWarning(
              graphResult,
              siblings.similar,
              "synap_delete_entity"
            ).warnings,
          }
        : {}),
      // Where the graph was STORED, read off the proposal row by the submit
      // core — not `graphScope` (this call's inputs) and not `graphSessionId`
      // (the run room). On a re-submit they differ: the prior proposal stays
      // in the session and project the first send filed it under.
      scope: graphResult.scope,
      sessionId: graphResult.scope.sessionId,
      // Always recorded now: a failed room still staged the text sessionless,
      // and the session error rides `intake.errors`.
      intake: graphIntake.intake,
      ...tableReply,
      ...(crossKindLinks.length ? { links: { proposed: crossKindLinks } } : {}),
      ...(titleLint.length ? { titleLint } : {}),
      ...pendingMatchesAdvice(pendingMatches, graphResult.proposalId),
      // What work can start from it: only once it landed.
      ...(graphOffers ? { offers: graphOffers } : {}),
      ...(captureNormalizedText
        ? {
            provenance:
              "Both `text` and `entities[]` were sent: the structured payload was used, and the raw text is kept on the proposal as provenance for the reviewer.",
          }
        : {}),
    });
  }

  // ══ TEXT BRANCH ═════════════════════════════════════════════════════════
  // A dry run cannot see a text capture's structure without invoking the AI
  // structurer, so `validate` is refused here BY NAME rather than ignored
  // (an ignored flag would WRITE a capture the caller believed was a dry run).
  if (args.validate === true) {
    return ok({
      status: "invalid",
      dryRun: true,
      error:
        "`validate: true` checks the structured `entities[]` lane only — nothing was written. A text capture's entities and relations are produced by the AI structurer at write time, so there is nothing to validate beforehand. Send `entities[]` (+ `relations[]`) to dry-run a graph.",
    });
  }
  const { captureRouter } = await import("../../capture.js");
  // Placement already resolved into `requestedWorkspaceId`:
  //   1. explicit args.workspaceId / URL pin / service-key confinement
  //   2. advisory agent focus (pickAdvisoryWorkspaceId, above)
  // Domain text capture MUST NOT fall back to membership[0] (silent
  // wrong-placement — same bug link_entities stopped fabricating). Global
  // knowledge_keys may still need a concrete workspaceId column (below).
  const captureWsId: string | undefined = requestedWorkspaceId;
  const textScope: CaptureScope = {
    workspaceId: captureWsId ?? null,
    projectId: scopeProjectId,
    sessionId: sessionId ?? null,
  };
  // ── REJECT: no-durable-content ─────────────────────────────────────────
  // Also the "empty payload" branch: neither `text` nor `entities[]`.
  if (!hasDurableText(captureNormalizedText)) {
    return captureRejected({
      reason: "no-durable-content",
      scope: textScope,
      message:
        "Nothing storable was sent. Pass `text` with something worth remembering (a fact, a decision, a person, a task, a document body), or pass `entities[]` when you already know the kind and its fields.",
    });
  }
  // GLOBAL lane — mirror the CLI's `capture --global`: a pod-wide procedural
  // runbook goes to knowledge_keys (a keyed doc upsert), NOT the entity
  // structuring pipeline. This folds the former synap_write_knowledge tool
  // into capture so there is ONE write door; the lane is the routing signal.
  if (args.global === true) {
    // POD-WIDE MEANS workspaceId NULL. Do not stamp a workspace here.
    //
    // This lane writes `knowledge_keys` — pod-wide runbook text, by definition
    // not domain placement. It used to fall back to `membership[0]` so the
    // upsert could complete, which quietly made every MCP-written runbook
    // workspace-scoped.
    //
    // That broke RECALL, because the two halves disagree: the reader
    // (`services/knowledge/ask.ts`, procedural lane) searches
    // `workspace_id = (workspaceId ?? userId) OR workspace_id IS NULL`, so a row
    // stamped with a real workspace matches ONLY if the caller happens to pass
    // that exact id. The CLI's `--global` writes NULL and is found; MCP's wrote
    // a workspace and was not. Verified live: a runbook captured through MCP
    // 404s on the default namespace and returns fine with
    // `?workspaceId=<the membership[0] workspace>` — and 19 such rows were
    // sitting unreachable on the dogfood pod.
    //
    // NULL is also what makes the lane's own promise true: a cross-cutting
    // runbook should be readable from every workspace, not one arbitrary one.
    // What the `knowledge_keys` row stores: no workspace, and no project or
    // session column at all. Spreading `textScope` here reported the ambient
    // session and a derived project for a row that carries neither.
    const globalScope: CaptureScope = {
      workspaceId: null,
      projectId: null,
      sessionId: null,
    };
    // Non-empty here: `hasDurableText` refused a blank one above.
    const text = captureRawText;
    const key =
      args.key ||
      `note:${text
        .slice(0, 48)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")}`;
    // The one write of a knowledge key (`write-knowledge-key.ts`), as on
    // `PUT /knowledge/{key}`: a NEW key is a governed create (NULL = pod-wide,
    // see the note above); an existing one is a governed update by a person
    // who may change it, and keeps its space and author. An agent's write
    // follows its review rules (`proposed` is success).
    const written = await upsertKnowledgeKey({
      userId,
      agentUserId: agentUserId ?? null,
      key,
      value: text,
      status: "active",
      workspaceId: null,
    });
    if (written.status === "refused" || written.status === "not_found") {
      return toolError(
        `Tool '${toolName}': ${
          written.status === "refused"
            ? written.reason
            : `the knowledge key '${key}' was not found.`
        } Capture under another \`key\`, or ask its author.`
      );
    }
    if (written.status === "proposed") {
      const { perm } = written;
      return ok({
        status: "proposed",
        lane: "global",
        scope: globalScope,
        proposalId: perm.proposalId,
        ...(perm.reviewUrl ? { reviewUrl: perm.reviewUrl } : {}),
        ...(perm.reviewPath ? { reviewPath: perm.reviewPath } : {}),
        ...(perm.summary ? { summary: perm.summary } : {}),
        key,
      });
    }
    const record = written.record;
    // Honest echo: where the row IS (an existing key keeps its space).
    const rowScope: CaptureScope = {
      ...globalScope,
      workspaceId: record.workspaceId ?? null,
    };
    const globalReceipt: CaptureWriteReceipt = {
      state: "applied",
      effectiveWorkspaceId: record.workspaceId ?? null,
      // No `projectId`: a `knowledge_keys` row has no project column (see
      // `globalScope`).
      source: "agent",
    };
    return ok({
      status: "applied",
      lane: "global",
      scope: rowScope,
      writeReceipt: globalReceipt,
      knowledgeKey: record,
      // No `link`: no page opens a runbook row (see `primaryObjectId`).
      readBack:
        "No page opens this runbook; read it back with synap_ask (procedural recall).",
    });
  }
  // Domain text capture — workspace optional. Structure + execute place via
  // resolveWorkspacePlacement (kind/role ontology). Explicit/advisory lens
  // still flows as ambient; never invent membership[0].
  const captureCtx = await createHubProtocolCallerContext(
    userId,
    apiKeyScopes,
    captureWsId,
    undefined,
    sessionId,
    agentUserId
  );
  const captureCaller = captureRouter.createCaller(
    captureCtx as Parameters<typeof captureRouter.createCaller>[0]
  );
  // Step 1 — structure the free text into entity proposals.
  const structured = await captureCaller.structure({
    text: captureRawText,
    context: args.profileSlug
      ? `Hint: profile is ${args.profileSlug}`
      : undefined,
    // Honoured by the degraded fallback: an outage files the caller's kind,
    // not a note.
    ...(args.profileSlug !== undefined
      ? { profileSlug: args.profileSlug }
      : {}),
    dedupMode: args.dedupMode,
  });
  // Step 2 — ACTUALLY WRITE. structure() only previews; without execute()
  // the capture tool returns proposals that are never materialized — the
  // "write door" wrote nothing. Mirror the CLI's smart-capture (structure →
  // execute). First-party capture writes DIRECTLY and records an
  // auto-approved, revertible proposal — it does NOT return 'proposed' /
  // wait for review. The materialized entities come back in the result.
  const captureProposals =
    (structured as { proposals?: unknown[] }).proposals ?? [];
  // The run room `structure` ensured (the ambient session when it verified,
  // else a minted one). execute files into THIS id, so structure's sources +
  // manifest and execute's receipt share one session.
  const runSessionId =
    (structured as { sessionId?: string | null }).sessionId ??
    sessionId ??
    undefined;
  // DEGRADED MODE: when the IS structurer is down, `structure()` returns the
  // shared labelled raw-note fallback (`buildDegradedCaptureFallback`,
  // routers/capture.ts:242, returned at :1144) with `degraded: true`. We
  // EXECUTE that fallback — the same note the tRPC/UI door already saves and
  // renders as "Saved as note (couldn't validate as X)". Refusing instead
  // created NOTHING, which loses the user's text entirely: the outage becomes
  // data loss. There is no second fallback here — `structured` IS the builder's
  // output; the normal execute path below writes it.
  //
  // BUT an MCP capture is UNATTENDED — no human watches the note appear — so
  // the label has to reach the AGENT, or a raw note quietly passes for a
  // structured one. That is what `degradedNotice` is for: it rides on BOTH
  // terminal returns below, and the wording tells the agent to say it out loud.
  // The WHY comes from the classified reason, never a stock "try again" that an
  // auth/credit failure would make false.
  const degradedCapture =
    (structured as { degraded?: boolean }).degraded === true;
  const degradedReason = (structured as { degradedReason?: string })
    .degradedReason;
  // The words and the retry verdict: the one composer every capture door uses.
  const degradedFailure = degradedCapture
    ? describeDegradedCapture(
        degradedReason,
        (
          structured as {
            degradedDetail?: {
              failureClass?: AiFailureClass;
              action?: IsFailureAction;
            };
          }
        ).degradedDetail
      )
    : null;
  // The records the raw text names by email or phone, matched on the degraded
  // path and OFFERED, never linked (`degraded-capture-identity.ts`).
  const degradedMentions =
    (structured as { mentions?: Array<{ title: string }> }).mentions ?? [];
  // The fallback files the caller's explicit kind when it resolved, else a note.
  const degradedKind = (
    captureProposals[0] as { profileSlug?: string } | undefined
  )?.profileSlug;
  const degradedAsNote = !degradedKind || degradedKind !== args.profileSlug;
  const degradedNotice = degradedFailure
    ? (degradedAsNote
        ? `⚠️ AI structuring did not run. The text was saved as a RAW NOTE, unstructured and unclassified — ` +
          `it is NOT a person/task/decision/whatever it describes. ${degradedFailure.message} ` +
          `Tell the user their capture was saved as a plain note and was NOT structured`
        : `⚠️ AI structuring did not run. The text was saved as a raw \`${degradedKind}\` (the kind you passed), unstructured — ` +
          `no properties were extracted; the whole text is its content. ${degradedFailure.message} ` +
          `Tell the user their capture was saved as a raw ${degradedKind} and was NOT structured`) +
      (degradedFailure.retryable
        ? " — and that re-capturing shortly may structure it properly."
        : ", and do not tell them to try again.") +
      (degradedMentions.length > 0
        ? ` The text names ${degradedMentions.length} existing record(s) (\`structured.mentions\`: ` +
          degradedMentions.map((m) => `"${m.title}"`).join(", ") +
          `). NOTHING was linked to them: offer the user to link the note to them, and link only what they confirm.`
        : "")
    : null;
  // ── W3: the structurer ASKED A QUESTION ────────────────────────────────
  //
  // `capture.structure` can return a clarifying `followUp` (a string, or a
  // `{ question, suggestions[] }` with typed answer chips) INSTEAD of a
  // confident plan — routers/capture.ts:"If followUp, pass through immediately".
  // The mechanism was human-UI only: `grep followUp` across `routers/mcp/` and
  // `routers/hub-protocol/` returned NOTHING. So an agent supplying thin context
  // got one of two wrong answers here — a `no-durable-content` REJECTION (when
  // the structurer asked instead of extracting), or a silently EXECUTED guess
  // (when it asked *and* offered a draft). Both discard the question.
  //
  // Contract: the SAME shape this door already uses for "I need something from
  // the caller before I can proceed" — `workspaceRouting: 'ask'` returning
  // `pendingWorkspaceSwitch`. The door returns a NEED, the caller asks the user,
  // the caller RE-CALLS. Nothing is written on this branch.
  //
  // The draft plan is echoed back verbatim in `entities`/`relations` so the
  // re-call is one step and the user's text is never lost, even if the question
  // goes unanswered.
  // ONE reader, shared with the Hub door — see `routers/capture-follow-up.ts`.
  const followUpRead = readCaptureFollowUp(
    (structured as { followUp?: unknown }).followUp
  );
  if (followUpRead) {
    const followUpQuestion = followUpRead.question;
    const followUpSuggestions = followUpRead.suggestions;
    return ok({
      status: "needs_input",
      scope: textScope,
      // No `writeReceipt`: that type is `applied | rejected` by construction and
      // this branch is neither — NOTHING was written and nothing was refused.
      pendingQuestion: {
        question: followUpQuestion ?? CAPTURE_FOLLOW_UP_FALLBACK,
        ...(followUpSuggestions ? { suggestions: followUpSuggestions } : {}),
      },
      message:
        "NOT captured yet — the structurer needs one clarification. Nothing was written. " +
        "ASK THE USER the question in `pendingQuestion.question` (if it carries `suggestions`, " +
        "offer those as the options), then RE-CALL synap_capture with the SAME text plus the " +
        'user\'s answer folded into it — e.g. text: "<original text>\\n\\n<question> <answer>". ' +
        "If you already know the answer yourself, fold it in and re-call without asking. " +
        "If the user cannot answer, re-call with `entities[]` instead of `text` (the draft in " +
        "`entities` below is ready to send as-is) — that bypasses the structurer entirely and writes " +
        "what is already known. Do NOT report this as saved.",
      // The draft the structurer produced, ready to re-send verbatim.
      entities: captureProposals,
      relations: (structured as { relations?: unknown[] }).relations ?? [],
      originalText: captureRawText,
      structured,
    });
  }

  if (captureProposals.length === 0) {
    return captureRejected({
      reason: "no-durable-content",
      scope: textScope,
      message:
        "The text was read but nothing durable could be extracted from it. Say what the thing IS (a person, a task, a decision, a note) — or send `entities[]` directly when you already know the kind.",
      extra: {
        ...structured,
        executed: false,
        note: "Nothing to capture.",
      },
    });
  }
  // Dedup → merge: when structure found a high-confidence SAME-PROFILE
  // duplicate, point the proposal at the existing entity so execute MERGES
  // into it (via existingEntityId) instead of creating a near-duplicate.
  // The same-profileSlug guard is load-bearing — the dedup search is
  // cross-profile (semantic), so without it a `person` could merge into a
  // `note`. ≥0.95 auto-merges; anything lower is left to create (the
  // candidates are still surfaced to the caller in `structured`).
  const dedup =
    (
      structured as {
        dedupCandidates?: Record<
          string,
          Array<{ entityId: string; profileSlug: string; score: number }>
        >;
      }
    ).dedupCandidates ?? {};
  const mergedProposals = (
    captureProposals as Array<{
      tempId: string;
      profileSlug: string;
      existingEntityId?: string;
      updateExisting?: boolean;
      properties?: Record<string, unknown>;
    }>
  ).map((p) => {
    const top = dedup[p.tempId]?.[0];
    if (
      // A degraded capture never merges: its candidates were matched on the
      // raw text by name, and are offered for the agent or the person to
      // confirm (plan B, open question 1).
      !degradedCapture &&
      top &&
      top.score >= 0.95 &&
      top.profileSlug === p.profileSlug &&
      !p.existingEntityId
    ) {
      // A bare `existingEntityId` LINKS — the target's fields are left alone and
      // everything the structurer just extracted is DISCARDED. On a >=0.95
      // identity match that is the wrong half of the choice whenever the item
      // carries facts: "Ada moved to Acme" would attach to Ada and silently drop
      // the new employer. So when there is something to write, ask for the PATCH
      // (`entity`/`update`, a reviewable before→after diff on a governed pod);
      // when there is nothing new, a plain link is still correct and cheaper.
      //
      // This mirrors the browser's `autoDecideAction` (capture-pipeline
      // `state.ts`), which makes the same link-vs-update call at the same
      // threshold. The two doors must not disagree about what a confident match
      // means — that divergence is how the agent door ends up strictly weaker
      // than the human one.
      const hasFactsToWrite =
        !!p.properties && Object.keys(p.properties).length > 0;
      return {
        ...p,
        existingEntityId: top.entityId,
        ...(hasFactsToWrite ? { updateExisting: true } : {}),
      };
    }
    return p;
  });
  // A long text whose record is a new version of an existing document is
  // refused like the structured lane's, before any record is written (the
  // structure step keeps the raw text as a source of the session, no more).
  const siblings = await siblingGate(
    ctx,
    recordBodies(ctx, mergedProposals),
    whyNew,
    { nameTitles: true }
  );
  if (siblings.refusal) return siblings.refusal;
  const siblingWarning = withSimilarWarning<Record<string, unknown>>(
    {},
    siblings.similar,
    "synap_delete_entity"
  );
  // Workspace routing is centralized in captureCaller.execute (see
  // resolveCaptureRouting): the adapter just forwards the AI's structure
  // hints + the caller's mode, so MCP routes identically to every other door.
  //
  // Intake RUN channel — separate from the personal chat. Seed the user
  // capture, stamp the proposal onto this thread, then narrate the receipt
  // (pending OR auto-approved). Do not wait for approval.
  // THE destination rule, as a HEADLESS door (`interactive: false`): a
  // DETERMINISTIC placement is sent as an explicit placement (never demoted to
  // a rung-5 guess); an AI suggestion is NEVER applied — it stays a proposal
  // the agent confirms by re-calling with an explicit `workspaceId`. A caller
  // that DID pass one is a `chosen` selection, so a pin that differs from the
  // suggestion records the AI as corrected.
  const structurePlacement = (structured as { placement?: CapturePlacement })
    .placement;
  const placementView = deriveWorkspacePlacementView(
    structurePlacement,
    confinedWorkspaceId
      ? {
          kind: "chosen",
          workspaceId: confinedWorkspaceId,
          workspaceName:
            structurePlacement?.suggestion?.workspaceId === confinedWorkspaceId
              ? structurePlacement.suggestion.workspaceName
              : "",
        }
      : { kind: "default" },
    { interactive: false }
  );

  const intakeFlowId = newProcessFlowId();
  const { channel, messageIds: intakeMessageIds } = await openProcessChannel({
    userId,
    flowType: "capture",
    flowId: intakeFlowId,
    workspaceId: captureWsId ?? null,
    seedMessages: [
      {
        role: "user",
        content: captureRawText,
        idempotencyKey: "user-input",
      },
    ],
  });
  const executed = await captureCaller.execute({
    // No text-derived idempotency key: a retry of this call is held by the
    // write wrapper (`routers/mcp/write-receipt.ts`, write_receipts) BEFORE the
    // structurer runs, so the LLM-generated structure is never re-derived for
    // it. `captureCaller.execute` keeps its own content-hash fallback key.
    entities: mergedProposals as Parameters<
      typeof captureCaller.execute
    >[0]["entities"],
    relations:
      ((structured as { relations?: unknown[] }).relations as Parameters<
        typeof captureCaller.execute
      >[0]["relations"]) ?? [],
    workspaceRouting: args.workspaceRouting,
    // The ambient session, forwarded explicitly. `execute` reads `input.sessionId`
    // (capture.ts:1753) to run the `session --produced--> entity` link pass for
    // entities that were MERGED into an existing row — the create-side stamp only
    // fires on freshly created ones. Omitting it here meant an MCP capture that
    // deduped into an existing entity left no edge back to the session that
    // produced it, which is exactly the case a session dashboard needs most.
    ...(runSessionId ? { sessionId: runSessionId } : {}),
    threadId: channel.id,
    ...(intakeMessageIds[0] ? { sourceMessageId: intakeMessageIds[0] } : {}),
    // Rung 1 of the placement ladder: a caller-pinned workspace (explicit
    // `args.workspaceId`, or a bound service key's confinement) must WIN over
    // ontology/session/relational routing, not just seed the ambient lens.
    // `confinedWorkspaceId` (unlike `requestedWorkspaceId`) never folds in the
    // agent's advisory focus, so an unpinned call still reaches
    // `resolveWorkspacePlacement`'s rungs 2-5 exactly as before. Mirrors the
    // hub REST door (routers/hub-protocol/rest/capture.ts), which already
    // keeps `targetWorkspaceId` separate from the ambient `workspaceId`.
    ...placementView.execute,
    // The structure step's placement advice — every advisory ai* field,
    // including the decision distribution recorded on the route event — via
    // the ONE mapper every capture door uses (`@synap-core/types`), never a
    // hand-copied subset (tripwire: capture-execute-routing-hints-one-door).
    ...captureExecuteRoutingHints(structured as CaptureStructureRouting),
    // Explicit caller-provided projectId is a deliberate pin (rung 1) and
    // still auto-links. The AI's structure-RESOLVED target, however, must NOT
    // silently become an auto-link: `belongs_to_project` WIDENS cross-workspace
    // access, so the AI's guess rides the SAME propose/advisory lane as every
    // other surface — execute records it as a suggestion (chip), never links
    // it, unless a DETERMINISTIC rung (explicit / session / relational)
    // independently resolves the same project.
    // (The AI project fields ride in the mapper spread above.)
    ...(captureProjectId ? { projectId: captureProjectId } : {}),
    // The raw text ranks the route suggestions by intent (never stored).
    ...(captureRawText ? { intentText: captureRawText.slice(0, 4000) } : {}),
  });
  // execute() returns the AI's pendingWorkspaceSwitch when a suggestion is
  // outstanding — surfaced at the top level for the caller. It never moves
  // data, so there is no `movedToWorkspace`.
  const ex = executed as {
    status?: string;
    pendingWorkspaceSwitch?: unknown;
    proposalId?: string;
    /** The anchored-proposal lane files one proposal per op. */
    proposalIds?: string[];
    proposalType?: string;
    reviewUrl?: string;
    reviewPath?: string;
    summary?: string;
    reasoning?: string;
    message?: string;
    sessionId?: string | null;
    project?: {
      projectId?: string;
      rung: number | null;
      status: "linked" | "proposed" | "not_linked";
      reason?: string;
    };
    created?: Array<{ title?: string }>;
    threadId?: string;
  };

  const intakeTitles = (mergedProposals as Array<{ title?: string }>)
    .map((p) => p.title?.trim())
    .filter((t): t is string => Boolean(t));
  const appliedCount = Array.isArray(ex.created) ? ex.created.length : 0;
  const assistantReceipt =
    ex.status === "proposed" || ex.proposalId
      ? ex.reviewUrl
        ? `Queued for your review\n${ex.reviewUrl}`
        : "Queued for your review"
      : `Saved ${appliedCount || intakeTitles.length} things${
          intakeTitles.length ? `\n${intakeTitles.join("\n")}` : ""
        }`;
  try {
    await openProcessChannel({
      userId,
      flowType: "capture",
      flowId: intakeFlowId,
      workspaceId: captureWsId ?? null,
      seedMessages: [
        {
          role: "assistant",
          content: assistantReceipt,
          idempotencyKey: "assistant-receipt",
        },
      ],
    });
  } catch (err) {
    logger.warn(
      { err, flowId: intakeFlowId, channelId: channel.id },
      "capture intake receipt failed to post (capture preserved)"
    );
  }

  // GOVERNANCE MAY HAVE ROUTED THIS TO REVIEW — say so.
  //
  // `captureCaller.execute()` returns `{status:"proposed", created:[], …}` with
  // NOTHING written when the workspace policy does not auto-approve
  // `entity.create` (routers/capture.ts, "Nothing was written"). This handler
  // used to fall through to a hardcoded `status:"applied"` receipt regardless,
  // so an agent was told the capture landed while a proposal sat unreviewed —
  // and because `ok()` only inspects the TOP-LEVEL status, the "proposed"
  // reinforcement and the review link never surfaced either.
  //
  // It stayed invisible because `entity.create` is in DEFAULT_AUTO_APPROVE, so
  // the branch only fires on a workspace that has deliberately tightened.
  //
  // Shape mirrors the entities[] lane above (top-level status + proposal
  // fields). No `writeReceipt`: that type is `applied | rejected` by
  // construction, and emitting an "applied" receipt for an unwritten capture is
  // the false-success bug the receipt exists to prevent.
  if (ex.status === "proposed") {
    // Where the proposal(s) were STORED, read back off the rows. The insert
    // runs the project ladder itself (session, channel, declared focus) and may
    // mint an agent receipt session — `scopeProjectId` (rungs 1–2) and the
    // run-session echo both missed what it chose.
    const storedProposed = await readStoredProposalScope(db, {
      userId,
      proposalIds: ex.proposalId ? [ex.proposalId] : (ex.proposalIds ?? []),
    });
    const proposedScope: CaptureScope =
      storedProposed.status === "read"
        ? storedProposed.scope
        : {
            // Unreadable: NOT a stored fact — flagged below, never passed off
            // as one.
            workspaceId:
              placementView.execute.targetWorkspaceId ?? captureWsId ?? null,
            projectId: null,
            sessionId: ex.sessionId ?? null,
          };
    return ok({
      status: "proposed",
      scope: proposedScope,
      ...(storedProposed.status === "read"
        ? storedProposed.proposalScopes
          ? { proposalScopes: storedProposed.proposalScopes }
          : {}
        : { scopeUnverified: storedProposed.reason }),
      sessionId: proposedScope.sessionId,
      threadId: channel.id,
      ...(ex.proposalId ? { proposalId: ex.proposalId } : {}),
      ...(ex.proposalType ? { proposalType: ex.proposalType } : {}),
      ...(ex.reviewUrl ? { reviewUrl: ex.reviewUrl } : {}),
      ...(ex.reviewPath ? { reviewPath: ex.reviewPath } : {}),
      ...(ex.summary ? { summary: ex.summary } : {}),
      ...(ex.reasoning ? { reasoning: ex.reasoning } : {}),
      ...(ex.message ? { message: ex.message } : {}),
      ...siblingWarning,
      // The suggestion rides the proposed outcome too (one shape).
      ...(ex.pendingWorkspaceSwitch
        ? { pendingWorkspaceSwitch: ex.pendingWorkspaceSwitch }
        : {}),
      ...(degradedNotice
        ? {
            degraded: true,
            ...(degradedReason ? { degradedReason } : {}),
            degradedNotice,
          }
        : {}),
      structured,
      executed,
    });
  }
  // The scope echo must be what the write ACTUALLY landed in: an explicit
  // placement (deterministic rung / caller pin), and a project only counts when it was
  // LINKED — a `proposed` project is an unconfirmed suggestion, not placement.
  const landedWsId =
    placementView.execute.targetWorkspaceId ?? captureWsId ?? null;
  // The LINKED outcome is the only project this lane stored: execute stamps
  // `belongs_to_project` from its own ladder and nothing else. There is no
  // fallback — `scopeProjectId` (rungs 1–2) reported a pin that failed to link,
  // or a session project the write never applied, as where it landed. (The
  // execute receipt row's `project_id` can carry an AI ADVISORY id that was
  // deliberately not linked, so it is not read here either.)
  const landedProjectId =
    ex.project?.status === "linked" ? (ex.project.projectId ?? null) : null;
  // Edges execute() could not create (unknown slug, failed defs read) — the
  // text lane reports them like the graph lane: named, and `partial`, never a
  // bare `applied` with the failures buried inside `executed`.
  const textRelationsFailed =
    (executed as { relationsFailed?: unknown[] }).relationsFailed ?? [];
  const textState = materializedReceiptState(textRelationsFailed.length);
  const textReceipt: CaptureWriteReceipt = {
    state: textState,
    effectiveWorkspaceId: landedWsId,
    ...(landedProjectId ? { projectId: landedProjectId } : {}),
    // Intent-vs-outcome on the project axis: a requested pin that did NOT
    // link (not_linked) is NAMED here, never dropped silently under an
    // otherwise-"applied" receipt.
    ...(ex.project ? { project: ex.project } : {}),
    source: "agent",
  };
  // What work can start from what it created (an entity it only linked to
  // already existed: not what this capture made).
  const textCreatedIds = (
    (executed as { created?: Array<{ entityId?: unknown; linked?: unknown }> })
      .created ?? []
  )
    .filter((c) => !c.linked && typeof c.entityId === "string")
    .map((c) => c.entityId as string);
  const textOffers =
    textCreatedIds.length > 0
      ? await landedCaptureOffers(ctx, {
          entityIds: textCreatedIds,
          workspaceId: landedWsId,
          intentText: captureRawText,
          callerCtx: captureCtx as unknown as Record<string, unknown>,
        })
      : null;
  return ok({
    // Reached only when execute() actually materialized — the `proposed`
    // branch above returns early. (This comment used to claim capture is
    // ALWAYS direct and never proposed; that stopped being true when
    // `execute()` gained its governance gate.)
    status: captureStatusForReceiptState(textState),
    ...(textRelationsFailed.length
      ? { relationsFailed: textRelationsFailed }
      : {}),
    // `ex.sessionId` is the session execute filed under (its receipt row and
    // `produced` links). No `runSessionId` fallback: when execute stored none,
    // reporting the one this handler forwarded would name a session nothing
    // was filed in.
    scope: {
      workspaceId: landedWsId,
      projectId: landedProjectId,
      sessionId: ex.sessionId ?? null,
    },
    sessionId: ex.sessionId ?? null,
    threadId: channel.id,
    writeReceipt: textReceipt,
    ...siblingWarning,
    // The note LANDED, so the receipt is honestly "applied" — but what landed
    // is a raw note, not the structured thing the caller asked for. Say both.
    ...(degradedNotice
      ? {
          degraded: true,
          ...(degradedReason ? { degradedReason } : {}),
          degradedNotice,
        }
      : {}),
    structured,
    executed,
    ...(textOffers ? { offers: textOffers } : {}),
    // The AI's pending "move to X?" — NOTHING was moved (this door never
    // applies a suggestion). Confirm it by re-calling with `workspaceId`.
    ...(ex.pendingWorkspaceSwitch
      ? { pendingWorkspaceSwitch: ex.pendingWorkspaceSwitch }
      : {}),
    // State what happened on the project axis: linked-by-context (which rung)
    // vs proposed (AI suggestion awaiting confirmation) vs nothing (omitted).
    ...(ex.project
      ? {
          project: ex.project,
          projectDisposition:
            ex.project.status === "linked"
              ? `linked by context (rung ${ex.project.rung})`
              : ex.project.status === "not_linked"
                ? `not linked (${ex.project.reason ?? "unavailable"})`
                : "proposed (AI suggestion — confirm to file)",
        }
      : {}),
  });
};

/**
 * `synap_organize_library` — an agent PROPOSES how to organise the person's
 * Library (never adds to it: content goes to `synap_capture`). No `ops` →
 * the Library's groups (ids to name); `ops` → ONE governed proposal
 * (`library/organize`, always a proposal for an agent).
 */
const organizeLibraryHandler = async (
  ctx: McpToolContext<ToolArgs<"synap_organize_library">>
): Promise<CallToolResult> => {
  const { toolName, args, apiKeyScopes, userId } = ctx;
  if (args.ops === undefined) {
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const { adoptImportGroups, readLibraryGroups } =
      await import("../../../services/library/groups.js");
    await adoptImportGroups({ userId });
    const { groups, ungrouped, archived } = await readLibraryGroups({ userId });
    return ok({
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        ...(g.note ? { note: g.note } : {}),
        items: g.counts.items,
        newSinceBuilt: g.counts.newSinceBuilt,
        ...(g.builtAt ? { builtAt: g.builtAt } : {}),
        ...(g.pendingBuildProposalId
          ? { pendingBuildProposalId: g.pendingBuildProposalId }
          : {}),
      })),
      ungrouped,
      archived,
    });
  }
  requireScope(apiKeyScopes, "mcp.write", toolName);
  const { LibraryProposeInputSchema, proposeLibraryOrganize } =
    await import("../../../services/library/organize.js");
  // The per-op shape (which fields each `op` needs, 1-50 ops) is the
  // service's own rule; the wire schema advertises only the field names.
  const parsed = LibraryProposeInputSchema.safeParse({
    ops: args.ops,
    ...(args.reasoning !== undefined ? { reasoning: args.reasoning } : {}),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return toolError(
      `Tool '${toolName}': ops must be 1-50 of: group.create {name, note?, itemIds?}, group.items {groupId, add?, remove?}, group.update {groupId, name?, note?, workspaceId?}, group.build {groupId}${issue ? ` — ${issue.path.join(".") || "ops"}: ${issue.message}` : ""}.`
    );
  }
  // The same per-person limit as tRPC `library.propose` / Hub `POST /library/propose`.
  const [{ assertUserRateLimit }, { LIBRARY_READER_DOOR_LIMITS }] =
    await Promise.all([
      import("../../../middleware/ai-rate-limit.js"),
      import("../../../services/library/door-limits.js"),
    ]);
  assertUserRateLimit(userId, LIBRARY_READER_DOOR_LIMITS.propose);
  return ok(
    await proposeLibraryOrganize({
      userId,
      caller: { agentUserId: ctx.agentUserId ?? null, keyType: ctx.keyType },
      ops: parsed.data.ops,
      ...(parsed.data.reasoning ? { reasoning: parsed.data.reasoning } : {}),
    })
  );
};

export const captureHandlers = {
  synap_capture: captureHandler,
  synap_organize_library: organizeLibraryHandler,
} satisfies McpHandlerMap;
