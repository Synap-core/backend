/**
 * Inbound attachment ingest runner (api-side).
 *
 * Fills the `INBOUND_ATTACHMENT_QUEUE` IoC slot (registered by apps/api at boot).
 * For an inbound message that carried attachments, the bytes are held OFF the
 * sensor path through the ONE door for outside media (`holdExternalMedia`:
 * guarded fetch, the per-person bytes ledger, the GOVERNED `file` create, and
 * the REFERENCED `channel_context_items` row bound to the channel AND the
 * source message). This runner only hands the door the message's attachments
 * and folds the door's per-item answer back into the message's
 * `metadata.attachments` cache, so the inbox can render the stored file, and
 * a failure is VISIBLE there (`heldFailure`, or `proposalId` for a file that
 * lands on approval) instead of a log line only.
 *
 * The message + its {type,url} metadata preview were already recorded
 * synchronously, so a total failure here loses no message.
 */

import { db, eq, drizzleSql, messages } from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { HeldMediaItem } from "@synap-core/types/capability-media";
import type { InboundAttachmentJobData } from "@synap/jobs/workers/inbound-attachment-worker.js";
import {
  CONNECTOR_ATTACHMENT_POLICY,
  holdExternalMedia,
  type HoldExternalMediaDeps,
} from "../media-copy/hold-external-media.js";

const logger = createLogger({ module: "ingest-inbound-attachments" });

interface AttachmentIngestResult {
  stored: number;
  skipped: number;
}

/** What the door said about one attachment, as the message cache keeps it. */
export function cachedFate(item: HeldMediaItem): Record<string, unknown> {
  if (item.status === "held" || item.status === "reused") {
    return { entityId: item.fileEntityId };
  }
  if (item.status === "proposed") {
    return item.proposalId ? { proposalId: item.proposalId } : {};
  }
  return { heldFailure: item.reason ?? "store_failed" };
}

export async function runInboundAttachmentIngest(
  input: InboundAttachmentJobData,
  deps: HoldExternalMediaDeps = {}
): Promise<AttachmentIngestResult> {
  const database = deps.database ?? db;
  const report = await holdExternalMedia(
    {
      sources: input.attachments.map((att) => ({
        url: att.url,
        // `type` is a mime from some providers and a category ("document")
        // from others: only a mime is a declared type; the served type and
        // the sniffed bytes decide the rest.
        ...(att.type?.includes("/") ? { mime: att.type } : {}),
        ...(att.name?.trim() ? { name: att.name.trim() } : {}),
      })),
      // The pod owner receives it: human provenance, no agent.
      actor: { userId: input.userId, workspaceId: input.workspaceId },
      origin: { kind: "connector", provider: input.provider },
      // Policy DATA of the one door, not a second path: any inert type, http
      // as before, no source URL kept; up to 25 MB for any file, as the old runner
      // allowed (CONNECTOR_ATTACHMENT_POLICY says why).
      policy: CONNECTOR_ATTACHMENT_POLICY,
      links: {
        channel: { channelId: input.channelId, messageId: input.messageId },
      },
    },
    deps
  );

  // Fold each attachment's fate back into the message's attachments cache,
  // matched by url. Read-modify-write: this job is the only writer of these
  // keys and runs once per message.
  const fateByUrl = new Map<string, Record<string, unknown>>();
  report.items.forEach((item) => {
    const url = input.attachments[item.index]?.url;
    if (url) fateByUrl.set(url, cachedFate(item));
  });
  try {
    const row = await database.query.messages.findFirst({
      where: eq(messages.id, input.messageId),
      columns: { metadata: true },
    });
    const meta = (row?.metadata ?? {}) as Record<string, unknown>;
    const existing = Array.isArray(meta.attachments)
      ? (meta.attachments as Array<Record<string, unknown>>)
      : [];
    const patched = existing.map((a) => {
      const fate = typeof a.url === "string" ? fateByUrl.get(a.url) : undefined;
      return fate ? { ...a, ...fate } : a;
    });
    await database
      .update(messages)
      .set({
        metadata: drizzleSql`COALESCE(${messages.metadata}, '{}'::jsonb) || ${JSON.stringify(
          { attachments: patched }
        )}::jsonb`,
      })
      .where(eq(messages.id, input.messageId));
  } catch (err) {
    logger.warn(
      { err, messageId: input.messageId },
      "inbound-attachment: message metadata patch failed (files still held)"
    );
  }

  return {
    stored: report.held + report.reused,
    skipped: report.proposed + report.failed,
  };
}
