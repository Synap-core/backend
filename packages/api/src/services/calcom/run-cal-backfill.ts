/**
 * Cal.com backfill poller: the webhook's safety net for NEW bookings only.
 *
 * It does NOT recover a missed reschedule or cancel: it reads upcoming
 * bookings and skips every uid it knows, so a moved booking keeps its old time
 * here, and a cancelled one is not in the list at all.
 *
 * Runs on a schedule (jobs `cal-backfill-cron` → `registerCalBackfillRunner` IoC
 * slot). Lists upcoming Cal.com bookings via the `cal_list_bookings` capability
 * and turns any NOT-yet-seen booking into the same composite capture graph the
 * webhook builds (`bookingGraphFor`: the lead, the call and its attribution-
 * event), filed the same governed way — so a booking missed during pod
 * downtime / webhook misconfig still lands. Dedup is SHARED with the webhook
 * twice over: the `${uid}:BOOKING_CREATED` seen-map under
 * `metadata.calcom.webhook.seen`, and the capture idempotency key
 * (`calBookingIdempotencyKey`), so neither path double-captures even when the
 * seen-map write after a filing was lost.
 *
 * No-ops unless the cal_com tool has `metadata.calcom.backfill.enabled`. Lives in
 * @synap/api because `cal_list_bookings` (executeCapability) + submitCaptureGraph
 * are api-side; jobs invokes it in-process (jobs can't import @synap/api).
 */

import { db, tools, eq, drizzleSql } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { executeCapability } from "../capabilities/execute-capability.js";
import { submitCaptureGraph } from "../capture-agent/submit-capture-graph.js";
import { stageCaptureSources } from "../intake/record-structure-intake.js";
import { getCaptureAgentUserId } from "../capture-agent/ensure-capture-agent.js";
import {
  notifyConnectorUnhealthy,
  isConnectionAuthError,
  capErrorMessage,
  resolveNoticeChannelId,
} from "../connection-health/notify-connector-unhealthy.js";
import type { CalBookingPayload } from "./map-booking-to-graph.js";
import { bookingGraphFor, calBookingIdempotencyKey } from "./booking-graph.js";
import { resolveTool } from "../tools/resolve-tool.js";
import { webhookActsFor, webhookPartOf } from "../webhooks/webhook-acts-for.js";

const logger = createLogger({ module: "cal-backfill" });

interface CalcomToolMetadata {
  calcom?: {
    webhook?: { workspaceId?: string | null; seen?: Record<string, string> };
    backfill?: { enabled?: boolean; connectionId?: string };
  };
  [k: string]: unknown;
}

export interface RunCalBackfillResult {
  skipped?: boolean;
  reason?: string;
  processed?: number;
  proposed?: number;
  alreadySeen?: number;
}

function isCalcomBackfillEnabled(metadata: unknown): boolean {
  const calcom = (metadata as CalcomToolMetadata | null)?.calcom;
  return calcom?.backfill?.enabled === true;
}

