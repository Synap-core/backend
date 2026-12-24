/**
 * A LINK-DOCUMENT Home: a space's or a project's Home that is a website or an
 * app (founder, 8-9 Dec 2026, lane H3 follow-up, design "Home: one door").
 *
 * A link document is the pod's existing reference document (the one
 * `synap_create_document {url}` makes): a `documents` row with `storage_url` =
 * the address, `storage_key` NULL and no bytes, plus metadata. It is attached
 * in the scope's `detail` slot through `replaceSlot`, so it IS the Home and
 * nothing else holds it (the `settings.layout.primarySurface` mirror is no
 * longer written).
 *
 * What the document's `metadata` keeps, and `surfaces.forObject` reads back
 * onto the `home` row (`body: "app"`, see `linkFieldsOfMetadata`):
 *   - `homeLink: true`       marks the document as a Home link;
 *   - `external: true`       the reference-document marker (no bytes);
 *   - `homeAnchor`           `{kind, id}` of the scope it is the Home of, so
 *                            setting the same link again reuses the row;
 *   - `podAppClientId?`      the pod app a website is (a launch hint only);
 *   - `appId?`               the desktop app's id (an app Home);
 *   - `rendererType?`        `external` or `native` (an app Home).
 *
 * A NATIVE desktop app has no address: its `storage_url` is the deep link
 * `synap://app/<appId>`, so the row always carries a url and `appId` stays
 * readable. A website is a row with `url` and no `appId`.
 */

import { randomUUID } from "node:crypto";
import { db, and, eq, isNull } from "@synap/database";
import { documents } from "@synap/database/schema";
import { sql as drizzleSql } from "drizzle-orm";
import type { SurfaceAnchor, SurfaceRow } from "@synap-core/types/surfaces";

/** What a link Home is made of (a start page that is a website or an app). */
export interface HomeLinkChoice {
  kind: "link";
  /** The address; empty for a native app (its deep link is used). */
  url: string;
  title?: string;
  podAppClientId?: string;
  appId?: string;
  rendererType?: "external" | "native";
}

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The deep link a native desktop app's Home is stored under. */
export const nativeAppUrl = (appId: string): string =>
  `synap://app/${encodeURIComponent(appId)}`;

/** The address stored for a link Home; throws when there is none to store. */
export function homeLinkUrl(choice: HomeLinkChoice): string {
  const url = choice.url?.trim();
  if (url) return url;
  const appId = choice.appId?.trim();
  if (appId) return nativeAppUrl(appId);
  throw new Error("A link Home needs a url, or the id of the app it opens.");
}

export function homeLinkTitle(choice: HomeLinkChoice): string {
  return choice.title?.trim() || choice.appId?.trim() || homeLinkUrl(choice);
}

function metadataOf(
  anchor: SurfaceAnchor,
  choice: HomeLinkChoice
): Record<string, unknown> {
  return {
    external: true,
    homeLink: true,
    homeAnchor: { kind: anchor.kind, id: anchor.id },
    ...(choice.podAppClientId ? { podAppClientId: choice.podAppClientId } : {}),
    ...(choice.appId ? { appId: choice.appId } : {}),
    ...(choice.rendererType ? { rendererType: choice.rendererType } : {}),
  };
}

/**
 * The link document already serving as this scope's Home link for this
 * address (idempotent by anchor + url, in the space it lives in: a project
 * with no space reuses only a document with none), or null. Not the Home itself: whether
 * it is attached is `replaceSlot`'s business.
 */
export async function findHomeLinkDocument(
  anchor: SurfaceAnchor,
  url: string,
  workspaceId: string | null
): Promise<string | null> {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        workspaceId
          ? eq(documents.workspaceId, workspaceId)
          : isNull(documents.workspaceId),
        eq(documents.storageUrl, url),
        isNull(documents.deletedAt),
        drizzleSql`${documents.metadata}->>'homeLink' = 'true'`,
        drizzleSql`${documents.metadata}->'homeAnchor'->>'kind' = ${anchor.kind}`,
        drizzleSql`${documents.metadata}->'homeAnchor'->>'id' = ${anchor.id}`
      )
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * Make (or refresh) the link document on `tx`: a new row, or the one found by
 * anchor + url with its title and metadata brought up to date.
 */
export async function writeHomeLinkDocument(
  tx: DbOrTx,
  input: {
    id: string;
    reuse: boolean;
    anchor: SurfaceAnchor;
    choice: HomeLinkChoice;
    userId: string;
    workspaceId: string | null;
    agentUserId?: string | null;
  }
): Promise<void> {
  const url = homeLinkUrl(input.choice);
  const title = homeLinkTitle(input.choice);
  const metadata = metadataOf(input.anchor, input.choice);
  if (input.reuse) {
    await tx
      .update(documents)
      .set({ title, metadata, updatedAt: new Date() })
      .where(eq(documents.id, input.id));
    return;
  }
  await tx.insert(documents).values({
    id: input.id,
    userId: input.userId,
    workspaceId: input.workspaceId,
    title,
    type: "markdown",
    storageUrl: url,
    storageKey: null,
    size: 0,
    mimeType: null,
    metadata,
    createdByKind: input.agentUserId ? "ai_agent" : "human",
    ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
  });
}

/** The id a new link document is written with. */
export const newHomeLinkDocumentId = (): string => randomUUID();

/**
 * The extra fields of a `SurfaceRow` for a link document, from its stored
 * address and metadata; null when the document is not a Home link (it is then
 * an ordinary document row).
 */
export function linkFieldsOfDocument(doc: {
  storageUrl: string | null;
  metadata: unknown;
}): Pick<
  SurfaceRow,
  "url" | "podAppClientId" | "appId" | "rendererType"
> | null {
  const m = (doc.metadata ?? {}) as Record<string, unknown>;
  if (m.homeLink !== true) return null;
  const str = (k: string) =>
    typeof m[k] === "string" && m[k] ? (m[k] as string) : undefined;
  const rendererType =
    m.rendererType === "external" || m.rendererType === "native"
      ? m.rendererType
      : undefined;
  return {
    ...(doc.storageUrl ? { url: doc.storageUrl } : {}),
    ...(str("podAppClientId") ? { podAppClientId: str("podAppClientId") } : {}),
    ...(str("appId") ? { appId: str("appId") } : {}),
    ...(rendererType ? { rendererType } : {}),
  };
}
