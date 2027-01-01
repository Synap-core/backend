/**
 * What a session creates, said in its room: one quiet system line per object
 * ("Created task Ship it") and per web link recorded on an output ("Added
 * link example.com/a"), through `roomLine`, stamped `metadata.roomPost.record`. Keyed by session and
 * object, so it is written once; a session with no room writes nothing.
 *
 * Creates only: an object older than its session (attached, or its content
 * updated, here) was not made by it. Best-effort: never fails the write.
 *
 * ONE RECORD PER THING (founder, 28 Dec 2026): a decision an agent proposes
 * here is asked in this room as its own card (the decision-ask reactor, the
 * room projector), which says the whole decision; it gets no "Created
 * decision" line beside it. Nor does a decision filed FROM the person's answer
 * to an ask of this session (`file-answer-decision.ts`): the answered card
 * ("Decided: … → Yes") already says it (`decisionFiledFromAnswerIn`).
 */

import {
  db,
  documents,
  entities,
  eq,
  focusSessions,
  views,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { ExpectedOutput } from "@synap/playbooks";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { roomLine } from "../playbooks/stage-child.js";

const logger = createLogger({ module: "session-record-line" });

async function roomOfSession(sessionId: string) {
  const [row] = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      channelId: focusSessions.channelId,
      createdAt: focusSessions.createdAt,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return row?.channelId ? row : null;
}

async function readCreated(kind: "entity" | "document" | "view", id: string) {
  if (kind === "entity") {
    const [r] = await db
      .select({
        title: entities.title,
        noun: entities.type,
        createdAt: entities.createdAt,
        properties: entities.properties,
        createdByKind: entities.createdByKind,
        agentUserId: entities.agentUserId,
      })
      .from(entities)
      .where(eq(entities.id, id))
      .limit(1);
    return r;
  }
  if (kind === "document") {
    const [r] = await db
      .select({ title: documents.title, createdAt: documents.createdAt })
      .from(documents)
      .where(eq(documents.id, id))
      .limit(1);
    return r && { ...r, noun: kind };
  }
  const [r] = await db
    .select({ title: views.name, createdAt: views.createdAt })
    .from(views)
    .where(eq(views.id, id))
    .limit(1);
  return r && { ...r, noun: kind };
}

/** The line for one object the session created. Other kinds write nothing. */
export async function recordCreatedLine(input: {
  sessionId: string;
  kind: string;
  refId: string;
  title?: string;
}): Promise<void> {
  const { sessionId, kind, refId } = input;
  if (kind !== "entity" && kind !== "document" && kind !== "view") return;
  try {
    const session = await roomOfSession(sessionId);
    if (!session) return;
    const object = await readCreated(kind, refId);
    if (!object || object.createdAt < session.createdAt) return;
    // A decision (`DECISION_PROFILE_SLUG`) only. Lazy: the reactor reaches
    // the session doors.
    if ("properties" in object && object.noun === "decision") {
      const { decisionAskedInSession } =
        await import("../decisions/decision-ask-reactor.js");
      if (decisionAskedInSession(object, sessionId)) return;
      const { decisionFiledFromAnswerIn } =
        await import("../decisions/decision-from-answer.js");
      if (
        decisionFiledFromAnswerIn({
          decisionId: refId,
          properties: object.properties,
          sessionId,
          slots: session.expectedOutputs as ExpectedOutput[] | null,
        })
      ) {
        return;
      }
    }
    const title = object.title || input.title || "Untitled";
    const noun = resolveObjectNoun(object.noun).toLowerCase();
    await roomLine(
      session,
      `Created ${noun} ${title}`,
      `room-record:${sessionId}:${refId}`,
      {
        action: "created",
        object: { kind, id: refId, title },
        ...(kind === "entity" && object.noun
          ? { objectKind: object.noun }
          : {}),
      }
    );
  } catch (err) {
    logger.warn({ err, sessionId, kind, refId }, "record line failed");
  }
}

/** The web links a session's outputs point at (`ref.url`), each once. */
export function linksOfSlots(slots: readonly ExpectedOutput[]): string[] {
  const out = new Set<string>();
  for (const slot of slots) {
    const ref = slot?.ref;
    if (!ref || !("url" in ref) || typeof ref.url !== "string") continue;
    if (/^https?:\/\//i.test(ref.url))
      out.add(ref.url.replace(/(?<!\/)\/+$/, ""));
  }
  return [...out];
}

/** A line per link the outputs in `after` hold and those in `before` did not. */
export async function recordLinkLines(input: {
  sessionId: string;
  before: readonly ExpectedOutput[];
  after: readonly ExpectedOutput[];
}): Promise<void> {
  const known = new Set(linksOfSlots(input.before).map((u) => u.toLowerCase()));
  const added = linksOfSlots(input.after).filter(
    (u) => !known.has(u.toLowerCase())
  );
  if (added.length === 0) return;
  try {
    const session = await roomOfSession(input.sessionId);
    if (!session) return;
    for (const url of added) {
      const title = url.replace(/^https?:\/\//i, "");
      await roomLine(
        session,
        `Added link ${title}`,
        `room-record:${input.sessionId}:link:${title.toLowerCase()}`,
        { action: "created", object: { kind: "link", id: url, title, url } }
      );
    }
  } catch (err) {
    logger.warn({ err, sessionId: input.sessionId }, "link record line failed");
  }
}
