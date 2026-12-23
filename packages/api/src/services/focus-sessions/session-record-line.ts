/**
 * What a session creates, said in its room: one quiet system line per object
 * ("Created task Ship it") and per pull request ("Opened PR acme/app#12"),
 * through `roomLine`, stamped `metadata.roomPost.record`. Keyed by session and
 * object, so it is written once; a session with no room writes nothing.
 *
 * Creates only: an object older than its session (attached, or its content
 * updated, here) was not made by it. Best-effort: never fails the write.
 */

import {
  and,
  db,
  documents,
  entities,
  eq,
  focusSessions,
  views,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  pullRequestUrl,
  samePullRequest,
  type PullRequestRef,
} from "@synap-core/types";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { roomLine } from "../playbooks/stage-child.js";

const logger = createLogger({ module: "session-record-line" });

async function roomOfSession(sessionId: string, userId?: string) {
  const [row] = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      channelId: focusSessions.channelId,
      createdAt: focusSessions.createdAt,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        ...(userId ? [eq(focusSessions.userId, userId)] : [])
      )
    )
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
    const title = object.title || input.title || "Untitled";
    const noun = resolveObjectNoun(object.noun).toLowerCase();
    await roomLine(
      session,
      `Created ${noun} ${title}`,
      `room-record:${sessionId}:${refId}`,
      { action: "created", object: { kind, id: refId, title } }
    );
  } catch (err) {
    logger.warn({ err, sessionId, kind, refId }, "record line failed");
  }
}

/**
 * A line per PR in `after` that `before` did not hold. Owner-floored on
 * `userId` when the session id came from outside (a dev-loop fact).
 */
export async function recordPullRequestLines(input: {
  sessionId: string;
  userId?: string;
  after: readonly PullRequestRef[];
  before?: readonly PullRequestRef[];
}): Promise<void> {
  const added = input.after.filter(
    (pr) => !input.before?.some((b) => samePullRequest(b, pr))
  );
  if (added.length === 0) return;
  try {
    const session = await roomOfSession(input.sessionId, input.userId);
    if (!session) return;
    for (const pr of added) {
      const id = `${pr.repo}#${pr.number}`;
      await roomLine(
        session,
        `Opened PR ${id}`,
        `room-record:${input.sessionId}:pr:${id.toLowerCase()}`,
        {
          action: "created",
          object: {
            kind: "pull_request",
            id,
            title: id,
            url: pullRequestUrl(pr),
          },
        }
      );
    }
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId },
      "pull request record line failed"
    );
  }
}
