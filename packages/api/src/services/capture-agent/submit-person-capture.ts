/**
 * submitPersonCapture — a PERSON's capture, in the one order that never loses
 * their words (founder, 29 Dec 2026: in ⌘K, Tab keeps a thought):
 *
 *   1. the words are stored FIRST, as a capture source, through the pod's one
 *      staging door (`stageIntakeSource`). If that fails this THROWS: nothing
 *      is ever reported as kept that was not;
 *   2. THEN the one structurer runs (`capture.structure`, injected as
 *      `structure` so this file imports no router), handed the stored row's id
 *      (`sourceDocumentId`) so its own staging reuses it: the words exist once;
 *   3. THEN the plan is filed through `submitCaptureGraph` as ONE pending
 *      proposal that waits for the person's yes (the governed door; nothing is
 *      applied here).
 *
 * When structuring cannot run (refused, out of credits, rate-limited, timed
 * out, threw) the stored source gets the `degraded` marker with the real
 * reason, so `restructure-degraded-captures.ts` organises it later, and the
 * outcome says so (`structure_failed` / `not_filed` + `ai`).
 *
 * Two doors call this and nothing else: REST `POST /capture/structure` (a
 * person, no agent key) and tRPC `capture.submit`. There is no second
 * structuring path and no second copy of the words.
 */

import { createLogger } from "@synap-core/core";
import {
  aiAvailabilityCopy,
  resolveAiFailureState,
  resolveAiRefusal,
  type AiAvailabilityKind,
} from "@synap-core/types/ai-availability";
import {
  deriveWorkspacePlacementView,
  type CapturePlacement,
} from "@synap-core/types";
import { db } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { pendingSwitchFromPlacement } from "../../lib/workspace-decision.js";
import { describeAiFailure } from "../../utils/ai-failure.js";
import {
  markIntakeSourceDegraded,
  stageIntakeSource,
  type IntakeDegradedMarker,
} from "../intake/stage-intake-source.js";
import { buildCaptureNarrativeSummary } from "./capture-narrative.js";
import {
  captureStructureToGraph,
  shouldPersistCapturePlan,
  type CaptureStructureLike,
} from "./capture-structure-to-graph.js";
import { describeDegradedCapture } from "./capture-degraded-guidance.js";
import {
  submitCaptureGraph,
  type SubmitCaptureGraphResult,
} from "./submit-capture-graph.js";

const logger = createLogger({ module: "submit-person-capture" });

/** The inputs a person's capture carries (the subset `capture.structure` reads). */
export interface PersonCaptureInput {
  text?: string;
  file?: unknown;
  url?: string;
  html?: string;
  context?: string;
  instructions?: string;
  previousEntities?: unknown;
}

/** How AI stands for this capture, in the words the whole product uses. */
export interface PersonCaptureAi {
  kind: AiAvailabilityKind | "unknown";
  message: string;
}

/** The words could not be stored: nothing was kept, and the caller must say so. */
export class PersonCaptureNotStoredError extends Error {
  readonly code = "PERSON_CAPTURE_NOT_STORED" as const;
  constructor(cause: unknown) {
    super("Your words could not be saved, so nothing was kept. Try again.", {
      cause,
    });
    this.name = "PersonCaptureNotStoredError";
  }
}

export type PersonCaptureOutcome =
  /** A plan was filed as ONE proposal (pending unless governance said otherwise). */
  | {
      kind: "filed";
      structure: Record<string, unknown>;
      graph: SubmitCaptureGraphResult;
      entities: ReturnType<typeof captureStructureToGraph>["entities"];
      relations: ReturnType<typeof captureStructureToGraph>["relations"];
      targetWorkspaceId: string | null | undefined;
      pendingSwitch: ReturnType<typeof pendingSwitchFromPlacement>;
      /** The stored words, when this door stored them first. */
      sourceDocumentId: string | null;
    }
  /**
   * Structuring answered but filed nothing: a question for the person
   * (`followUp`), nothing found, or a degraded fallback (`ai` is set then and
   * the source is marked for the sweep). `structure` is the structurer's own
   * answer, unchanged.
   */
  | {
      kind: "not_filed";
      structure: Record<string, unknown>;
      sourceDocumentId: string | null;
      ai: PersonCaptureAi | null;
    }
  /** AI organised it but the plan could not be filed. Words stored and marked: the sweep tries again. */
  | { kind: "filing_failed"; error: unknown; sourceDocumentId: string | null }
  /** Structuring refused, was rate-limited, timed out or threw. Words stored and marked. */
  | {
      kind: "structure_failed";
      error: unknown;
      sourceDocumentId: string | null;
      ai: PersonCaptureAi;
    };

