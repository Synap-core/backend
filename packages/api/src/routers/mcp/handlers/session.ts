/**
 * MCP tool handlers — session domain.
 *
 * Split out of `adapter.ts`'s single switch (router-decomposition Wave 7).
 * Each export is a `Partial<Record<toolName, handler>>` merged into the
 * combined dispatch map in `adapter.ts`. Behavior is byte-identical to the
 * original `case` blocks — only the wrapping (switch case → object entry,
 * captured locals → `ctx` fields) changed.
 */

import { ASK_SKILL_HINT } from "../tools/ask-wire-schema.js";
import { projectSessionRecall } from "@synap-core/types/focus-sessions";
import {
  readTrackStage,
  stepDateRefusal,
  stepTimePatch,
} from "@synap-core/types/units";
import { readRunCost } from "../../../services/runs/run-cost.js";
import { createLogger } from "@synap-core/core";
import { AccessContext } from "../../../access/index.js";
import { devicesReadableByGrant } from "../../../access/grant-door-fence.js";
import {
  agentDeviceRow,
  listFleetDevices,
} from "../../../services/fleet/devices.js";
import type { SessionOutcomesSection } from "../../../services/focus-sessions/session-outputs.js";
import { db, focusSessions, eq, and, desc, inArray } from "@synap/database";
import { proposedMessageFor } from "../../../utils/permission-check.js";
import {
  withParentSessionId,
  attachParentSessionIds,
} from "../../../services/focus-sessions/parent-lineage.js";
import { attachTriage } from "../../../services/focus-sessions/triage.js";
import type {
  SessionStatus,
  TerminalSessionStatus,
} from "../../../services/focus-sessions/session-statuses.js";
import { sessionListConditions } from "../../../services/focus-sessions/session-list-conditions.js";
import {
  CLOSE_QUESTION_DISPOSITIONS,
  readCloseQuestionDispositions,
  type CloseQuestionDisposition,
} from "../../../services/messaging/room-post-kind.js";
import type {
  ExpectedOutput,
  PlaybookRunner,
  SessionCriterion,
} from "@synap/playbooks";
import { stageRunnerSchema } from "../../../schemas/playbook-runner.js";
import { requestClientKey } from "../../../services/focus-sessions/resolve-work-session.js";
import { newSessionClientKey } from "../../../services/focus-sessions/session-client-binding.js";
import { refuseUndeclaredArgs } from "../undeclared-args.js";
import { sessionWriteEcho } from "./session-write-echo.js";
import { fitReply } from "./fit-reply.js";
import {
  waitForConversationChanges,
  waitForSessionAnswers,
  waitForSessionChanges,
} from "../../../services/focus-sessions/wait-for-answers.js";
import { namedConversationOf } from "../../../services/focus-sessions/conversation-changes.js";
import { getRequestClientKey, getRequestGrant } from "@synap/database";
import { parseSessionChangeKinds } from "../../../services/focus-sessions/session-changes.js";
import {
  parseSessionReadDetail,
  projectLeanSessionHeader,
  readLeanSession,
  readSessionDeploys,
  SESSION_READ_DETAIL_ERROR,
} from "../../../services/focus-sessions/session-lean.js";
import {
  describeRelayRefusal,
  relaySessionAnswer,
  RelaySessionAnswerInputSchema,
} from "../../../services/focus-sessions/session-answer.js";
import { readAgentsForHandoff } from "../../../services/agent-dispatch/agents-for-handoff.js";
import { WORK_GRAPH_MAX_WINDOW_HOURS } from "../../../services/focus-sessions/work-graph-window.js";
import type { UpdateFocusSessionParams } from "../../../services/focus-sessions/update-session.js";
import { SESSION_TITLE_MAX } from "@synap-core/types/focus-sessions";
import {
  SESSION_KINDS,
  attachSessionKind,
} from "../../../services/focus-sessions/session-kind.js";
import {
  ok,
  requireScope,
  resolveAmbientSession,
  OPEN_SESSION_STATUSES,
  SESSION_STATUSES,
  type McpToolContext,
  type CallToolResult,
  type McpHandlerMap,
  pageLimit,
  pageOffset,
  pageSlice,
  LIST_PAGE_DEFAULT,
  LIST_PAGE_MAX,
  SESSIONS_PAGE_MAX,
} from "./shared.js";
import { moveHoldToolArgs } from "../../../services/lifecycle/hold-input.js";
import { isUuid } from "@synap-core/types/property-render";
import {
  hasBlockerEdits,
  parseBlockerEdits,
  readBlockerIds,
} from "./blocker-args.js";
import { SESSION_TARGETS_MAX } from "../../../services/focus-sessions/session-targets-wire.js";

/** One line, not a transcript — mirrors the tool schema's `maxLength`. */
const SUSPENDED_INTENT_MAX = 400;

/**
 * PARSE the slot shapes at the MCP door, with the SAME schemas every other door
 * applies — never a cast.
 *
 * `expectedOutputs` and `addOutput` used to arrive here as `as ExpectedOutput[]`
 * / `as UpdateFocusSessionParams["addOutput"]`. A TypeScript cast asserts a
 * shape; it does not check one, and MCP arguments come off the wire from a
 * language model. So `outputRefWireSchema` — strict, both arms, `isHttpUrl`-
 * gated — ran on the tRPC and Hub REST doors and on NOTHING that arrived here:
 * a seventh `ref.kind` outside `OUTPUT_REF_KINDS` was stored verbatim, and the
 * union three other packages mirror was broken by the door that never looked.
 *
 * WHAT IS PARSED, exactly: the whole `expectedOutputs` array through
 * `expectedOutputWireSchema` (the ONE wire shape, which carries
 * `outputRefWireSchema` on `ref` and `AskSchema` on `ask`), and the whole
 * `addOutput` through `addOutputWireSchema` — the declarable slice of that same
 * schema, DERIVED from `CLIENT_DECLARABLE_OUTPUT_FIELDS` (not a second shape).
 * So an `ask` a model authors is parsed here exactly as on every other door:
 * closed modes, ≤1 recommended option, credential form fields dropped.
 *
 * Returns the zod message as MCP ERROR TEXT rather than throwing: an MCP tool's
 * refusal is a result the model reads and can act on, and a message naming the
 * offending path is what lets it fix the call rather than retry it.
 */
function parseSlotInputs(
  args: Record<string, unknown>,
  schemas: {
    expectedOutputWireSchema: { parse: (v: unknown) => ExpectedOutput };
    addOutputWireSchema: {
      parse: (v: unknown) => NonNullable<UpdateFocusSessionParams["addOutput"]>;
    };
  }
):
  | { error: string }
  | {
      expectedOutputs?: ExpectedOutput[];
      addOutput?: UpdateFocusSessionParams["addOutput"];
    } {
  const out: {
    expectedOutputs?: ExpectedOutput[];
    addOutput?: UpdateFocusSessionParams["addOutput"];
  } = {};
  try {
    if (args.expectedOutputs !== undefined) {
      if (!Array.isArray(args.expectedOutputs)) {
        return { error: "expectedOutputs must be an array of declared slots." };
      }
      out.expectedOutputs = args.expectedOutputs.map((item) =>
        schemas.expectedOutputWireSchema.parse(item)
      );
    }
    if (args.addOutput !== undefined && args.addOutput !== null) {
      out.addOutput = schemas.addOutputWireSchema.parse(args.addOutput);
    }
  } catch (err) {
    return {
      error: `Invalid output slot: ${err instanceof Error ? err.message : String(err)}${/\bask\b/.test(err instanceof Error ? err.message : String(err)) ? ASK_SKILL_HINT : ""}`,
    };
  }
  return out;
}

/**
 * The session's outcomes + inputs for an agent read — the ONE section reader,
 * shared with the Hub `GET /focus-sessions/:id` (see `session-outputs.ts`).
 */
async function readSessionOutcomesSection(
  sessionId: string,
  userId: string
): Promise<SessionOutcomesSection> {
  const { readSessionOutcomesSection: read } =
    await import("../../../services/focus-sessions/session-outputs.js");
  return read({ db, userId, sessionId });
}

/**
 * `outcomes` (A4) off the MCP wire, parsed by THE outcome schema
 * (`outcome-declarations.ts`). Absent ⇒ `{ list: undefined }`; malformed ⇒ a
 * refusal the model reads, naming the path — never a silent drop.
 */
async function parseOutcomesArg(raw: unknown): Promise<
  | { error: string }
  | {
      list?: import("../../../services/focus-sessions/outcome-declarations.js").OutcomeDeclaration[];
    }
> {
  if (raw === undefined || raw === null) return {};
  const { outcomeDeclarationsSchema } =
    await import("../../../services/focus-sessions/outcome-declarations.js");
  const parsed = outcomeDeclarationsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      error: `Invalid outcomes: ${issue ? `${issue.path.join(".") || "outcomes"}: ${issue.message}` : "malformed"}. Nothing was changed.${issue?.path.includes("ask") ? ASK_SKILL_HINT : ""}`,
    };
  }
  return { list: parsed.data };
}

/**
 * Args that never ask `updateFocusSession` for anything: the target, the
 * blocker edits (their own door), and `workspaceId` — the MCP URL lens injects
 * it into every call, and this tool moves a session with `moveToWorkspaceId`.
 */
const NOT_A_FIELD_UPDATE = new Set([
  "sessionId",
  "workspaceId",
  "addBlockedBySessionIds",
  "removeBlockedBySessionIds",
  "addBlockedByEntityIds",
  "removeBlockedByEntityIds",
  "addBlockedByTrackIds",
  "removeBlockedByTrackIds",
  "alsoServesTrackIds",
]);

/**
 * `alsoServesTrackIds` on `synap_update_session`: the goals this session also
 * serves, beside its `trackId` (ticket 3fb0e2c3). Refused whole (nothing
 * changed) when malformed.
 */
function parseServesEdits(
  args: Record<string, unknown>,
  max: number
): { add: string[] } | { error: string } {
  const raw = args.alsoServesTrackIds;
  if (raw === undefined || raw === null) return { add: [] };
  if (
    !Array.isArray(raw) ||
    raw.length > max ||
    !raw.every((id) => typeof id === "string" && isUuid(id))
  ) {
    return {
      error: `alsoServesTrackIds must be an array of at most ${max} goal (track) UUIDs — NOTHING WAS CHANGED.`,
    };
  }
  return { add: raw as string[] };
}

/**
 * The caller's answers to a template's declared params, off the MCP wire.
 *
 * MCP clients do not agree on how to serialise an object-valued argument: some
 * send a real JSON object, some send it JSON-ENCODED AS A STRING. This used to
 * accept only the former and silently drop the latter — and because an
 * unanswered required param becomes an owed slot, the session then told the
 * person *"Nobody supplied it"* about a value the caller had, in fact,
 * supplied. Observed live on 2026-09-21: the same call succeeded over raw HTTP
 * and lost its params through a client that string-encoded them.
 *
 * "No params" and "params I could not read" are different facts, so a string
 * that does not parse to an object THROWS rather than resolving to `undefined`
 * — a caller who sent something is told it was unusable instead of being told
 * nobody sent anything.
 */
