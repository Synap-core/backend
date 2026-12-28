/**
 * Mailgun inbound attachments: the email's OWN bytes, held through the ONE
 * door for outside media (`holdExternalMedia`), nothing fetched.
 *
 * Mailgun's parsed multipart POST carries each attached file as a file part
 * named `attachment-<n>` (n from 1) beside `attachment-count`
 * (https://documentation.mailgun.com/docs/mailgun/user-manual/receive-forward-store/receive-http).
 * The route reads them off the parsed form; this module hands them to the
 * door as `{bytes, mime, name}` sources under `CONNECTOR_ATTACHMENT_POLICY`
 * (the same rule as Telegram and Discord: any inert type, runnable types
 * refused, up to 25 MB, no source URL), bound to the channel AND the message,
 * then writes each attachment's fate on the message (`metadata.attachments`)
 * so a refusal is visible there, never silent.
 *
 * WHY INLINE and not on the INBOUND_ATTACHMENT_QUEUE: that queue carries
 * `{type,url}` and its runner FETCHES. Bytes cannot ride a pg-boss payload
 * (jsonb in the jobs table: up to 8 x 25 MB), and a second queue would be a
 * second path. The email's stored delivery holds them once its message is
 * recorded, inside a bounded deadline; until then the bytes wait in storage
 * (`stage-mailgun-attachments.ts`), so a retry still has them.
 */

import { db, eq, drizzleSql, messages } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  CONNECTOR_ATTACHMENT_POLICY,
  holdExternalMedia,
  type HoldExternalMediaDeps,
} from "../media-copy/hold-external-media.js";
import type { CollectedMailgunAttachments } from "./collect-mailgun-attachments.js";
import { cachedFate } from "../connectors/ingest-inbound-attachments.js";

const logger = createLogger({ module: "hold-mailgun-attachments" });

/** The whole hold's budget inside the webhook request (door `deadlineMs`). */
export const MAILGUN_ATTACHMENT_DEADLINE_MS = 25_000;

export interface HoldMailgunAttachmentsInput {
  channelId: string;
  /** The stored `messages` row id. */
  messageId: string;
  userId: string;
  workspaceId: string | null;
  collected: CollectedMailgunAttachments;
  /** Files whose bytes never reached storage: only their failure is left to say. */
  notKept?: ReadonlyArray<{ name: string; type: string }>;
}

/** Never throws: the message is already recorded; a failure here is logged and visible. */
export async function holdMailgunAttachments(
  input: HoldMailgunAttachmentsInput,
  deps: HoldExternalMediaDeps = {}
): Promise<{ held: number; failed: number }> {
  const database = deps.database ?? db;
  const { files, overCap } = input.collected;
  const notKept = input.notKept ?? [];
  const lost = (f: { name: string; type: string }, i: number) => ({
    type: f.type || "application/octet-stream",
    name: f.name?.trim() || `attachment-${i + 1}`,
    heldFailure: "store_failed",
  });
  const entries: Array<Record<string, unknown>> = [];
  let held = 0;
  let failed = 0;
  try {
    const sources = await Promise.all(
      files.map(async (f, i) => ({
        bytes: Buffer.from(await f.arrayBuffer()),
        mime: f.type || "application/octet-stream",
        name: f.name?.trim() || `attachment-${i + 1}`,
      }))
    );
    const report = await holdExternalMedia(
      {
        sources,
        actor: { userId: input.userId, workspaceId: input.workspaceId },
        origin: { kind: "connector", provider: "mailgun" },
        policy: CONNECTOR_ATTACHMENT_POLICY,
        links: {
          channel: { channelId: input.channelId, messageId: input.messageId },
        },
        deadlineMs: MAILGUN_ATTACHMENT_DEADLINE_MS,
      },
      deps
    );
    report.items.forEach((item) => {
      const src = sources[item.index]!;
      entries.push({ type: src.mime, name: src.name, ...cachedFate(item) });
    });
    held = report.held + report.reused;
    failed = report.proposed + report.failed;
  } catch (err) {
    logger.error(
      { err, messageId: input.messageId },
      "mailgun attachments: hold failed"
    );
    entries.push(...files.map(lost));
    failed = files.length;
  }
  entries.push(...notKept.map(lost));
  failed += notKept.length;
  for (let i = 0; i < overCap; i++) {
    entries.push({ type: "unknown", heldFailure: "too_many" });
  }
  failed += overCap;

  try {
    await database
      .update(messages)
      .set({
        metadata: drizzleSql`COALESCE(${messages.metadata}, '{}'::jsonb) || ${JSON.stringify(
          { attachments: entries }
        )}::jsonb`,
      })
      .where(eq(messages.id, input.messageId));
  } catch (err) {
    logger.warn(
      { err, messageId: input.messageId },
      "mailgun attachments: message metadata patch failed (files still held)"
    );
  }
  return { held, failed };
}
