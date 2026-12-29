/**
 * The create doors' ONE sibling gate (`services/document-siblings/`): a call
 * that would make a document which is a new VERSION of one the person has is
 * refused before anything is written. Asked by `synap_create_document`,
 * `synap_create_surface` (body document), `synap_create_entity` and
 * `synap_capture` (the bodies and plan documents they make).
 */
import { getConnectionSpaceId } from "@synap/database";
import { shouldMaterializeAsDocument } from "@synap-core/types/documents";
import type { SurfaceAnchor } from "@synap-core/types/surfaces";
import {
  findDocumentSiblings,
  siblingRefusal,
  type SiblingDocument,
} from "../../../services/document-siblings/find-siblings.js";
import { documentHomeFor } from "../../../services/document-home/document-home.js";
import { ok, type CallToolResult, type McpToolContext } from "./shared.js";

/** A document a call would make. */
export interface NewDocument {
  title: string;
  /** Made for one object: only a version mark in the title counts. */
  forAnObject: boolean;
  sessionId: string | null | undefined;
  space: Parameters<typeof findDocumentSiblings>[0]["space"];
}

type Caller = Pick<
  McpToolContext,
  | "userId"
  | "agentUserId"
  | "sessionId"
  | "keyType"
  | "keyWorkspaceId"
  | "requestedWorkspaceId"
  | "confinedWorkspaceId"
>;

/** `whyNew`, or null when it is absent or blank. */
export const readWhyNew = (whyNew: string | undefined): string | null =>
  whyNew?.trim() || null;

/** What the reviewer reads: the agent's reason, and why it is another document. */
export function reasonWithWhyNew(
  said: string | undefined,
  whyNew: string | null
): string | undefined {
  if (!whyNew) return said;
  return said
    ? `${said} (A new document: ${whyNew})`
    : `A new document: ${whyNew}`;
}

/**
 * The space the call NAMED. The connection's own space, filled in for a call
 * that named none, is a focus: the space of the work comes first
 * (`document-home.ts`).
 */
export function namedSpaceOf(ctx: Caller): string | undefined {
  const keyBound = ctx.keyType === "service" && !!ctx.keyWorkspaceId;
  const filledIn =
    !keyBound &&
    ctx.confinedWorkspaceId !== undefined &&
    ctx.confinedWorkspaceId === getConnectionSpaceId();
  return filledIn ? undefined : ctx.confinedWorkspaceId;
}

/** Refuse the call when one of `docs` is a version of an existing document. */
export async function siblingGate(
  ctx: Caller,
  docs: NewDocument[],
  whyNew: string | null,
  /** A call that sends several things is told which were refused. */
  opts: { nameTitles?: boolean } = {}
): Promise<{ refusal: CallToolResult | null; similar: SiblingDocument[] }> {
  const same = new Map<string, SiblingDocument>();
  const similar = new Map<string, SiblingDocument>();
  const titles: string[] = [];
  for (const doc of whyNew ? [] : docs) {
    const found = await findDocumentSiblings({
      userId: ctx.userId,
      agentUserId: ctx.agentUserId,
      ...doc,
    });
    if (found.same.length > 0) titles.push(doc.title);
    for (const d of found.same) same.set(d.id, d);
    for (const d of found.similar) similar.set(d.id, d);
  }
  return {
    // An error reply, so a caller's idempotency key is not spent on it.
    refusal:
      same.size > 0
        ? {
            ...ok(
              siblingRefusal(
                [...same.values()],
                opts.nameTitles ? titles : undefined
              )
            ),
            isError: true,
          }
        : null,
    similar: [...similar.values()],
  };
}

/** Where the hub document door stores what this call writes, by its own rule. */
const workSpace = async (
  ctx: Caller,
  /** A session the call names itself for this document. */
  namedSession?: string
): Promise<string | null> =>
  (
    await documentHomeFor({
      userId: ctx.userId,
      agentUserId: ctx.agentUserId,
      named: namedSpaceOf(ctx),
      sessionId: namedSession ?? ctx.sessionId,
      ...(namedSession ? { sessionNamed: true } : {}),
      focus: ctx.requestedWorkspaceId,
    })
  ).workspaceId;

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * The documents new records' bodies become. A short body is stored inline, and
 * a link to an existing record makes nothing. A pod-wide kind's body is in no
 * space, though it is filed for one: both places count.
 */
export function recordBodies(
  ctx: Caller,
  records: ReadonlyArray<Record<string, unknown>>
): NewDocument[] {
  return records
    .filter(
      (r) =>
        !r.existingEntityId &&
        text(r.title).trim() !== "" &&
        shouldMaterializeAsDocument(text(r.content))
    )
    .map((r) => ({
      title: text(r.title),
      forAnObject: true,
      sessionId: ctx.sessionId,
      space: async () => [await workSpace(ctx), null],
    }));
}

/** The documents a capture plan's `documents[]` steps make. */
export function plannedDocuments(
  ctx: Caller,
  steps: readonly unknown[]
): NewDocument[] {
  return (steps as ReadonlyArray<Record<string, unknown>>)
    .filter((s) => text(s.title).trim() !== "")
    .map((s) => {
      const session = text(s.sessionId) || undefined;
      const isBody = !!s.entityRef || !!s.entityId;
      return {
        title: text(s.title),
        forAnObject: isBody,
        sessionId: session ?? ctx.sessionId,
        space: async () => {
          const home = await workSpace(ctx, session);
          return isBody ? [home, null] : home;
        },
      };
    });
}

/** The document a surface FOR one object is made of. */
export function surfaceDocument(
  ctx: Caller,
  input: {
    anchor: { kind: string; id: string };
    title: string;
    workspaceId: string | null | undefined;
  }
): NewDocument {
  const { anchor } = input;
  return {
    title: input.title,
    forAnObject: true,
    sessionId: ctx.sessionId ?? (anchor.kind === "session" ? anchor.id : null),
    // Where the surface door stores the body.
    space: async () => {
      if (input.workspaceId) return input.workspaceId;
      const { anchorWorkspaceId } =
        await import("../../../services/surfaces/attach.js");
      return anchorWorkspaceId(anchor as SurfaceAnchor);
    },
  };
}