export async function runCalBackfill(): Promise<RunCalBackfillResult> {
  // Resolve via the ONE door (resolveTool) — a cron tick with no caller
  // workspace, so an unscoped findFirst-by-name would pick an arbitrary row
  // on a pod with more than one cal_com tool.
  const calTool = await resolveTool("cal_com", isCalcomBackfillEnabled);
  if (!calTool) return { skipped: true, reason: "no_cal_tool" };

  const metadata = (calTool.metadata ?? {}) as CalcomToolMetadata;
  const backfill = metadata.calcom?.backfill;
  if (!backfill?.enabled) return { skipped: true, reason: "backfill_disabled" };

  // The webhook's own rule: whom it acts for, and where.
  const {
    userId: owner,
    workspaceId,
    held,
  } = await webhookActsFor(calTool, webhookPartOf("calcom", metadata));
  if (held) {
    logger.warn({ toolId: calTool.id, held }, "cal.com backfill held");
    return { skipped: true, reason: `held_${held}` };
  }
  const seen = metadata.calcom?.webhook?.seen ?? {};

  // List upcoming bookings via the capability (enriched responseShape → bookings[]).
  const cap = await executeCapability({
    verbId: "cal_list_bookings",
    parameters: { status: "upcoming" },
    userId: owner,
    workspaceId,
    connectionSelector: backfill.connectionId
      ? { connectionId: backfill.connectionId }
      : undefined,
    // A cron listing of bookings: each lands through its own staged raw +
    // capture graph, so a per-tick recall fact would only be noise.
    observability: "mirror",
  });
  const capErr = capErrorMessage(cap);
  if (capErr && isConnectionAuthError(capErr)) {
    await notifyConnectorUnhealthy({
      connectorKey: "cal_com",
      connectorName: "Cal.com",
      reconnectHint:
        "Re-enter the Cal.com API key for the `cal_com` connector (Sources › Add a source).",
      userId: owner,
      workspaceId,
      watermarkToolId: calTool.id,
      // System notice → the configured feedback/notices channel (if the operator
      // set one); no feature channel fallback here.
      discordTeamChannelId: resolveNoticeChannelId(metadata, undefined),
      errorMessage: capErr,
    });
    return { skipped: true, reason: "cal_connection_unhealthy" };
  }
  if (cap.kind !== "run") {
    logger.warn(
      { capKind: cap.kind },
      "cal_list_bookings did not run — skipping"
    );
    return { skipped: true, reason: `cal_list_${cap.kind}` };
  }

  const result = cap.result as { bookings?: CalBookingPayload[] } | undefined;
  const bookings = Array.isArray(result?.bookings) ? result!.bookings : [];

  // Capture acts, through the membership of the tool's person.
  const captureAgentId = await getCaptureAgentUserId();
  // Keys added by THIS run only — the DB write below merges them into the
  // live column value in-statement, so a webhook firing mid-run can't be
  // clobbered by a whole-map snapshot write.
  const newKeys: Record<string, string> = {};
  let proposed = 0;
  let alreadySeen = 0;

  for (const booking of bookings) {
    const uid = booking.uid?.trim();
    if (!uid) continue;
    const key = `${uid}:BOOKING_CREATED`;
    if (seen[key] || newKeys[key]) {
      alreadySeen += 1;
      continue;
    }
    try {
      // The list carries the booking's own `createdAt`; a booking without
      // one is timed now (the kind requires a timestamp).
      const { entities: graphEntities, relations } = await bookingGraphFor(
        booking,
        { userId: owner, workspaceId, receivedAt: new Date().toISOString() }
      );
      // The RAW door, parity with the webhook lane: the booking is staged as a
      // capture source (owned by the tool's human owner) BEFORE filing. A
      // booking whose raw could not be stored is NOT marked seen — the throw
      // lands in the catch below and the next tick retries it.
      const rawStaged = await stageCaptureSources({
        database: db,
        userId: owner,
        workspaceId,
        sessionId: null,
        door: "calcom.backfill",
        ...(uid ? { externalRef: uid } : {}),
        source: { text: JSON.stringify(booking) },
      });
      if (rawStaged.sourceDocumentIds.length === 0) {
        throw new Error(
          `raw booking NOT stored (${rawStaged.errors.join("; ")})`
        );
      }
      await submitCaptureGraph({
        sourceDocumentIds: rawStaged.sourceDocumentIds,
        userId: owner,
        ...(captureAgentId ? { agentUserId: captureAgentId } : {}),
        workspaceId,
        entities: graphEntities,
        relations,
        summary: `Cal.com booking (backfill) — ${booking.title ?? uid}`,
        // Parity with the WEBHOOK lane (webhooks-inbound.ts), which retains the
        // original body for exactly this reason: `mapBookingToGraph` is lossy,
        // `seen` is marked once the proposal is filed, and rejected proposals
        // are never deleted — so without this the booking that produced a
        // rejected proposal has no surviving record. Backfill is the same
        // booking arriving by a different transport; it was the only one of the
        // two that dropped it.
        rawSource: {
          rawText: JSON.stringify(booking),
          mimeType: "application/json",
          label: `Cal.com booking (backfill) — ${booking.title ?? uid}`,
          // The webhook's key: a booking it already filed returns that
          // proposal here instead of a second booking + attribution-event.
          idempotencyKey: calBookingIdempotencyKey(calTool.id, uid),
        },
      });
      newKeys[key] = new Date().toISOString();
      proposed += 1;
    } catch (err) {
      logger.warn({ err, uid }, "cal backfill: booking → graph failed");
    }
  }

  // Persist ONLY this run's new keys, merged into the live seen-map
  // IN-STATEMENT (row lock + re-evaluation makes the read-modify-write
  // race-safe vs concurrent webhook writes; a snapshot-based whole-map write
  // would clobber keys written mid-run). Nested jsonb_set chain creates any
  // missing parents; values are bound parameters, never interpolated.
  if (Object.keys(newKeys).length > 0) {
    await db
      .update(tools)
      .set({
        metadata: drizzleSql`jsonb_set(
          jsonb_set(
            jsonb_set(COALESCE(${tools.metadata}, '{}'::jsonb), '{calcom}', COALESCE(${tools.metadata}#>'{calcom}', '{}'::jsonb), true),
            '{calcom,webhook}', COALESCE(${tools.metadata}#>'{calcom,webhook}', '{}'::jsonb), true),
          '{calcom,webhook,seen}', COALESCE(${tools.metadata}#>'{calcom,webhook,seen}', '{}'::jsonb) || ${JSON.stringify(newKeys)}::jsonb, true)`,
        updatedAt: new Date(),
      })
      .where(eq(tools.id, calTool.id))
      .catch((err) =>
        logger.warn({ err }, "cal backfill: seen-map persist failed")
      );
  }

  logger.info(
    { processed: bookings.length, proposed, alreadySeen },
    "cal backfill run complete"
  );
  return { processed: bookings.length, proposed, alreadySeen };
}
