/**
 * THE ONE READ behind the checks before filing (plan b4e8769a §11.4, A4):
 * what a writer hands `fileAskList` as its `context`, read ONCE per write,
 * batched, before the writer's lock (lead, review of #1917). The step itself
 * never queries.
 *
 * Read only for the slots that could be questions (owned by the person, with
 * an ask), and only what their checks need:
 *   - the session's stored run params, when one is a param question (1b);
 *   - the `decisionStatus` of each entity a confirm's `ref` names (1c);
 *   - the properties of each entity a form's `ref` names (2).
 *
 * OWNER-FLOORED: only the owner's own entities are read (`entities.user_id`).
 * Anything else is simply absent, and a check with nothing to read files the
 * question as asked: a narrower read costs at most one extra question, never
 * a wrong answer.
 */

import { db, entities, focusSessions, and, eq, inArray } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import type { FileAskContext } from "./file-ask-list.js";

/** The session's stored run params (`metadata.params`). */
const RUN_PARAMS_KEY = "params";

const refIdOf = (slot: ExpectedOutput): string | null =>
  slot.ref && "id" in slot.ref && typeof slot.ref.id === "string"
    ? slot.ref.id
    : null;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readFileAskContext(input: {
  /** The session's owner: the floor of every read. */
  userId: string;
  /** The session the slots are filed on, when it exists already. */
  sessionId?: string | null;
  /** The slots the write may pose. */
  slots: readonly (ExpectedOutput | null | undefined)[];
  now?: Date;
}): Promise<FileAskContext> {
  const asks = input.slots.filter(
    (s): s is ExpectedOutput =>
      !!s && s.owner === "human" && (s.ask != null || "paramName" in s)
  );
  const context: FileAskContext = { now: input.now ?? new Date() };
  if (asks.length === 0) return context;

  const wantsParams = asks.some(
    (s) => typeof (s as { paramName?: unknown }).paramName === "string"
  );
  if (wantsParams && input.sessionId) {
    const [row] = await db
      .select({ metadata: focusSessions.metadata })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, input.userId)
        )
      )
      .limit(1);
    const params = (row?.metadata as Record<string, unknown> | null)?.[
      RUN_PARAMS_KEY
    ];
    if (params && typeof params === "object" && !Array.isArray(params)) {
      context.sessionParams = params as Record<string, unknown>;
    }
  }

  const ids = [
    ...new Set(
      asks
        .filter((s) => s.ask?.mode === "confirm" || s.ask?.mode === "form")
        .map(refIdOf)
        .filter((id): id is string => !!id && UUID_RE.test(id))
    ),
  ];
  if (ids.length > 0) {
    const rows = await db
      .select({ id: entities.id, properties: entities.properties })
      .from(entities)
      .where(and(inArray(entities.id, ids), eq(entities.userId, input.userId)));
    const statuses = new Map<string, string>();
    const props = new Map<string, Readonly<Record<string, unknown>>>();
    for (const row of rows) {
      const p = (row.properties ?? {}) as Record<string, unknown>;
      props.set(row.id, p);
      if (typeof p.decisionStatus === "string") {
        statuses.set(row.id, p.decisionStatus);
      }
    }
    context.decisionStatuses = statuses;
    context.entityProperties = props;
  }
  return context;
}

const logger = createLogger({ module: "file-ask-context" });

/**
 * The room line of each question NOT asked again (A4 check 1a, lead
 * decision 14 Dec): "Not asked again: … You answered this on <date>:
 * <answer>". Auditable by the person, who can answer anew. After the write;
 * a failed line is logged, never fails the write (the question is filed).
 */
export async function tellRoomNotAskedAgain(input: {
  session: { id: string; userId: string; channelId: string | null };
  notAsked: readonly NotAskedQuestion[];
  context: FileAskContext | undefined;
}): Promise<void> {
  const again = input.notAsked.filter((q) => q.from === "same_subject");
  if (again.length === 0 || !input.session.channelId) return;
  try {
    const { ownerWords } = await import("./close-ask.js");
    const words = await ownerWords(input.session.userId);
    const { roomLine } = await import("../playbooks/stage-child.js");
    for (const q of again) {
      const source = input.context?.subjectQuestions?.find(
        (s) => `answer:${s.sessionId}/${s.key}` === q.ref
      );
      const answer = source?.slot.answer;
      if (!answer?.text || !answer.answeredAt) continue;
      await roomLine(
        input.session,
        askNotAskedAgainRoomLine(q.label, answer.text, answer.answeredAt, {
          locale: words.locale,
          timeZone: words.timeZone,
        }),
        `ask-not-asked-again:${input.session.id}:${q.label}:${q.ref}`
      );
    }
  } catch (err) {
    logger.warn(
      { err, sessionId: input.session.id },
      "not-asked-again room line failed (the question was not asked)"
    );
  }
}