export interface SubmitPersonCaptureArgs {
  userId: string;
  workspaceId: string | null;
  input: PersonCaptureInput;
  /** THE structurer: `captureRouter.createCaller(ctx).structure`. Injected, never re-implemented. */
  structure: (
    input: PersonCaptureInput & { sourceDocumentId?: string }
  ) => Promise<unknown>;
  database?: typeof db;
}

/** AI availability from a degraded structure answer (reason + pod-read detail). */
export function aiOfDegraded(
  reason: string | undefined,
  detail?: Parameters<typeof describeDegradedCapture>[1]
): PersonCaptureAi {
  // The reason token is the IS's own code when it proves an availability
  // state; else the failure class the pod read is the better evidence.
  const code =
    reason && resolveAiFailureState(reason) !== null
      ? reason
      : detail?.failureClass
        ? describeAiFailure(detail.failureClass).code
        : reason;
  const refusal = resolveAiRefusal(code, detail?.action ?? null);
  const copy = refusal ? aiAvailabilityCopy(refusal) : null;
  return {
    kind: refusal?.kind ?? "unknown",
    message: copy?.detail ?? describeDegradedCapture(reason, detail).message,
  };
}

/** AI availability from a thrown structuring failure, and the marker the source gets. */
export function aiOfThrown(error: unknown): {
  ai: PersonCaptureAi;
  marker: IntakeDegradedMarker;
} {
  const failure = describeAiFailure(error);
  const refusal = resolveAiRefusal(failure.code, failure.action ?? null);
  const copy = refusal ? aiAvailabilityCopy(refusal) : null;
  // A rate limit speaks its own authored sentence (it says how long to wait).
  const rateLimited =
    error instanceof TRPCError && error.code === "TOO_MANY_REQUESTS";
  return {
    ai: {
      kind: refusal?.kind ?? "unknown",
      message: copy?.detail ?? (rateLimited ? error.message : failure.message),
    },
    marker: {
      // A code that proves an availability state is its own reason; every other
      // failure (rate limit, timeout, a throw) is "reachable, did not answer",
      // the transient reason the sweep re-structures.
      reason:
        resolveAiFailureState(failure.code) !== null
          ? failure.code
          : "is_invalid_response",
      failureClass: failure.class,
      agentUserId: null,
    },
  };
}

