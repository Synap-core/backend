/**
 * `documents.get` → `canShare`: may the reader create a share of this
 * document? Derived from the share doors' OWN gates, never a second rule:
 *   - guests or a link: {@link mayShareRecord} (the record half of
 *     `planShare`: the document resolves to its owner, the reader may write
 *     it, the workspace policy lets a document go to guests or a link);
 *   - the public web: {@link planPublishOrRefused} (`planPublish` itself).
 * A viewer fails the write check of both, so a viewer reads `false`.
 *
 * NOTHING ABOUT A HIDDEN OWNER LEAKS. When the reader sees no owner
 * (`owner === null`: none, or one they may not read), only a page or a text
 * document published as ITSELF can answer `true` (the publish plan names the document,
 * which happens only when no live entity owns it). A `true` computed against
 * an owner the reader cannot see would tell them it exists.
 *
 * What is judged when sharing, not here: the anchor (`assertAnchorAdmin`, and
 * a pod-wide record's anchor policy), the caller's key attribution, and the
 * governance ladder (an agent's share is a proposal: `true` means it may file
 * one). A refusal is `false`; a failed read throws, never `false`.
 */

import { getDb } from "@synap/database";
import type { DocumentOwner } from "../document-owner/document-owner.js";
import { planPublishOrRefused } from "./publish-service.js";
import { mayShareRecord } from "./share-service.js";

export async function canShareDocument(
  userId: string,
  documentId: string,
  owner: DocumentOwner | null
): Promise<boolean> {
  const database = await getDb();
  const req = { resourceType: "document" as const, resourceId: documentId };
  if (!owner) {
    const plan = await planPublishOrRefused(database, userId, req);
    return plan?.resourceType === "document";
  }
  const [share, publish] = await Promise.all([
    mayShareRecord(database, userId, req),
    planPublishOrRefused(database, userId, req),
  ]);
  return share || publish !== null;
}