function readParamsArg(raw: unknown): Record<string, unknown> | undefined {
  if (raw == null) return undefined;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw Object.assign(
        new Error(
          '`params` was sent as a string that is not JSON. Send it as a JSON object, e.g. {"clientName": "Acme"}.'
        ),
        { code: "BAD_REQUEST" }
      );
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    throw Object.assign(
      new Error(
        "`params` must be a JSON OBJECT of answers keyed by param name, not " +
          (Array.isArray(parsed) ? "an array" : `a ${typeof parsed}`) +
          "."
      ),
      { code: "BAD_REQUEST" }
    );
  }
  throw Object.assign(
    new Error(
      `\`params\` must be a JSON object of answers keyed by param name, not a ${typeof raw}.`
    ),
    { code: "BAD_REQUEST" }
  );
}

/**
 * `targets` on start / update: entity UUIDs (at most `SESSION_TARGETS_MAX`).
 * Absent or empty ⇒ undefined; anything else malformed ⇒ "invalid", refused
 * in words (the tool schema is advisory to the client).
 */
function readTargetsArg(raw: unknown): string[] | undefined | "invalid" {
  if (raw === undefined || raw === null) return undefined;
  if (
    !Array.isArray(raw) ||
    raw.length > SESSION_TARGETS_MAX ||
    !raw.every((id) => typeof id === "string" && isUuid(id))
  ) {
    return "invalid";
  }
  return raw.length > 0 ? (raw as string[]) : undefined;
}

const TARGETS_ARG_ERROR = `targets must be an array of at most ${SESSION_TARGETS_MAX} entity UUIDs — the things this session works on as a batch.`;

/**
 * The playbook a session starts from, off the MCP wire: a playbook UUID, or
 * null to skip matching. Some clients serialise a JSON `null` as the STRING
 * "null"; it was stored verbatim as `templateId: "null"` (live, session
 * 9a6a3528, ticket 0d4c2170), so it reads as null here. Any other non-UUID
 * string is refused in words: it named no playbook, and starting ad-hoc would
 * read as following one.
 */
function readTemplateIdArg(raw: unknown): string | null | undefined {
  if (raw === null || raw === "null") return null;
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  // Read before the guard: its false branch narrows a string to `never`.
  const shown = raw.slice(0, 80);
  if (isUuid(raw)) return raw;
  throw Object.assign(
    new Error(
      `templateId must be a playbook UUID (list_playbooks lists the ones you can start from), or null to start without one — got "${shown}".`
    ),
    { code: "BAD_REQUEST" }
  );
}

const listAgentsLogger = createLogger({ module: "mcp/list-agents" });