export async function submitPersonCapture(
  args: SubmitPersonCaptureArgs
): Promise<PersonCaptureOutcome> {
  const { userId, workspaceId, input } = args;
  const database = args.database ?? db;

  // 1. The words, stored first. Only when the typed text is the whole input: a
  // link, a page or a file beside it stages through the structurer as before
  // (a reused row would swallow the second input).
  let sourceDocumentId: string | null = null;
  const textOnly = !input.file && !input.url && !input.html;
  if (textOnly && input.text?.trim()) {
    try {
      const staged = await stageIntakeSource({
        database,
        userId,
        workspaceId,
        sessionId: null,
        door: "capture",
        kind: "text",
        text: input.text,
      });
      sourceDocumentId = staged.documentId;
    } catch (err) {
      logger.error(
        { err, userId },
        "person capture: the words were NOT stored"
      );
      throw new PersonCaptureNotStoredError(err);
    }
  }

  const markDegraded = async (marker: IntakeDegradedMarker) => {
    if (sourceDocumentId) {
      await markIntakeSourceDegraded({
        database,
        userId,
        documentId: sourceDocumentId,
        degraded: marker,
      });
    }
  };

  // 2. Structure (the one structurer).
  let result: Record<string, unknown>;
  try {
    result = (await args.structure({
      ...input,
      ...(sourceDocumentId ? { sourceDocumentId } : {}),
    })) as Record<string, unknown>;
  } catch (error) {
    const { ai, marker } = aiOfThrown(error);
    await markDegraded(marker);
    return { kind: "structure_failed", error, sourceDocumentId, ai };
  }

  const plan = result as CaptureStructureLike;
  if (!shouldPersistCapturePlan(plan)) {
    // A question, nothing found, or the structurer's degraded fallback.
    if (result.degraded === true) {
      const reason =
        typeof result.degradedReason === "string"
          ? result.degradedReason
          : undefined;
      const detail = result.degradedDetail as
        Parameters<typeof describeDegradedCapture>[1] | undefined;
      await markDegraded({
        reason: reason ?? "unknown",
        ...(typeof detail?.failureClass === "string"
          ? { failureClass: detail.failureClass }
          : {}),
        agentUserId: null,
      });
      return {
        kind: "not_filed",
        structure: result,
        sourceDocumentId,
        ai: aiOfDegraded(reason, detail),
      };
    }
    return { kind: "not_filed", structure: result, sourceDocumentId, ai: null };
  }

  // 3. File the plan as a proposal that WAITS. Confirm mode: a person's later
  // yes is the existing `proposals.approve`.
  const { entities, relations } = captureStructureToGraph(plan);
  // Placement through THE destination rule as a HEADLESS door: a deterministic
  // placement is honoured; an AI suggestion is NEVER applied, it is returned
  // (`pendingSwitch`) for the person to confirm.
  const placement = (result as { placement?: CapturePlacement }).placement;
  const targetWorkspaceId = deriveWorkspacePlacementView(
    placement,
    { kind: "default" },
    { interactive: false }
  ).destination.workspaceId;
  const pendingSwitch = pendingSwitchFromPlacement(
    placement,
    (result as { targetWorkspaceConfidence?: number | null })
      .targetWorkspaceConfidence
  );
  // What the person typed rides the proposal: a rejected capture still leaves
  // a durable record (`submitCaptureGraph` enforces RAW_SOURCE_MAX_CHARS).
  const rawSource =
    input.text || input.url
      ? {
          ...(input.text ? { rawText: input.text } : {}),
          ...(input.url ? { sourceUrl: input.url } : {}),
        }
      : undefined;
  const summary = buildCaptureNarrativeSummary({
    sourceLabel: input.url ? "Web capture" : "Capture",
    instruction: input.text,
    sourceUrl: input.url,
  });
  const runSessionId = (result as { sessionId?: string | null }).sessionId;
  const echoed =
    (result as { intake?: { sourceDocumentIds?: string[] } }).intake
      ?.sourceDocumentIds ?? [];
  const sourceDocumentIds = echoed.length
    ? echoed
    : sourceDocumentId
      ? [sourceDocumentId]
      : [];
  let graph: SubmitCaptureGraphResult;
  try {
    graph = await submitCaptureGraph({
      ...(sourceDocumentIds.length ? { sourceDocumentIds } : {}),
      userId,
      workspaceId: targetWorkspaceId,
      ...(runSessionId ? { sessionId: runSessionId } : {}),
      entities,
      relations,
      ...(rawSource ? { rawSource } : {}),
      ...(summary ? { summary } : {}),
    });
  } catch (error) {
    // The words are safe: the caller must not read this as "nothing was kept"
    // and have the person type them again.
    logger.error({ err: error, userId }, "person capture: plan not filed");
    await markDegraded({
      reason: "is_invalid_response",
      failureClass: "filing_failed",
      agentUserId: null,
    });
    return { kind: "filing_failed", error, sourceDocumentId };
  }

  return {
    kind: "filed",
    structure: result,
    graph,
    entities,
    relations,
    targetWorkspaceId,
    pendingSwitch,
    sourceDocumentId,
  };
}
