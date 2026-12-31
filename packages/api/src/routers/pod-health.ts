/**
 * Pod health — the Pod health page's door (pod admin, Pod group).
 *
 *   get            — the readings with their marks, the open alerts, the
 *                    thresholds and the host actions' state. A dry run of the
 *                    SAME evaluator the 2-min cron runs (`services/pod-health`).
 *   setThresholds  — change one or more metrics' warn / critical lines,
 *                    validated (1-100, warn below critical), merged into
 *                    `pod_settings.settings.resourceAlerts`.
 *   storage        — what fills each disk, by category (`readStorageUsage`).
 *   delivery       — whether what happened is being handled on time: what
 *                    waits, retries and was given up on, per delivery lane
 *                    (`services/pod-health/delivery.ts`).
 *   retryDelivery  — put back what delivery gave up on, so it is tried again.
 *   forecasts      — what the pod forecasts (each disk's used space, growth
 *                    a day, days until full and the history fitted): the
 *                    SAME evaluation `get` reads (`podForecasts`); the frame
 *                    read `pod.forecasts` answers through it.
 *   analysis       — what pod admin's "Analyze with AI" needs, for the
 *                    viewer: the runnable "Analyze pod health" playbook, the
 *                    viewer's live run of it, and their newest pending
 *                    cleanup pack (`services/pod-health/analysis.ts`).
 *   holdResumeEvaluation    — the owner's ask to switch hold-resume's
 *                    evaluation off, and whether it IS off (the worker's
 *                    own judgement: the ask AND 7 days with no paused thing
 *                    lacking a Wait, read from the pod health metric).
 *   setHoldResumeEvaluation — THE write door of that ask (`on` | `off`): a
 *                    signed-in pod admin person only, never a key or an
 *                    agent; who and when land with the value
 *                    (`services/waits/hold-resume-evaluation.ts`).
 *   needsYouProjection      — whether the needs-you projector is on (the pod
 *                    setting `needsYouProjection`; absent = off).
 *   setNeedsYouProjection   — turn it on or off: a signed-in pod admin person
 *                    only, never a key or an agent.
 *   requestAction  — ask the host to trim the build cache, remove old release
 *                    images, or restart one service (never Postgres). Writes
 *                    a request file the host engine takes; never runs a host
 *                    command itself.
 *
 * Every procedure is pod-admin only (`podAdminProcedure`): host readings and
 * actions on the pod's machine are the pod's operator's, never a member's.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { router, podAdminProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  readPodSettingsKey,
  writePodSettingsKey,
} from "../services/media-copy/backfill-media-copy.js";
import { NEEDS_YOU_PROJECTION_SETTING } from "../services/signals/attention-projection/reactor.js";
import {
  NEEDS_YOU_SHADOW_SETTING,
  type NeedsYouShadowState,
} from "../services/signals/attention-projection/shadow.js";
import {
  applyThresholdsPatch,
  HOST_ACTIONS,
  openResourceAlerts,
  readHostActionsStatus,
  readPodHealth,
  requestHostAction,
  RESOURCE_ALERTS_SETTING,
  RESTARTABLE_SERVICES,
  THRESHOLD_METRICS,
  type ThresholdMetric,
} from "../services/pod-health/index.js";
import { podForecasts } from "../services/pod-health/forecast.js";
import { readStorageUsage } from "../services/pod-health/storage-usage.js";
import {
  readDeliveryHealth,
  retryGivenUpDeliveries,
} from "../services/pod-health/delivery.js";
import { readPodHealthAnalysis } from "../services/pod-health/analysis.js";
import {
  readHoldResumeEvaluationState,
  setHoldResumeEvaluation,
} from "../services/waits/hold-resume-evaluation.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";

const logger = createLogger({ module: "pod-health-router" });

const pair = z.object({
  warn: z.number(),
  critical: z.number(),
});

export const podHealthRouter = router({
  get: podAdminProcedure.query(async () => {
    const [{ evaluation, thresholds }, actions] = await Promise.all([
      readPodHealth(),
      readHostActionsStatus(),
    ]);
    const { explicit, ...values } = thresholds;
    return {
      level: evaluation.level,
      hostState: evaluation.hostState,
      hostSampledAt: evaluation.hostSampledAt,
      evaluatedAt: evaluation.state.evaluatedAt,
      readings: evaluation.readings,
      reclaimable: evaluation.reclaimable,
      alerts: openResourceAlerts(evaluation),
      thresholds: values,
      customized: explicit,
      actions,
      restartableServices: [...RESTARTABLE_SERVICES],
    };
  }),

  forecasts: podAdminProcedure.query(async () => {
    const { evaluation } = await readPodHealth();
    return podForecasts(evaluation);
  }),

  // "Analyze with AI" (pod health W3): the playbook, the viewer's live run
  // of it and their newest pending pack. The run door holds no second run
  // of a playbook with no subject: the page reads `live` to not start one.
  analysis: podAdminProcedure.query(({ ctx }) =>
    readPodHealthAnalysis({
      userId: requireUserId(ctx.userId),
      agentUserId: ctx.agentUserId ?? null,
      isHubProtocol: ctx.isHubProtocol,
    })
  ),

  // What fills each disk, by category (Storage page): every figure from the
  // place that already knows it, never a directory walk; null = not measured.
  storage: podAdminProcedure.query(() => readStorageUsage()),

  delivery: podAdminProcedure.query(() => readDeliveryHealth()),

  retryDelivery: podAdminProcedure.mutation(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    const result = await retryGivenUpDeliveries();
    logger.info({ userId, ...result }, "Given-up deliveries put back");
    return result;
  }),

  setThresholds: podAdminProcedure
    .input(
      z
        .object(
          Object.fromEntries(
            THRESHOLD_METRICS.map((m) => [m, pair.optional()])
          ) as Record<ThresholdMetric, z.ZodOptional<typeof pair>>
        )
        .strict()
    )
    .mutation(async ({ input }) => {
      const { thresholds } = await readPodHealth();
      const { explicit: _explicit, ...current } = thresholds;
      const next = applyThresholdsPatch(current, input);
      if (!next.ok) {
        // The page checks the same rule before it sends (its model); this
        // is the authority. The message names each refused metric.
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `thresholds_invalid: ${Object.entries(next.problems)
            .map(([metric, problem]) => `${metric}=${problem}`)
            .join(", ")}`,
        });
      }
      await writePodSettingsKey(RESOURCE_ALERTS_SETTING, next.thresholds);
      return { thresholds: next.thresholds };
    }),

  holdResumeEvaluation: podAdminProcedure.query(() =>
    readHoldResumeEvaluationState()
  ),

  setHoldResumeEvaluation: podAdminProcedure
    .input(z.object({ choice: z.enum(["on", "off"]) }))
    .mutation(async ({ ctx, input }) => {
      // How paused things resume is the pod owner's call, made in person:
      // an agent, a key or a Hub call never flips it.
      assertSignedInPerson(
        ctx,
        "Only a pod admin signed in to pod admin can change how paused work resumes."
      );
      return setHoldResumeEvaluation({
        userId: requireUserId(ctx.userId),
        choice: input.choice,
      });
    }),

  needsYouProjection: podAdminProcedure.query(async () => {
    const [on, state] = await Promise.all([
      readPodSettingsKey(NEEDS_YOU_PROJECTION_SETTING),
      readPodSettingsKey(NEEDS_YOU_SHADOW_SETTING),
    ]);
    const last = (state as NeedsYouShadowState | null)?.compared;
    return {
      enabled: on === true,
      // The last comparison with today's read, made before its repair; null =
      // none ran yet (the first ticks fill the table).
      lastRun: last ? { at: last.at, differences: last.differences } : null,
    };
  }),

  setNeedsYouProjection: podAdminProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only a pod admin signed in to pod admin can turn the needs-you projection on or off."
      );
      await writePodSettingsKey(NEEDS_YOU_PROJECTION_SETTING, input.enabled);
      logger.info(
        { userId: ctx.userId, enabled: input.enabled },
        "needs-you projection: the pod setting was changed"
      );
      return { enabled: input.enabled };
    }),

  requestAction: podAdminProcedure
    .input(
      z.object({
        action: z.enum(HOST_ACTIONS),
        service: z.string().max(40).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const result = await requestHostAction({
        action: input.action,
        service: input.service,
        requestedBy: userId,
      });
      if (!result.ok) {
        throw new TRPCError({
          code:
            result.reason === "busy"
              ? "CONFLICT"
              : result.reason === "service_not_allowed"
                ? "BAD_REQUEST"
                : "PRECONDITION_FAILED",
          // The page words each reason (busy, service_not_allowed,
          // not_ready, unavailable).
          message: result.reason,
        });
      }
      logger.info(
        {
          requestId: result.request.id,
          action: result.request.action,
          service: result.request.service,
          userId,
        },
        "Host action requested"
      );
      return { request: result.request };
    }),
});