export const sessionHandlers: McpHandlerMap = {
  /**
   * The bounded long-poll for the person's answer (V1 G4) — how an agent the
   * pod cannot wake keeps its turn alive after an ask. Contract:
   * `services/focus-sessions/wait-for-answers.ts`. Owner-floored like the
   * poll door; the acting agent's read stamps the "Picked up" receipt.
   */
  synap_wait_for_answer: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, signal } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    if (
      args.scope !== undefined &&
      args.scope !== "session" &&
      args.scope !== "conversation"
    ) {
      return ok({ error: 'scope must be "session" or "conversation".' });
    }
    const isConversation = args.scope === "conversation";
    const sessionId =
      typeof args.sessionId === "string" ? args.sessionId.trim() : "";
    // A conversation wait may name its bound session (its runner row); it
    // needs none.
    if (!isUuid(sessionId) && !(isConversation && sessionId === "")) {
      return ok({ error: `Focus session ${sessionId || "(none)"} not found` });
    }
    let since: Date | null = null;
    if (typeof args.since === "string" && args.since.trim() !== "") {
      const parsed = new Date(args.since);
      if (Number.isNaN(parsed.getTime())) {
        return ok({
          error: "since must be an ISO timestamp — pass back `nextSince`.",
        });
      }
      since = parsed;
    }
    const timeoutSeconds =
      typeof args.timeoutSeconds === "number" ? args.timeoutSeconds : undefined;
    const kinds = parseSessionChangeKinds(args.events);
    if (!kinds.ok) return ok({ error: kinds.error });
    if (args.stamp !== undefined && typeof args.stamp !== "boolean") {
      return ok({ error: "stamp must be true or false." });
    }
    // `stamp: false` = a PEEK (a watcher): never writes the "Picked up" receipt.
    const stampReceipt = Boolean(agentUserId) && args.stamp !== false;
    if (isConversation) {
      if (!kinds.kinds) {
        return ok({
          error:
            'scope "conversation" needs `events` (the kinds to wait for, or ["all"]).',
        });
      }
      const conversation = namedConversationOf(getRequestClientKey());
      if (!conversation) {
        return ok({
          error:
            "This request names no conversation the pod can follow: send X-Synap-Conversation (`<harness>:<id>`, the synap CLI and synap-bridge do), or wait on one session with sessionId.",
        });
      }
      const changes = await waitForConversationChanges({
        userId,
        conversation,
        since,
        timeoutSeconds,
        kinds: kinds.kinds,
        runnerSessionId: sessionId || null,
        agentUserId,
        signal,
      });
      if (changes.status === "timeout") {
        return ok({
          ...changes,
          next: "Nothing changed on this conversation's sessions. Call synap_wait_for_answer again with scope conversation and since = nextSince.",
        });
      }
      return ok(changes);
    }
    if (kinds.kinds) {
      if (
        args.knownStage !== undefined &&
        args.knownStage !== null &&
        typeof args.knownStage !== "string"
      ) {
        return ok({
          error:
            "knownStage must be a stage key or null — pass back `state.currentStage`.",
        });
      }
      const changes = await waitForSessionChanges({
        sessionId,
        userId,
        since,
        timeoutSeconds,
        kinds: kinds.kinds,
        ...(args.knownStage !== undefined
          ? { knownStage: args.knownStage as string | null }
          : {}),
        stampReceipt,
        agentUserId,
        signal,
      });
      if (!changes)
        return ok({ error: `Focus session ${sessionId} not found` });
      if (changes.status === "timeout") {
        return ok({
          ...changes,
          next: "Nothing changed. Call synap_wait_for_answer again with since = nextSince and knownStage = state.currentStage.",
        });
      }
      return ok(changes);
    }
    const result = await waitForSessionAnswers({
      sessionId,
      userId,
      since,
      timeoutSeconds,
      stampReceipt,
      agentUserId,
      // The client hung up / cancelled: stop waiting, stamp nothing.
      signal,
    });
    if (!result) return ok({ error: `Focus session ${sessionId} not found` });
    if (result.status === "timeout") {
      return ok({
        ...result,
        next: "No answer yet. Call synap_wait_for_answer again with since = nextSince, or end your turn — the answer stays on the session.",
      });
    }
    return ok(result);
  },

  /**
   * The person answered in THIS chat: relay their words to the question the
   * agent asked in the pod (`relaySessionAnswer`, which owns who may relay
   * what and the stakes rule). Agent keys only — the relay is labelled with
   * the agent that carried it.
   */
  synap_relay_answer: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    if (!agentUserId) {
      return ok({
        error:
          "Only an agent relays an answer — this key acts as the person, who answers in Synap.",
      });
    }
    const sessionId =
      typeof args.sessionId === "string" ? args.sessionId.trim() : "";
    if (!isUuid(sessionId)) {
      return ok({ error: `Focus session ${sessionId || "(none)"} not found` });
    }
    // The ONE relay schema, as on the Hub door — never a hand check.
    const parsed = RelaySessionAnswerInputSchema.safeParse(args);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return ok({
        error: `${issue?.path.join(".") || "input"}: ${issue?.message ?? "invalid relay"}`,
      });
    }
    const slotLabel = parsed.data.slotLabel;
    const result = await relaySessionAnswer({
      sessionId,
      userId,
      agentUserId,
      ...parsed.data,
    });
    if (
      result.status === "relayed" ||
      result.status === "awaiting_tap" ||
      result.status === "withdrawn"
    ) {
      // When the decision was filed as a proposal (pending review), transform
      // the "failed" status to indicate it was filed for review, not that it
      // "did not land" — a proposal filing IS success, just pending approval.
      let decision: any = undefined;
      if (result.status === "relayed" && "decision" in result) {
        decision = (result as any).decision;
        if (
          decision?.status === "failed" &&
          typeof decision.reason === "string" &&
          decision.reason.includes("proposal")
        ) {
          decision = {
            status: "filed_for_review",
            message:
              "Decision was filed as a proposal pending review. The answer is recorded; the decision awaits approval.",
          };
        }
      }
      // A relayed answer's decision is PROPOSED for the person to confirm
      // (founder, 4 Dec 2026): success, never "failed".
      const decisionProposed =
        decision?.status === "filed_for_review" ||
        decision?.status === "proposed";
      return ok({
        ...result,
        ...(decision ? { decision } : {}),
        next: decisionProposed
          ? "Recorded as the person's answer, marked relayed by you. Decision was filed for review as a proposal — it is pending approval. Go on with the answer; the decision will take effect once approved."
          : result.status === "awaiting_tap"
            ? "Recorded as waiting for the person's tap: it is a commitment. Do not act on it yet — synap_wait_for_answer until they confirm."
            : result.status === "relayed"
              ? "Recorded as the person's answer, marked relayed by you. Go on with it."
              : "Withdrawn. The slot, if any, is yours again.",
      });
    }
    return ok({
      error: describeRelayRefusal(result, { sessionId, slotLabel }).message,
    });
  },

  synap_start_session: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const {
      toolName,
      args,
      userId,
      apiKeyScopes,
      agentUserId,
      confinedWorkspaceId,
    } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    // MCP tool schemas are ADVISORY — nothing validates the args server-side,
    // so a non-uuid handle would reach `eq(focusSessions.id, …)` against a
    // `uuid` column. Tell the agent what it may pass instead of letting the
    // shape become a database error. (Hub REST validates the same field with
    // `z.string().uuid()` — this is the MCP door catching up.)
    const parentSessionIdArg = args.parentSessionId;
    if (
      parentSessionIdArg !== undefined &&
      parentSessionIdArg !== null &&
      (typeof parentSessionIdArg !== "string" || !isUuid(parentSessionIdArg))
    ) {
      return ok({
        error:
          "parentSessionId must be a session UUID (the id of a session you own that you are pushing FROM).",
      });
    }
    // Same advisory-schema reason: a title is ONE line, and the blockers are
    // session handles — refused here in words, not as a varchar or uuid error.
    if (
      args.title !== undefined &&
      args.title !== null &&
      (typeof args.title !== "string" || args.title.length > SESSION_TITLE_MAX)
    ) {
      return ok({
        error: `title must be a string of at most ${SESSION_TITLE_MAX} characters — ONE line naming the session; put the outcome in goal.`,
      });
    }
    const blockedByArg = args.blockedBySessionIds;
    if (
      blockedByArg !== undefined &&
      blockedByArg !== null &&
      (!Array.isArray(blockedByArg) ||
        blockedByArg.length > 20 ||
        !blockedByArg.every((id) => typeof id === "string" && isUuid(id)))
    ) {
      return ok({
        error:
          "blockedBySessionIds must be an array of at most 20 session UUIDs — sessions you own that this one waits on.",
      });
    }
    // A decision (entity) or a goal it waits on: the cross-kind edge.
    const blockedByEntityIds = readBlockerIds(
      args,
      "blockedByEntityIds",
      "entity"
    );
    if ("error" in blockedByEntityIds) return ok(blockedByEntityIds);
    const blockedByTrackIds = readBlockerIds(args, "blockedByTrackIds", "goal");
    if ("error" in blockedByTrackIds) return ok(blockedByTrackIds);
    // The batch it works on: entity handles, refused here in words. The
    // visibility floor is the service's (`createFocusSession`).
    const targetsArg = readTargetsArg(args.targets);
    if (targetsArg === "invalid") {
      return ok({ error: TARGETS_ARG_ERROR });
    }
    // The step's time (B5), refused in words before anything is read.
    const stepTime = stepTimePatch(stepTimeArgs(args));
    if (!stepTime.ok) return ok({ error: stepDateRefusal(stepTime.invalid) });
    const suspendedIntentArg = args.suspendedIntent;
    if (
      suspendedIntentArg !== undefined &&
      suspendedIntentArg !== null &&
      (typeof suspendedIntentArg !== "string" ||
        suspendedIntentArg.length > SUSPENDED_INTENT_MAX)
    ) {
      return ok({
        error: `suspendedIntent must be a string of at most ${SUSPENDED_INTENT_MAX} characters — ONE line naming what you were about to do.`,
      });
    }
    const forOutputArg = args.forOutput;
    if (
      forOutputArg !== undefined &&
      forOutputArg !== null &&
      (typeof forOutputArg !== "string" || forOutputArg.length > 120)
    ) {
      return ok({
        error:
          "forOutput must be a string of at most 120 characters: the key of the parent's outcome this session delivers.",
      });
    }
    // `subjectRef` (W2): an identity naming the subject — the same
    // advisory-schema reason, refused in words.
    const subjectRefArg = args.subjectRef;
    if (
      subjectRefArg !== undefined &&
      subjectRefArg !== null &&
      (typeof subjectRefArg !== "object" ||
        Array.isArray(subjectRefArg) ||
        Object.entries(subjectRefArg as Record<string, unknown>).some(
          ([k, v]) =>
            !["url", "externalId"].includes(k) ||
            (v !== undefined && v !== null && typeof v !== "string")
        ))
    ) {
      return ok({
        error:
          "subjectRef must be an object with `url` and/or `externalId` (strings) — an identity naming the entity this work is about.",
      });
    }
    const subjectRef = (subjectRefArg ?? null) as {
      url?: string | null;
      externalId?: string | null;
    } | null;
    const { createFocusSession } =
      await import("../../../services/focus-sessions/create-session.js");
    const { expectedOutputWireSchema, addOutputWireSchema } =
      await import("../../../services/focus-sessions/update-session.js");
    const slots = parseSlotInputs(args, {
      expectedOutputWireSchema,
      addOutputWireSchema,
    });
    if ("error" in slots) return ok(slots);
    // `outcomes` (A4) — the one declaration; `expectedOutputs`/`criteria`
    // stay as deprecated aliases over the same storage, and both may ride one
    // call (the aliases first: they were said first).
    const outcomes = await parseOutcomesArg(args.outcomes);
    if ("error" in outcomes) return ok(outcomes);
    const { mergeOutcomesForStart, declaresVerify } =
      await import("../../../services/focus-sessions/outcome-declarations.js");
    const declared = outcomes.list
      ? mergeOutcomesForStart({
          outcomes: outcomes.list,
          expectedOutputs: slots.expectedOutputs,
          criteria: args.criteria as SessionCriterion[] | undefined,
        })
      : {
          expectedOutputs: slots.expectedOutputs,
          criteria: args.criteria as SessionCriterion[] | undefined,
        };
    let result: Awaited<ReturnType<typeof createFocusSession>>;
    try {
      result = await createFocusSession({
        userId,
        // Only what the caller PINNED is explicit: its `workspaceId` (or the
        // connector's `?workspaceId=`), confined to a bound service key's
        // space. The agent's workspace focus is NOT folded in here: it is the
        // last rung of the space ladder (`resolveSessionWorkspacePlacement`,
        // W3 D1 a), below the playbook, subject, parent and project home.
        workspaceId: confinedWorkspaceId,
        projectId: args.projectId as string | undefined,
        trackId:
          typeof args.trackId === "string" && args.trackId.trim()
            ? args.trackId.trim()
            : undefined,
        trackStage:
          typeof args.trackStage === "string" && args.trackStage.trim()
            ? args.trackStage.trim()
            : undefined,
        subjectEntityId: args.subjectEntityId as string | undefined,
        subjectRef,
        title: typeof args.title === "string" ? args.title : null,
        goal: args.goal as string,
        agentUserId,
        correlationId: args.correlationId as string | undefined,
        channelId: args.channelId as string | undefined,
        agentIds: args.agentIds as string[] | undefined,
        // `null` is the explicit opt-out of template matching; absent = match.
        templateId: readTemplateIdArg(args.templateId),
        matchTemplate: true,
        // The pod binds the playbook the FACTS name (subject kind, parent's
        // playbook, a `main red:` title); words only ever offer (d01–d03).
        bindOnFacts: true,
        // F5/F6: the project's open goals (no trackId named) and the open
        // sessions on close work — suggestions on the reply, never applied.
        offerStartContext: true,
        // Answers to the named template's declared params. Free-form on the wire
        // (the playbook owns the shape); validated against the declaration by the
        // service, with the same pure function the run funnel uses.
        params: readParamsArg(args.params),
        // Binds the session to THIS client and adopts the session the gate
        // auto-opened for it, if any (never a duplicate) — unless it is
        // started for another agent or a teammate (C7, `session-client-binding.ts`).
        clientKey: await newSessionClientKey({
          clientKey: requestClientKey(agentUserId),
          agentUserId,
          userId,
          agentIds: Array.isArray(args.agentIds)
            ? (args.agentIds as string[])
            : null,
          parentSessionId: args.parentSessionId as string | undefined,
          suspendedIntent: args.suspendedIntent as string | undefined,
        }),
        // An agent's NEW session declares what done means (F11, NO_CRITERIA).
        requireCriteria: !!agentUserId,
        // An outcome with `verify` says what done means.
        declaredVerify: declaresVerify(outcomes.list),
        // Validated by the service with the shared criteria schema.
        criteria: declared.criteria,
        // PARSED by the SHARED wire schema (see `parseSlotInputs`), never a
        // re-typed inline shape: an inline copy silently narrows what this door
        // believes a slot is, which is how the per-door shapes drifted in the
        // first place — and a cast narrows nothing while checking nothing.
        expectedOutputs: declared.expectedOutputs,
        parentSessionId: args.parentSessionId as string | undefined,
        suspendedIntent: args.suspendedIntent as string | undefined,
        forOutput: (forOutputArg as string | null | undefined) ?? null,
        // Validated above (array of UUIDs), so this narrows nothing unchecked.
        blockedBySessionIds: Array.isArray(blockedByArg)
          ? (blockedByArg as string[])
          : [],
        blockedByEntityIds,
        blockedByTrackIds,
        // P4: a step with blockers (or a date to come) is born planned unless
        // it says startNow. B5: its window and deadline, checked by the service.
        ...(args.startNow === true ? { startNow: true } : {}),
        ...stepTimeArgs(args),
        ...(targetsArg ? { targets: targetsArg } : {}),
        forceCreate: args.forceCreate === true,
      });
    } catch (err) {
      // An agent's new session that declares no criterion: a refusal the
      // agent acts on, not a fault (F11).
      if ((err as { reasonCode?: unknown })?.reasonCode === "NO_CRITERIA") {
        return ok({
          status: "refused",
          reasonCode: "NO_CRITERIA",
          error: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
    if (result.status === "deduped") {
      // Said in words, not only as a status: an agent that reads "ok" here
      // opens a second session for the same work — the duplicate this door
      // exists to stop.
      return ok({
        status: "deduped",
        message:
          "An open session with this goal already exists in this scope — continue it (pass forceCreate: true only if this is genuinely separate work).",
        session: result.session,
        sessionId: result.session.id,
        title: result.session.title,
        candidates: result.candidates,
      });
    }
    // This start already handed back the ranked playbooks — record the offer so
    // `update_session`'s nudge does not repeat it. Best-effort: a failed stamp
    // only means the offer may come once more.
    if (
      result.status === "created" &&
      (result.playbooks?.candidates.length ?? 0) > 0
    ) {
      const { claimPlaybookOffer } =
        await import("../../../services/focus-sessions/session-nudges.js");
      await claimPlaybookOffer(result.session.id, userId).catch(() => false);
    }
    // No subject named: same-name entities of kinds with a lifecycle are
    // OFFERED (weak identity — never attached), for the agent to confirm.
    const subjectCandidates =
      result.status === "created" &&
      !result.session.subjectEntityId &&
      !args.subjectEntityId &&
      !subjectRef &&
      typeof args.title === "string" &&
      args.title.trim()
        ? await (
            await import("../../../services/focus-sessions/subject-ref.js")
          ).subjectCandidatesFor(userId, args.title)
        : [];
    // METHOD ON BIND: a session started from a playbook hands the agent the
    // playbook's method (context skill + current stage: goal, expected
    // outputs, lessons, grants), the same text the IS executor's kickoff
    // carries (`renderPlaybookMethod`, one renderer for both doors). Without
    // it an MCP agent bound a playbook and learned nothing from it.
    // A bind the pod made from facts says so in ONE `binding` line instead,
    // so the start reply stays lean (d01–d03); the playbook itself reads with
    // synap_list_playbooks `playbookId`.
    const method =
      result.status === "created" &&
      result.session.playbookId &&
      !result.binding
        ? await (
            await import("../../../services/playbooks/playbook-method.js")
          ).loadBoundPlaybookMethod({
            playbookId: result.session.playbookId,
            stageKey: result.session.currentStage ?? null,
            stages: result.session.stages,
            userId,
            subjectEntityId: result.session.subjectEntityId ?? null,
          })
        : undefined;
    // Recall runs in the background right after a start; this says so, and
    // where to read it, instead of the agent concluding nothing exists.
    return ok({
      ...result,
      // The echo, never the whole row (`session-write-echo.ts`): the id, the
      // room and the outcome / criterion keys the agent continues with.
      ...(result.status === "created"
        ? { session: sessionWriteEcho(result.session, { withKeys: true }) }
        : {}),
      ...(method ? { method } : {}),
      ...(subjectCandidates.length > 0
        ? {
            subjectCandidates,
            subjectHint:
              "Same-name entities this work may be about: pass one's id as subjectEntityId (synap_update_session) to anchor it. Nothing was attached.",
          }
        : {}),
      ...(result.status === "created"
        ? {
            recall: {
              ...projectSessionRecall(result.session.metadata),
              howToRead:
                "Related captures and notes are looked up in the background and posted in the session room; read them with synap_get_session (field `recall`).",
            },
          }
        : {}),
    });
  },
  synap_complete_session: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const {
      completeFocusSession,
      isOpenQuestionsAtCloseError,
      openQuestionsRefusal,
    } = await import("../../../services/focus-sessions/complete-session.js");
    const {
      boundReason,
      closeReasonFields,
      isNotDoneAtCloseError,
      notDoneRefusal,
    } = await import("../../../services/focus-sessions/close-not-done.js");
    const reason = boundReason(args.reason);
    // The executor's reader, refusing what it would drop: a word that is not
    // `withdrawn` / `keep_as_owed` is never read as either.
    const rawDispositions = args.questionDispositions;
    let questionDispositions: CloseQuestionDisposition[] | undefined;
    if (rawDispositions !== undefined) {
      questionDispositions = readCloseQuestionDispositions(rawDispositions);
      if (
        !Array.isArray(rawDispositions) ||
        questionDispositions.length !== rawDispositions.length
      ) {
        return ok({
          error: `questionDispositions: each is {messageId, disposition: ${CLOSE_QUESTION_DISPOSITIONS.map((d) => `'${d}'`).join(" | ")}, note?}.`,
        });
      }
    }
    let result: Awaited<ReturnType<typeof completeFocusSession>>;
    try {
      result = await completeFocusSession({
        sessionId: args.sessionId as string,
        userId,
        agentUserId,
        summary: args.summary as string | undefined,
        verificationReport: args.verificationReport as
          Record<string, unknown> | undefined,
        // Every lifecycle exit, not just `closed`. The service has accepted this
        // since it was written; this door never forwarded it, so an agent could
        // record "I finished" but never "I abandoned" or "I could not" — and the
        // tRPC / Hub PATCH doors could. Validated by the tool schema's enum,
        // which derives from TERMINAL_SESSION_STATUSES.
        terminalStatus: args.terminalStatus as
          TerminalSessionStatus | undefined,
        // The service matches each id against this agent's own open
        // questions and ignores the rest.
        questionDispositions,
        // One `reason` on the wire, routed by the exit it explains: why it was
        // cancelled, or why a `closed` with required work open is done anyway.
        // Never both from one value.
        ...closeReasonFields(
          args.terminalStatus as TerminalSessionStatus | undefined,
          reason
        ),
      });
    } catch (err) {
      // Its own questions are still open: nothing closed, and the agent is
      // handed the list and the two ways out.
      if (isOpenQuestionsAtCloseError(err)) {
        return ok(openQuestionsRefusal(err));
      }
      // Required work is still open: nothing closed, and the agent is handed
      // what is left and the ways out (F11).
      if (isNotDoneAtCloseError(err)) {
        return ok(notDoneRefusal(err));
      }
      throw err;
    }
    if (!result) {
      return ok({ error: `Focus session ${args.sessionId} not found` });
    }
    // Never blocks the close (it already happened): what closed still owed —
    // ungraded criteria, a stage never advanced, outputs owed by the person.
    const { loadSessionNudges } =
      await import("../../../services/focus-sessions/session-nudges.js");
    const nudges = await loadSessionNudges({
      session: result.session,
      phase: "complete",
      userId,
      agentUserId,
    });
    // W-B2 / Q-B2: asks the close left owed by the person. Nothing retires
    // them but a cancel, so the closer withdraws or hands each one over.
    const { leftOwedAfterClose } =
      await import("../../../services/discover/loose-ends.js");
    const leftOwed = leftOwedAfterClose(result.session);
    // Gate 2: proposal pack on complete — one review unit for the session.
    return ok({
      // The status the ROW now holds — not a hardcoded "closed". With
      // terminalStatus reachable, a literal here would report every cancel and
      // every failure as a successful close.
      status: result.session.status,
      // The echo, never the whole closed row (`session-write-echo.ts`).
      session: sessionWriteEcho(result.session),
      pendingProposals: result.pendingProposals,
      counts: result.counts,
      warnings: result.warnings,
      // The criteria verdict at close (absent when the session had none read).
      ...(result.verdict ? { verdict: result.verdict } : {}),
      // Closed with required work open, for the reason the agent gave.
      ...(result.closedNotDone ? { closedNotDone: result.closedNotDone } : {}),
      // Required items that did not hold the close: someone else's move.
      ...(result.waiting ? { waiting: result.waiting } : {}),
      // `cancelled` only: what the cancel stopped, what was already running and
      // will finish, and what had already applied (undo it with a session
      // revert). Also kept on the session's `metadata.run.cancel`.
      ...(result.cancel ? { cancel: result.cancel } : {}),
      ...(nudges ? { nudges } : {}),
      ...(leftOwed ? { leftOwed } : {}),
      note:
        result.counts.pending > 0
          ? `Review pack: ${result.counts.pending} pending proposal(s) for this session — use synap_list_proposals with sessionId, or open the session room.`
          : // The status the row HOLDS, not "closed". Cancelling a session and
            // being told it "closed" is the same hardcoded-literal slip the
            // response `status` above already had — caught live: a cancel
            // returned `status:"cancelled"` while this line still said closed.
            `Session ${result.session.status} with no pending proposals in the pack.`,
    });
  },
  /**
   * Revert is a HUMAN decision — it takes back approved work — so this door
   * reverts nothing, for any caller. It answers `refused` with the session's
   * revertable proposals and a link to each, so the agent can hand the user the
   * door that does it (session room / proposal). Agent-PROPOSED revert through a
   * governed executor is a follow-up, not this tool.
   */
  synap_revert_session: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : "";
    if (!isUuid(sessionId)) {
      return ok({ error: "sessionId must be a focus session UUID." });
    }
    const [session] = await db
      .select({ id: focusSessions.id, goal: focusSessions.goal })
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .limit(1);
    if (!session) {
      return ok({ error: `Focus session ${sessionId} not found` });
    }
    const asked = [
      ...(Array.isArray(args.proposalIds) ? args.proposalIds : []),
      ...(args.proposalId !== undefined ? [args.proposalId] : []),
    ].filter((id): id is string => typeof id === "string" && isUuid(id));
    const { proposals } = await import("@synap/database");
    const { ProposalStatus } = await import("@synap/database/schema");
    const { openLink } = await import("../../../utils/deep-links.js");
    const revertable = await db
      .select({ id: proposals.id, proposalType: proposals.proposalType })
      .from(proposals)
      .where(
        and(
          eq(proposals.sessionId, sessionId),
          inArray(proposals.status, [
            ProposalStatus.APPROVED,
            ProposalStatus.AUTO_APPROVED,
          ]),
          ...(asked.length > 0 ? [inArray(proposals.id, asked)] : [])
        )
      )
      .orderBy(desc(proposals.createdAt))
      .limit(50);
    return ok({
      status: "refused",
      reason: "revert_is_a_human_decision",
      message:
        "Reverting takes back work that was already approved, so it is the user's decision — nothing was changed. Give the user the links below: from the session room or a proposal they can undo everything, only some proposals, or one item (items edited since are skipped with the reason).",
      sessionId,
      goal: session.goal,
      ...(typeof args.opKey === "string" ? { opKey: args.opKey } : {}),
      revertable: revertable.map((p) => ({
        proposalId: p.id,
        proposalType: p.proposalType,
        link: openLink(p.id),
      })),
    });
  },
  /**
   * RERUN a session as a NEW session spawned from it (same service as tRPC /
   * Hub). `dryRun` only needs read scope. An agent may rerun in `add` mode —
   * every write still lands through the governed capture/import doors, so a
   * `proposed` outcome is the normal answer — but `replace` reverts approved
   * work and is refused by the service as a human decision.
   */
  synap_rerun_session: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    const dryRun = args.dryRun === true;
    requireScope(apiKeyScopes, dryRun ? "mcp.read" : "mcp.write", toolName);
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : "";
    if (!isUuid(sessionId)) {
      return ok({ error: "sessionId must be a focus session UUID." });
    }
    if (args.mode !== "replace" && args.mode !== "add") {
      return ok({ error: "mode must be 'replace' or 'add'." });
    }
    const ids = Array.isArray(args.sourceDocumentIds)
      ? args.sourceDocumentIds.filter(
          (id): id is string => typeof id === "string" && isUuid(id)
        )
      : [];
    const reasoning =
      typeof args.reasoning === "string"
        ? args.reasoning.slice(0, 2000)
        : undefined;
    const [{ rerunSession }, { createHubProtocolCallerContext }] =
      await Promise.all([
        import("../../../services/focus-sessions/rerun-session.js"),
        import("../../hub-protocol/utils.js"),
      ]);
    const callerContext = await createHubProtocolCallerContext(
      userId,
      apiKeyScopes,
      null,
      null,
      null,
      agentUserId ?? null
    );
    const result = await rerunSession({
      sessionId,
      userId,
      mode: args.mode,
      ...(ids.length > 0 ? { scope: { sourceDocumentIds: ids } } : {}),
      dryRun,
      ...(reasoning ? { reason: reasoning } : {}),
      agentUserId: agentUserId ?? null,
      callerContext,
    });
    return ok(result);
  },
  /**
   * CONTINUE AT <STAGE> — the same service and body as tRPC
   * `focusSessions.continueRun` and Hub `POST /focus-sessions/:id/continue`.
   * A person's move: an agent key is refused by the service with the reason.
   */
  synap_continue_session: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : "";
    if (!isUuid(sessionId)) {
      return ok({ error: "sessionId must be a focus session UUID." });
    }
    const { continueStoppedRun } =
      await import("../../../services/focus-sessions/continue-run.js");
    return ok(
      await continueStoppedRun({
        sessionId,
        userId,
        agentUserId: agentUserId ?? null,
      })
    );
  },
  /**
   * START AN ORCHESTRATOR (D5) — the same service and input schema as tRPC
   * `focusSessions.startOrchestrator` and Hub `POST /focus-sessions/orchestrate`.
   */
  synap_start_orchestrator: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const { startOrchestrator } =
      await import("../../../services/focus-sessions/start-orchestrator.js");
    return ok(
      await startOrchestrator({
        userId,
        agentUserId: agentUserId ?? null,
        input: args,
        boundWorkspaceId: ctx.keyWorkspaceId ?? null,
      })
    );
  },
  synap_get_session: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // No id named ⇒ the SAME resolver a write is attributed through: this
    // client's own session, else the single unclaimed open work session.
    // Several unclaimed and none bound ⇒ no guess, said in words.
    const explicitId =
      typeof args.sessionId === "string" && args.sessionId.trim() !== ""
        ? args.sessionId
        : undefined;
    const ambient = explicitId
      ? undefined
      : await resolveAmbientSession(userId, agentUserId);
    const wantedId = explicitId ?? ambient?.sessionId;
    if (!wantedId) {
      // This conversation started several open sessions — none is guessed.
      if (ambient?.clientSessions) {
        return ok({
          session: null,
          message: `This conversation has ${ambient.clientSessions.count} open sessions, so none is guessed — pass sessionId to read one.`,
          sessions: ambient.clientSessions.sessions,
        });
      }
      const openCount = ambient?.unclaimedOpenCount ?? 0;
      return ok({
        session: null,
        message:
          openCount > 1
            ? `${openCount} sessions are open and none is bound to you — pass sessionId to read one, or start your own with synap_start_session.`
            : "You have no open focus session. Start one with synap_start_session.",
      });
    }
    // A malformed handle (e.g. a display-truncated id) must not reach
    // `eq(focusSessions.id, wantedId)` — postgres throws invalid-uuid-syntax
    // there, which surfaces as a tool-call error rather than "not found".
    // Same as Hub REST GET /focus-sessions/:id.
    if (!isUuid(wantedId)) {
      return ok({ error: `Focus session ${wantedId} not found` });
    }
    const [session] = await db
      .select()
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, wantedId), eq(focusSessions.userId, userId))
      )
      .limit(1);
    if (!session) {
      return ok({ error: `Focus session ${wantedId} not found` });
    }
    // `detail` (C8): `full` (default, as ever) · `lean` (what a wake needs, no
    // other session's deploys) · `deploys` (the owner's deploys, by commit).
    // MCP schemas are ADVISORY, so an off-enum value is answered in words.
    const detail = parseSessionReadDetail(args.detail);
    if (detail === null) {
      return ok({ error: SESSION_READ_DETAIL_ERROR(args.detail) });
    }
    if (detail === "deploys") {
      return ok(
        await readSessionDeploys(session, {
          userId,
          commitSha:
            typeof args.commitSha === "string" && args.commitSha.trim() !== ""
              ? args.commitSha.trim()
              : undefined,
        })
      );
    }
    if (detail === "lean") {
      const lean = await readLeanSession(session, { userId });
      // The session's own header, never its whole row (stages' goals,
      // metadata.prompt and runTurns made a lean read 18,987 characters), and
      // the reply fitted under the cap: a program reads it (finding 69fdd2e6).
      return ok(
        fitReply({
          session: projectLeanSessionHeader(await withParentSessionId(session)),
          ...lean,
          ...(ambient?.sessionId
            ? { inferred: true, via: ambient.source }
            : {}),
        })
      );
    }
    // Detour lineage, DERIVED from the `spawned_from` edge — never a column, so
    // there is exactly one store for "what was this forked from". ONE
    // projection, shared with the tRPC `focusSessions.get`.
    // The continuation packet — the SAME projection tRPC `focusSessions.get`
    // returns (founder decision D4: always included on a session read).
    const { projectContinuationPacket } =
      await import("../../../services/focus-sessions/continuation-packet.js");
    return ok({
      session: await withParentSessionId(session),
      continuation: await projectContinuationPacket(session, { userId }),
      // OUTCOMES / INPUTS (A4) — the one projection every surface reads
      // (`projectSessionOutcomes` via `listSessionOutputsWithOutcomes`). A
      // failed read says `unavailable`, never an empty list.
      outcomes: await readSessionOutcomesSection(session.id, userId),
      // RECALL — captures / notes the pod found that may help this session
      // (`session-recall.ts`): pending · ok · empty · failed, never folded.
      recall: projectSessionRecall(session.metadata),
      // COST — what the session's latest run spent (the lean read's field).
      cost: readRunCost(session.metadata),
      ...(ambient?.sessionId
        ? {
            inferred: true,
            via: ambient.source,
          }
        : {}),
    });
  },
  synap_list_agents: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, userId, agentUserId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // The roster for the PERSON the key acts for: whose work it is decides
    // which agents may take it (the route's floor). The calling agent decides
    // only `handOff` — what ITS hand-off would do (direct / asks you).
    const roster = await readAgentsForHandoff(userId, {
      callerAgentUserId: agentUserId,
    });
    const { page, paging } = pageSlice(
      roster.agents,
      ctx.args,
      LIST_PAGE_DEFAULT,
      LIST_PAGE_MAX
    );
    // The person's devices: kind, status and resources; a computer's
    // `principalUserId` is its `computers[]` `agentUserId`. `computers[]`
    // stays for two releases. A key whose grant does not read devices, or a
    // failed read, is said (`devices: null` + `devicesError`), never an empty
    // list beside a full `computers[]`, and never costs the roster above.
    let devices: ReturnType<typeof agentDeviceRow>[] | null = null;
    let devicesError: string | undefined;
    if (!devicesReadableByGrant(getRequestGrant())) {
      devicesError =
        "Not granted: this key's grant does not read devices (installation.read).";
    } else {
      try {
        devices = (
          await listFleetDevices(
            AccessContext.agent({ userId, agentUserId: agentUserId ?? null })
          )
        ).map(agentDeviceRow);
      } catch (err) {
        listAgentsLogger.warn({ err }, "devices unreadable");
        devicesError = "The devices could not be read. Try again.";
      }
    }
    return ok({
      ...roster,
      devices,
      ...(devicesError ? { devicesError } : {}),
      agents: page,
      ...paging,
    });
  },
  synap_list_sessions: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const statusArg = (args.status as string | undefined) ?? "open";
    // MCP schemas are ADVISORY — nothing validates `status` server-side, so
    // an off-enum value ("done", "completed") would silently match zero rows
    // instead of telling the agent what it may ask for.
    if (
      statusArg !== "open" &&
      statusArg !== "all" &&
      !(SESSION_STATUSES as readonly string[]).includes(statusArg)
    ) {
      return ok({
        error: `Unknown session status '${statusArg}'. Valid values: ${SESSION_STATUSES.join(", ")}, plus 'open' (any non-terminal) and 'all'.`,
      });
    }
    // Population lens (`services/focus-sessions/session-kind.ts`). MCP schemas
    // are ADVISORY — nothing validates args server-side — so an off-enum value
    // is answered with the vocabulary rather than silently matching zero rows.
    // NO kind named = every kind EXCEPT the sessions an automation opened
    // (decision 90897bca, 27 Nov 2026: "AIs that check the latest sessions get
    // no automation sessions until they ask for automations"), like the Hub
    // REST door; unlike tRPC's `work`, because the runs an agent starts on a
    // playbook read `run` and it wants them, and the write receipts too.
    // Asking for automations = naming a kind, a flow (`playbookId` or
    // `automationId`: both name runs explicitly) or a subject.
    const kindNamed = args.kind as string | undefined;
    const kindArg = kindNamed ?? "all";
    if (
      kindArg !== "all" &&
      !(SESSION_KINDS as readonly string[]).includes(kindArg)
    ) {
      return ok({
        error: `Unknown session kind '${kindArg}'. Valid values: ${SESSION_KINDS.join(", ")}, plus 'all'.`,
      });
    }
    const idArg = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const subjectEntityId = idArg(args.subjectEntityId);
    // The subject predicate compares as text, so a malformed id would match
    // nothing instead of failing: say so.
    if (subjectEntityId && !isUuid(subjectEntityId)) {
      return ok({
        error: `subjectEntityId is not a valid id: ${subjectEntityId}`,
      });
    }
    // THE session WHERE (`sessionListConditions`), shared with tRPC
    // `focusSessions.list` and Hub REST `GET /focus-sessions` — this door used
    // to hand-write its own copy. What differs is only what it passes:
    //   - the floor: owner-only (`roster: false`), as every agent door reads
    //     (decision C v1, `rosterReadFor`), now with the key's grant ANDed by
    //     `sessionReadableWhere` like every other session read;
    //   - the agent-door defaults: every lens (`lens: "all"` — no triage
    //     narrow, an agent looks for the drafts it just opened) and, with no
    //     kind named, every kind but the sessions an automation opened;
    //   - the URL lens auto-injects workspaceId/projectId — honoured as
    //     lenses, never as an authorization boundary.
    // `subjectEntityId` now reads the ONE subject predicate the Hub door
    // reads (`sessionSubjectWhere`): sessions whose subject is the thing, or
    // worker sessions that target it.
    const conditions = sessionListConditions({
      userId,
      scope: {
        workspaceLens: idArg(args.workspaceId),
        projectLens: idArg(args.projectId),
      },
      status:
        statusArg === "open"
          ? [...OPEN_SESSION_STATUSES]
          : (statusArg as SessionStatus | "all"),
      lens: "all",
      kind: kindArg as (typeof SESSION_KINDS)[number] | "all",
      // Flow DEFINITION filters — the same two the tRPC and Hub REST doors
      // take. Each names a definition, never one execution. Pair with kind
      // 'run' or 'all': every flow-linked row classifies as a run.
      flow: {
        playbookId: idArg(args.playbookId),
        automationId: idArg(args.automationId),
      },
      trackId: idArg(args.trackId),
      subject: subjectEntityId
        ? { kind: "entities", entityIds: [subjectEntityId] }
        : undefined,
      roster: false,
      // Asking for automations: a kind, a flow (a playbook's runs can be
      // automation-opened), or one thing's sessions (its workers' runs are
      // automation-opened and bounded).
      withoutAutomationSessions:
        kindNamed === undefined &&
        !idArg(args.playbookId) &&
        !idArg(args.automationId) &&
        !subjectEntityId,
    });
    // PAGING (plan 9992207a, c-paging): `offset` walks past the 50-row page;
    // one row past it tells whether another page exists. `id` breaks ties so
    // two sessions started in the same instant never swap between pages.
    const detailArg = (args.detail as string | undefined) ?? "lean";
    if (detailArg !== "lean" && detailArg !== "full") {
      return ok({
        error: `Unknown detail '${detailArg}'. Valid values: lean (default), full.`,
      });
    }
    const limit = pageLimit(args.limit, 20, SESSIONS_PAGE_MAX);
    const offset = pageOffset(args.offset);
    const page = await db
      .select()
      .from(focusSessions)
      .where(and(...conditions))
      .orderBy(desc(focusSessions.startedAt), desc(focusSessions.id))
      .limit(limit + 1)
      .offset(offset);
    const hasMore = page.length > limit;
    const sessions = hasMore ? page.slice(0, limit) : page;
    // Derived lineage for the whole page in ONE query (never N+1, never a
    // column) — the same projection the tRPC `focusSessions.list` uses.
    //
    // `triage` rides along for the SAME reason it does there: it is pure (no
    // query), and an agent that had to re-derive "is this waiting on a human?"
    // from origin + status + metadata would be writing the second, drifting
    // copy of a predicate that `services/focus-sessions/triage.ts` owns.
    //
    // No `lens` here on purpose. The tRPC door's default EXCLUDES triage rows
    // because a person's working list must not fill with drafts they never
    // asked for; an agent listing sessions is usually looking for the ones it
    // just opened, so hiding them would be the wrong default at this door.
    // The flag makes the distinction visible either way.
    // `kind` rides along on every row for the same reason `triage` does: pure,
    // no query, and the ONE place the predicate is decided.
    const rows = attachSessionKind(
      attachTriage(await attachParentSessionIds(sessions))
    );
    // `fields`: columns the caller names, added WHOLE to each lean row, so a
    // read across many sessions (e.g. one playbook's runs: stages, outcomes)
    // costs what it needs, not the 62 KB `full` page. A name no row carries is
    // said in `unknownFields`, never silently dropped.
    const named = Array.isArray(args.fields)
      ? [
          ...new Set(
            (args.fields as unknown[]).filter(
              (f): f is string => typeof f === "string" && f !== ""
            )
          ),
        ]
      : [];
    const known = new Set(rows.flatMap((r) => Object.keys(r)));
    const extra = rows.length ? named.filter((f) => known.has(f)) : named;
    const unknownFields = rows.length ? named.filter((f) => !known.has(f)) : [];
    return ok({
      // `lean` (default): the row an agent scans to pick a session — a full
      // row carries goal, criteria, stages and metadata, 62 KB for one page.
      // `full` is the whole row; `synap_get_session` reads one in depth.
      sessions:
        detailArg === "full"
          ? rows
          : rows.map((r) => ({
              id: r.id,
              title: r.title,
              status: r.status,
              kind: r.kind,
              trackId: r.trackId,
              projectId: r.projectId,
              workspaceId: r.workspaceId,
              updatedAt: r.updatedAt,
              ...Object.fromEntries(
                extra.map((f) => [f, (r as Record<string, unknown>)[f]])
              ),
            })),
      ...(unknownFields.length ? { unknownFields } : {}),
      count: sessions.length,
      offset,
      ...(hasMore ? { nextOffset: offset + limit } : {}),
    });
  },
  synap_get_work_graph: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, args, userId, apiKeyScopes, keyWorkspaceId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // MCP schemas are ADVISORY — nothing validates args server-side — so an
    // off-vocabulary value is answered with the vocabulary, never silently
    // read as "nothing matches".
    const windowHours =
      args.windowHours === undefined ? undefined : Number(args.windowHours);
    if (
      windowHours !== undefined &&
      (!Number.isInteger(windowHours) ||
        windowHours < 1 ||
        windowHours > WORK_GRAPH_MAX_WINDOW_HOURS)
    ) {
      return ok({
        error: `windowHours must be an integer from 1 to ${WORK_GRAPH_MAX_WINDOW_HOURS}.`,
      });
    }
    // Agent-door defaults, as synap_list_sessions: every lens, and with no
    // kind named every kind except the sessions an automation opened
    // (`buildWorkGraph`'s default window, decision 90897bca).
    const kindNamed = args.kind as string | undefined;
    const kindArg = kindNamed ?? "all";
    if (
      kindArg !== "all" &&
      !(SESSION_KINDS as readonly string[]).includes(kindArg)
    ) {
      return ok({
        error: `Unknown session kind '${kindArg}'. Valid values: ${SESSION_KINDS.join(", ")}, plus 'all'.`,
      });
    }
    const lensArg = (args.lens as string | undefined) ?? "all";
    if (lensArg !== "default" && lensArg !== "triage" && lensArg !== "all") {
      return ok({
        error: `Unknown lens '${lensArg}'. Valid values: default, triage, all.`,
      });
    }
    const trackIdArg = typeof args.trackId === "string" ? args.trackId : "";
    const rootArg =
      typeof args.rootSessionId === "string" ? args.rootSessionId : "";
    if (trackIdArg && rootArg) {
      return ok({ error: "Pass trackId or rootSessionId, not both." });
    }
    const playbookIdArg =
      typeof args.playbookId === "string" ? args.playbookId : "";
    const subjectEntityIdArg =
      typeof args.subjectEntityId === "string" ? args.subjectEntityId : "";
    for (const [name, value] of [
      ["trackId", trackIdArg],
      ["rootSessionId", rootArg],
      ["playbookId", playbookIdArg],
      ["subjectEntityId", subjectEntityIdArg],
    ] as const) {
      if (value && !isUuid(value)) {
        return ok({ error: `${name} is not a valid id: ${value}` });
      }
    }
    const detailArg = (args.detail as string | undefined) ?? "lean";
    if (detailArg !== "lean" && detailArg !== "full") {
      return ok({
        error: `Unknown detail '${detailArg}'. Valid values: lean (default), full.`,
      });
    }
    // The URL lens auto-injects workspaceId/projectId — honoured as lenses,
    // never as an authorization boundary (the floor is the owner). The
    // workspace lens is the CONFINED one (`adapter.ts`): a workspace-bound key
    // reads its own workspace when it names none, and 403s before here on
    // another.
    const lensOf = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    // Loaded on call, like the continuation packet above: the graph service
    // pulls the next-move reads, which this handler module must not load at
    // tool-listing time.
    const { buildWorkGraph } =
      await import("../../../services/focus-sessions/work-graph.js");
    const graph = await buildWorkGraph({
      userId,
      scope: {
        workspaceLens: ctx.confinedWorkspaceId,
        projectLens: lensOf(args.projectId),
      },
      windowHours,
      kind:
        kindNamed === undefined
          ? undefined
          : (kindArg as (typeof SESSION_KINDS)[number] | "all"),
      lens: lensArg,
      // An agent door reads owner-only (decision C v1, `rosterReadFor`).
      roster: false,
      boundWorkspaceId: keyWorkspaceId ?? undefined,
      focus: trackIdArg
        ? { trackId: trackIdArg }
        : rootArg
          ? { rootSessionId: rootArg }
          : undefined,
      playbookId: playbookIdArg || undefined,
      subjectEntityId: subjectEntityIdArg || undefined,
    });
    return ok({
      // `lean` (default): enough to draw and to choose — a full node carries
      // goal, criteria, stages and metadata (the list measured 62 KB for 50).
      nodes:
        detailArg === "full"
          ? graph.nodes
          : graph.nodes.map((n) => ({
              id: n.id,
              title: n.title,
              status: n.status,
              kind: n.kind,
              parentSessionId: n.parentSessionId,
              trackId: n.trackId,
              trackStage: n.trackStage,
              playbookId: n.playbookId,
              currentStage: n.currentStage,
              // The stage's own name, from the session's stage snapshot (the
              // stage reader every track surface uses); null = no stage.
              currentStageName: n.currentStage
                ? (readTrackStage(n.stages, n.currentStage)?.name ?? null)
                : null,
              playbookMatch: n.playbookMatch ?? null,
              projectId: n.projectId,
              workspaceId: n.workspaceId,
              updatedAt: n.updatedAt,
              inWindow: n.inWindow,
              nextMove: {
                kind: n.nextMove.kind,
                actor: n.nextMove.actor,
                label: n.nextMove.label,
              },
            })),
      edges: graph.edges,
      pullRequests: graph.pullRequests,
      holds: graph.holds,
      goals: graph.goals,
      decisions: graph.decisions,
      entities: graph.entities,
      sections: graph.sections,
      window: graph.window,
    });
  },
  synap_get_work_release: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, userId, apiKeyScopes } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    // Loaded on call, like the work graph: the read pulls the liveness reads,
    // which this handler module must not load at tool-listing time.
    const { readWorkRelease } =
      await import("../../../services/dev-loop/work-release.js");
    // An agent door reads sessions owner-only (decision C v1, `rosterReadFor`).
    return ok(await readWorkRelease({ userId, roster: false }));
  },
  synap_get_timeline: async (ctx: McpToolContext): Promise<CallToolResult> => {
    const { toolName, userId, apiKeyScopes, agentUserId, keyWorkspaceId } = ctx;
    requireScope(apiKeyScopes, "mcp.read", toolName);
    const { readTimeline, timelineSubjectOf } =
      await import("../../../services/timeline/read-timeline.js");
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    const subject = timelineSubjectOf({
      goalId: str(ctx.args.goalId),
      sessionId: str(ctx.args.sessionId),
      pr: str(ctx.args.pr),
    });
    if (!subject.ok) return ok({ error: subject.error });
    // Same rule as Hub `GET /timeline`: a goal's history has no workspace
    // lens yet, so a workspace-bound key is refused it.
    if (keyWorkspaceId && subject.subject.kind === "goal") {
      return ok({
        error:
          "A workspace-bound key cannot read a goal's history: it has no workspace lens yet.",
      });
    }
    const timeline = await readTimeline(subject.subject, {
      userId,
      agentUserId: agentUserId ?? null,
      isHubProtocol: true,
      ...(keyWorkspaceId ? { lens: keyWorkspaceId } : {}),
    });
    if (!timeline) {
      return ok({
        error: `No ${subject.subject.kind === "goal" ? "goal" : "session"} with that id is yours.`,
      });
    }
    return ok(timeline);
  },
  synap_update_session: async (
    ctx: McpToolContext
  ): Promise<CallToolResult> => {
    const { toolName, userId, apiKeyScopes, agentUserId } = ctx;
    let args = ctx.args;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    /**
     * REFUSE LOUDLY rather than accept and drop.
     *
     * `updateFocusSession` does not take `stages`; `focus_sessions.stages`
     * (migration 0270) is written by the tRPC `focusSessions.update` door,
     * which builds its own `set`. This handler forwards a fixed list of fields
     * and ignores everything else — so a caller passing `stages` got
     * `status: "updated"`, a moved `updatedAt`, and an unchanged column.
     * Verified live on the pod 2026-09-22: the call returned "updated" with
     * `stages: []` still on the row.
     *
     * That is the same silent-drop shape `unsupportedUpdateFieldError` exists
     * for on the Hub REST door — which names `stages` already. This door had
     * the identical lie and nobody had looked. A receipt that reports success
     * for work it did not do is a blocker whatever it cost, because the next
     * agent believes it too.
     *
     * ⚠️ Like the Hub REST list, this is HAND-MAINTAINED and that is the known
     * weakness (see that function's own docblock). The real fix is to DERIVE
     * the refused set from the fields this handler actually forwards. Until
     * then, a field added to the tRPC door and not to this one repeats exactly
     * this bug.
     */
    if (args && typeof args === "object" && "stages" in args) {
      return ok({
        error:
          "stages is not supported by synap_update_session — NOTHING WAS CHANGED. A session's own phase snapshot (focus_sessions.stages) is written through the tRPC focusSessions.update door, which the browser and relay use. Seeding from a playbook happens automatically at instantiate.",
      });
    }
    // Every OTHER key the schema does not declare is refused the same way, with
    // the valid inputs listed — never accepted and dropped. Live 2026-10-21/22:
    // `reopenOutput` and `addOutputs` both returned "updated" and changed
    // nothing. The valid set is the tool's own declared schema (undeclared-args.ts).
    const undeclared = await refuseUndeclaredArgs("synap_update_session", args);
    if (undeclared) return undeclared;

    /**
     * NO `sessionId` (F2, plan v5) — the session THIS conversation started,
     * when it started exactly one that is still open (`resolveClientOpenSession`
     * — never an auto-opened receipt, never a guess among several). So the PR
     * hook can say "record it" in one call with no id. Several, none, a shared
     * key or a failed read: refused in words, with the list when there is one.
     */
    let inferredSession: { sessionId: string; title: string } | undefined;
    if (typeof args.sessionId !== "string" || args.sessionId.trim() === "") {
      const { resolveClientOpenSession, requestClientKey } =
        await import("../../../services/focus-sessions/resolve-work-session.js");
      const found = await resolveClientOpenSession({
        userId,
        clientKey: requestClientKey(agentUserId),
      });
      switch (found.status) {
        case "one":
          args = { ...args, sessionId: found.sessionId };
          inferredSession = { sessionId: found.sessionId, title: found.title };
          break;
        case "several":
          return ok({
            error: `sessionId is required: this conversation has ${found.count} open sessions, so none is guessed — NOTHING WAS CHANGED. Send the call again with the sessionId of the one this belongs to.`,
            sessions: found.sessions,
          });
        case "stale":
          return ok({
            error: `sessionId is required: this conversation has no open session, and the one it started went quiet (stale) — NOTHING WAS CHANGED. If this belongs to it, send the call again with its sessionId (the write brings it back); otherwise start one with synap_start_session.`,
            sessions: found.sessions,
          });
        case "none":
          return ok({
            error:
              "sessionId is required: this conversation started no session that is still open — NOTHING WAS CHANGED. Start one with synap_start_session, or pass the sessionId of the session this belongs to.",
          });
        case "no_client":
          return ok({
            error:
              "sessionId is required: this connection cannot tell your conversation apart from others on the same key — NOTHING WAS CHANGED. Pass the sessionId.",
          });
        case "unavailable":
          return ok({
            error:
              "sessionId is required: your open sessions could not be read just now — NOTHING WAS CHANGED. Pass the sessionId.",
          });
      }
    }
    /**
     * Said on EVERY reply once the session was resolved for the caller — the
     * id and title it landed on, refusals included (rv-be-needs S1: teammates
     * share one client key, so the caller must see WHICH session it was).
     */
    const reply = (body: object): CallToolResult =>
      ok(
        inferredSession
          ? { ...body, inferred: true, via: "client", inferredSession }
          : body
      );

    const blockerEdits = parseBlockerEdits(args);
    if ("error" in blockerEdits) return reply(blockerEdits);
    const { SERVES_TRACK_IDS_MAX, addSessionServes } =
      await import("../../../services/focus-sessions/session-serves.js");
    const servesEdits = parseServesEdits(args, SERVES_TRACK_IDS_MAX);
    if ("error" in servesEdits) return reply(servesEdits);
    // Blockers and served goals are both EDGES on the session, each through
    // the dependency door with its own governance: applied together, after
    // the owner floor, and reported per id.
    const editsLinks =
      hasBlockerEdits(blockerEdits) || servesEdits.add.length > 0;

    /**
     * BLOCKERS ON A RUNNING SESSION — "this session now waits on that one",
     * and its undo. Not a field of the session row: each edge goes through the
     * dependency doors with its OWN governance (`link/create` | `link/delete`),
     * exactly as start's `blockedBySessionIds` does — adds through
     * `addCreateTimeBlockers` (owner floor on both sessions, cycle refused),
     * removes through `removeSessionBlockers` (the governed delete). Reported
     * per id, never folded: `blockerLinks` (linked | proposed | failed) and
     * `blockerRemovals` (removed | absent | proposed | failed). A decision
     * (entity) or a goal it waits on goes through THE governed dependency
     * door (`unit-blockers.ts`) and is reported in the same two lists.
     */
    const applyBlockerEdits = async (): Promise<Record<string, unknown>> => {
      if (!editsLinks) return {};
      const { addCreateTimeBlockers, removeSessionBlockers } =
        await import("../../../services/focus-sessions/session-blocked-by.js");
      const { applyUnitBlockerEdits } =
        await import("../../../services/links/unit-blockers.js");
      const sessionId = args.sessionId as string;
      const sessionLinks =
        blockerEdits.session.add.length > 0
          ? await addCreateTimeBlockers({
              sessionId,
              blockerSessionIds: blockerEdits.session.add,
              userId,
              agentUserId,
            })
          : [];
      const sessionRemovals =
        blockerEdits.session.remove.length > 0
          ? await removeSessionBlockers({
              sessionId,
              blockerSessionIds: blockerEdits.session.remove,
              userId,
              agentUserId,
            })
          : [];
      const units = await applyUnitBlockerEdits({
        from: { type: "session", id: sessionId },
        add: {
          entity: blockerEdits.entity.add,
          track: blockerEdits.track.add,
        },
        remove: {
          entity: blockerEdits.entity.remove,
          track: blockerEdits.track.remove,
        },
        userId,
        agentUserId,
        sessionId,
        door: "mcp:synap_update_session",
      });
      const links = [...sessionLinks, ...units.links];
      const removals = [...sessionRemovals, ...units.removals];
      const blockerLinks = links.length > 0 ? links : undefined;
      const blockerRemovals = removals.length > 0 ? removals : undefined;
      // The goals it also serves (`session --serves--> track`).
      const servesLinks =
        servesEdits.add.length > 0
          ? await addSessionServes({
              sessionId,
              trackIds: servesEdits.add,
              userId,
              agentUserId,
              door: "mcp:synap_update_session",
            })
          : undefined;
      return {
        ...(blockerLinks ? { blockerLinks } : {}),
        ...(blockerRemovals ? { blockerRemovals } : {}),
        ...(servesLinks ? { servesLinks } : {}),
      };
    };

    if (editsLinks) {
      // Owner floor first — the same one `updateFocusSession` applies — so a
      // session that is not the caller's is "not found", never half-edited.
      const [own] = await db
        .select({ projectId: focusSessions.projectId })
        .from(focusSessions)
        .where(
          and(
            eq(focusSessions.id, String(args.sessionId)),
            eq(focusSessions.userId, userId)
          )
        )
        .limit(1);
      if (!own) {
        return reply({
          error: `Focus session ${String(args.sessionId)} not found`,
        });
      }
      // A call that ONLY edits blockers never reaches the update membrane: an
      // empty patch there is a no-op at best and an empty proposal at worst.
      // `projectId` equal to the session's own is the URL lens, not a filing
      // (the service drops it for the same reason).
      const asked = Object.keys(args).filter(
        (k) =>
          args[k] !== undefined &&
          !NOT_A_FIELD_UPDATE.has(k) &&
          !(k === "projectId" && args[k] === own.projectId)
      );
      if (asked.length === 0) {
        return reply({
          sessionId: args.sessionId,
          ...(await applyBlockerEdits()),
          message:
            "Only this session's blockers or served goals were changed — read each id's outcome: linked / exists / removed / absent applied now; proposed was filed for review (success — do not retry); failed says why.",
        });
      }
    }
    const {
      updateFocusSession,
      expectedOutputWireSchema,
      addOutputWireSchema,
    } = await import("../../../services/focus-sessions/update-session.js");
    const slots = parseSlotInputs(args, {
      expectedOutputWireSchema,
      addOutputWireSchema,
    });
    if ("error" in slots) return reply(slots);
    // `outcomes` (A4): UPSERTED by key onto the stored lists (or onto the
    // wholesale lists this same call sent), then written through the same
    // `expectedOutputs` / `criteria` fields — one merge, one governance path.
    const outcomes = await parseOutcomesArg(args.outcomes);
    if ("error" in outcomes) return reply(outcomes);
    // A fact outcome's owner/ask/blocker is not kept: said, never silent.
    const outcomeWarnings = (
      await import("../../../services/focus-sessions/outcome-declarations.js")
    ).factOutcomeWarnings(outcomes.list);
    let outcomeLists:
      | { expectedOutputs: ExpectedOutput[]; criteria: SessionCriterion[] }
      | undefined;
    if (outcomes.list && outcomes.list.length > 0) {
      const { resolveOutcomesUpdate } =
        await import("../../../services/focus-sessions/outcome-declarations.js");
      const resolved = await resolveOutcomesUpdate({
        sessionId: args.sessionId as string,
        userId,
        outcomes: outcomes.list,
        expectedOutputs: slots.expectedOutputs,
        criteria: args.criteria as SessionCriterion[] | undefined,
      });
      if (!resolved) {
        return reply({
          error: `Focus session ${String(args.sessionId)} not found`,
        });
      }
      outcomeLists = resolved;
    }
    // The status the agent SAW (compare-and-set); a value that is no session
    // status is refused with the list, never read as "no expectation".
    const expectedStatus = SESSION_STATUSES.find(
      (st) => st === args.expectedStatus
    );
    if (args.expectedStatus != null && !expectedStatus) {
      return reply({
        error: `expectedStatus must be one of ${SESSION_STATUSES.join(" | ")}.`,
      });
    }
    const updateTargets = readTargetsArg(args.targets);
    if (updateTargets === "invalid") {
      return reply({ error: TARGETS_ARG_ERROR });
    }
    // A runner for the stage being entered: only with that advance, and
    // refused when misspelled rather than dropped.
    if (args.stageRunner !== undefined && args.stageRunner !== null) {
      if (typeof args.currentStage !== "string") {
        return reply({
          error:
            "stageRunner names who works the stage you enter: send it with currentStage.",
        });
      }
      const parsed = stageRunnerSchema.safeParse(args.stageRunner);
      if (!parsed.success) {
        return reply({
          error: `stageRunner: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        });
      }
    }
    const result = await updateFocusSession({
      sessionId: args.sessionId as string,
      userId,
      agentUserId,
      // NARROWED like `subjectEntityId` below: `null` CLEARS, a string renames,
      // anything else leaves the title alone. The length bound is the service's.
      ...(args.title === null
        ? { title: null }
        : typeof args.title === "string"
          ? { title: args.title }
          : {}),
      goal: args.goal as string | undefined,
      // Validated by the service with the shared criteria schema (a bad list
      // comes back as `denied` with the reason, never stored half-right).
      ...(outcomeLists
        ? { criteria: outcomeLists.criteria }
        : args.criteria !== undefined
          ? { criteria: args.criteria as SessionCriterion[] }
          : {}),
      // `forming` plans a started step back (P1); the service refuses it on
      // anything not started. Any other value is not a move this door makes.
      status:
        args.status === "active" ||
        args.status === "paused" ||
        args.status === "forming"
          ? args.status
          : undefined,
      ...(expectedStatus ? { expectedStatus } : {}),
      // The step's time (B5): the service refuses a malformed date in words.
      ...stepTimeArgs(args),
      // A pause's hold and the move's time (W4), checked by the service.
      ...moveHoldToolArgs(args),
      progress: args.progress as number | undefined,
      currentStage: args.currentStage as string | undefined,
      // The stage the agent SAW (compare-and-set, W6): a string or null.
      ...(typeof args.expectedStage === "string" || args.expectedStage === null
        ? { expectedStage: args.expectedStage as string | null }
        : {}),
      ...(args.stageRunner !== undefined
        ? { stageRunner: args.stageRunner as PlaybookRunner | null }
        : {}),
      addOutput: slots.addOutput,
      completeOutput: args.completeOutput as string | undefined,
      ...(typeof args.retireOutput === "string"
        ? { retireOutput: args.retireOutput }
        : {}),
      addAgentId: args.addAgentId as string | undefined,
      // NARROWED, not cast: this field has THREE meanings on the wire and a
      // blanket cast collapses two of them. `undefined` leaves the anchor,
      // `null` is the CLEAR, a string re-points it. `as string | null |
      // undefined` would let a number or an object through to the column.
      // The visibility floor is NOT re-applied here — it lives in
      // `updateFocusSession`, which is the one door every caller of this
      // service passes through; a second copy at this handler is exactly the
      // fork that made the output-ref check drift across doors.
      ...(args.subjectEntityId === null
        ? { subjectEntityId: null }
        : typeof args.subjectEntityId === "string"
          ? { subjectEntityId: args.subjectEntityId }
          : {}),
      // Validated above (entity UUIDs); the floors are the service's.
      ...(updateTargets ? { targets: updateTargets } : {}),
      // NARROWED like the subject: `null` unfiles, a string files, anything
      // else leaves it. The floor and the always-propose rule for an agent live
      // in `updateFocusSession`.
      ...(args.projectId === null
        ? { projectId: null }
        : typeof args.projectId === "string"
          ? { projectId: args.projectId }
          : {}),
      // MOVE into another Space (D12). A DISTINCT arg on purpose: the MCP URL
      // lens injects `workspaceId` into every call, so reusing that name would
      // file a move on every update. `null` = personal; the floor (room
      // members must belong) and the always-propose rule live in the service.
      ...(typeof args.moveToWorkspaceId === "string"
        ? { workspaceId: args.moveToWorkspaceId }
        : args.moveToWorkspaceId === null
          ? { workspaceId: null }
          : {}),
      // ADOPT into a track step, NARROWED like `projectId`: `null` unfiles, a
      // string files, anything else leaves it. The rules (visible track, pinned
      // stage, same project) and the always-propose rule for an agent live in
      // `updateFocusSession` → `resolveSessionTrackFiling`.
      ...(args.trackId === null
        ? { trackId: null }
        : typeof args.trackId === "string" && args.trackId.trim()
          ? { trackId: args.trackId.trim() }
          : {}),
      ...(args.trackStage === null
        ? { trackStage: null }
        : typeof args.trackStage === "string" && args.trackStage.trim()
          ? { trackStage: args.trackStage.trim() }
          : {}),
      // PARSED by the SHARED wire schema (see `parseSlotInputs`), never a
      // re-typed inline shape: an inline copy silently narrows what this door
      // believes a slot is, which is how the per-door shapes drifted in the
      // first place — and a cast narrows nothing while checking nothing.
      expectedOutputs: outcomeLists?.expectedOutputs ?? slots.expectedOutputs,
      // NARROWED like `subjectEntityId`, and for the same reason: this field
      // has THREE meanings on the wire — `undefined` leaves the playbook alone,
      // `null` RELEASES it, a string FOLLOWS it — and a blanket cast collapses
      // two of them. The stage key, the visibility floor and the refusals all
      // live in `followPlaybook`, the one door every caller reaches.
      ...(args.followPlaybookId === null
        ? { followPlaybookId: null }
        : typeof args.followPlaybookId === "string"
          ? { followPlaybookId: args.followPlaybookId }
          : {}),
      ...(typeof args.followStageKey === "string"
        ? { followStageKey: args.followStageKey }
        : {}),
      // Answers to the followed playbook's declared params. Free-form on the
      // wire (the playbook owns the shape); `followPlaybook` validates them
      // against the declaration.
      ...(args.params && typeof args.params === "object"
        ? { params: args.params as Record<string, unknown> }
        : {}),
    });
    // The field patch was refused ⇒ the blocker edits riding with it are not
    // applied either (say so; both are idempotent, so the retry is safe).
    const blockersNotApplied = editsLinks
      ? {
          blockerEdits:
            "not applied — the rest of this update was refused; fix it and send the call again.",
        }
      : {};
    switch (result.status) {
      case "not_found":
        return reply({
          error: `Focus session ${args.sessionId as string} not found`,
          ...blockersNotApplied,
        });
      case "conflict":
        // A result to re-plan on (read the status, decide again), not an error.
        return reply({ ...result, ...blockersNotApplied });
      case "denied":
        // A filing the pod applied on its own receipt still landed.
        return reply({
          error: result.reason,
          ...(result.filing ? { filing: result.filing } : {}),
          ...blockersNotApplied,
        });
      case "proposed":
        return reply({
          ...(await applyBlockerEdits()),
          status: "proposed",
          message: proposedMessageFor(
            (result as { proposalType?: string }).proposalType,
            "Focus session update proposed for review"
          ),
          proposalId: result.proposalId,
          summary: result.summary,
          reviewPath: result.reviewPath,
          reviewUrl: result.reviewUrl,
          // The filing was proposed on its own beside this proposal.
          ...(result.filing ? { filing: result.filing } : {}),
          // The criteria change, filed on its own beside this proposal.
          ...(result.criteriaChange
            ? { criteriaChange: result.criteriaChange }
            : {}),
          ...(outcomeWarnings.length > 0 ? { warnings: outcomeWarnings } : {}),
          session: null,
        });
      case "updated": {
        // What the session still owes (ungraded criteria, stage never set,
        // outputs owed by the person, a playbook offer once) — read-only,
        // computed by the ONE door-shared loader. Omitted when nothing is owed.
        const { loadSessionNudges } =
          await import("../../../services/focus-sessions/session-nudges.js");
        const nudges = await loadSessionNudges({
          session: result.session,
          phase: "update",
          userId,
          agentUserId,
        });
        // `completeOutput` rides the SUCCESS response, not an error: the rest
        // of the patch landed. Without it a refused mark is indistinguishable
        // from a completed one — the row simply comes back unchanged and the
        // agent reads that as done.
        return reply({
          ...(await applyBlockerEdits()),
          status: "updated",
          // The echo, never the whole row (`session-write-echo.ts`): what
          // changed reads off it, what is still owed rides `nudges`.
          session: sessionWriteEcho(result.session),
          // The rest applied; the criteria change was filed on its own
          // (`updateSplittingCriteria`): what applied and what waits, said.
          ...(result.criteriaChange
            ? { criteriaChange: result.criteriaChange }
            : {}),
          ...(result.retireOutput ? { retireOutput: result.retireOutput } : {}),
          // ONE CARD PER QUESTION: the card the person already has, named.
          ...(result.deduped ? { deduped: result.deduped } : {}),
          ...(result.targets ? { targets: result.targets } : {}),
          ...(result.completeOutput
            ? { completeOutput: result.completeOutput }
            : {}),
          // Same reason as `completeOutput`: a guideline covering the block
          // this patch declared must reach the agent that declared it.
          ...(result.blockGuidelines
            ? { blockGuidelines: result.blockGuidelines }
            : {}),
          // Same reason as `completeOutput`: a follow that was REFUSED (an
          // unknown stage key, a playbook already followed, a grant widening
          // sent for review) changes nothing on the row, and a caller reading
          // only the session would take the refusal for a success.
          ...(result.follow ? { follow: result.follow } : {}),
          // METHOD ON BIND, the follow door's half (see synap_start_session):
          // a session that just started following a playbook gets its method
          // in the same reply. The stage is the session's own (a follow sets
          // one only when it is named), so a stageless follow carries the
          // context skill alone.
          ...(result.follow?.action === "attached" && result.follow.playbookId
            ? {
                method: await (
                  await import("../../../services/playbooks/playbook-method.js")
                ).loadBoundPlaybookMethod({
                  playbookId: result.follow.playbookId,
                  stageKey: result.session.currentStage ?? null,
                  stages: result.session.stages,
                  userId,
                  subjectEntityId: result.session.subjectEntityId ?? null,
                }),
              }
            : {}),
          ...(result.followRefusal
            ? { followRefusal: result.followRefusal }
            : {}),
          // The facts ladder ran once because a subject or a goal just
          // arrived (d02): ONE line, what it bound and why, or the offer.
          ...(result.binding ? { binding: result.binding } : {}),
          // Which track/step it landed in, and — when the step names another
          // domain — that the session was filed where it is, not moved.
          ...(result.trackFiling ? { trackFiling: result.trackFiling } : {}),
          // Same reason as `completeOutput`: an advance whose stage names a
          // subject status that did NOT move the subject (skipped, failed, or
          // waiting on a person) changes nothing the session row shows.
          ...(result.subjectMove ? { subjectMove: result.subjectMove } : {}),
          // Who works the stage the advance entered (the stage runner).
          ...(result.stageRun ? { stageRun: result.stageRun } : {}),
          // The entered stage's check held and sent the run back: `session`
          // is where it stands now, and this says why (f9c80d6f).
          ...(result.sentBack ? { sentBack: result.sentBack } : {}),
          // Same reason as `completeOutput`: part of the patch the pod did not
          // keep as sent (an ask on a slot that is not the person's).
          ...(result.warnings || outcomeWarnings.length > 0
            ? { warnings: [...(result.warnings ?? []), ...outcomeWarnings] }
            : {}),
          // Same reason as `completeOutput`: a hand-off to another agent that
          // is WAITING on a person is not on the roster yet, and the session
          // alone reads as if it were never asked for.
          ...(result.handOff ? { handOff: result.handOff } : {}),
          // Same reason: a filing (project, space, track) WAITING on a person
          // did not land with the rest, and the session alone reads as if it
          // were never asked for.
          ...(result.filing ? { filing: result.filing } : {}),
          ...(nudges ? { nudges } : {}),
        });
      }
    }
    // Defensive: an unhandled decision must NOT fall through — every
    // FocusSessionUpdateResult status is handled above (exhaustive switch).
  },
};

/** Test-only export of the wire coercion above. */
export { readParamsArg as __readParamsArgForTest };
export { readTemplateIdArg as __readTemplateIdArgForTest };

/**
 * `plannedFor` / `dueBy` off a session tool's args (B5): a string sets, `null`
 * clears, anything else is left alone. Their shape is checked by the session
 * service (`stepTimePatch`), which refuses a malformed date in words.
 */
function stepTimeArgs(args: Record<string, unknown>): {
  plannedFor?: string | null;
  dueBy?: string | null;
} {
  const out: { plannedFor?: string | null; dueBy?: string | null } = {};
  for (const key of ["plannedFor", "dueBy"] as const) {
    const v = args[key];
    if (v === null || typeof v === "string") out[key] = v;
  }
  return out;
}
