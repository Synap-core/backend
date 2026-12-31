/**
 * An email's files, kept while its stored delivery is owed. Bytes do not go in
 * `inbound_deliveries` (jsonb, up to 40 MB an email): the row names a generated
 * storage key per file, and the act reads them back, so a try that ended before
 * the files were held is finished by the next one. They are discarded once the
 * act is over: the held copy is the pod's (`hold-mailgun-attachments.ts`).
 */
import { randomUUID } from "node:crypto";
import { storage } from "@synap/storage";
import { createLogger } from "@synap-core/core";
import { z } from "zod";
import type { MailgunFilePart } from "./collect-mailgun-attachments.js";

const logger = createLogger({ module: "stage-mailgun-attachments" });

export const stagedMailgunFile = z.object({
  key: z.string(),
  name: z.string(),
  type: z.string(),
});
export type StagedMailgunFile = z.infer<typeof stagedMailgunFile>;

/** Keep every file, or throw having kept none. */
export async function stageMailgunAttachments(
  files: readonly MailgunFilePart[]
): Promise<StagedMailgunFile[]> {
  const prefix = `inbound/mailgun/${randomUUID()}`;
  const staged: StagedMailgunFile[] = [];
  try {
    for (const [i, file] of files.entries()) {
      const key = `${prefix}/${i + 1}`;
      await storage.upload(key, Buffer.from(await file.arrayBuffer()), {
        contentType: file.type || "application/octet-stream",
      });
      staged.push({ key, name: file.name, type: file.type });
    }
  } catch (err) {
    await discardStagedMailgunAttachments(staged);
    throw err;
  }
  return staged;
}

/** Read the kept files back. Throws when one cannot be read (try again later). */
export async function readStagedMailgunAttachments(
  staged: readonly StagedMailgunFile[]
): Promise<MailgunFilePart[]> {
  const files: MailgunFilePart[] = [];
  for (const { key, name, type } of staged) {
    const bytes = await storage.downloadBuffer(key);
    files.push({
      name,
      type,
      arrayBuffer: async () => new Uint8Array(bytes).buffer,
    });
  }
  return files;
}

/** Best effort: a file left behind costs space, never the email. */
export async function discardStagedMailgunAttachments(
  staged: readonly StagedMailgunFile[]
): Promise<void> {
  for (const { key } of staged) {
    await storage
      .delete(key)
      .catch((err: unknown) =>
        logger.warn({ err, key }, "a staged email file was not discarded")
      );
  }
}
