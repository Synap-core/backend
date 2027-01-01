/**
 * THE RECORD A RUN IS NOT HANDED. A message starts the automations of who
 * reads its conversation (decision eff3f76e), whoever may read the record it is
 * filed on. When not everybody who reads the run may read that record, the
 * trigger matcher hands the run the message alone: what the conversation shows,
 * no record (`messageInputWithoutRecord`), and marks the input.
 *
 * On a marked input a step that names the record FAILS and says why
 * (`refuseWithheldRecord`): an empty id would be written, or read as a filter.
 * A condition or a guard still asks "is there a record?" and hears no, so a
 * flow can branch on it.
 *
 * WORK WHOSE WORDS A RUN IS NOT HANDED. A person's own automation starts on
 * their session or goal in a space too; when not everybody who reads the run
 * reads that work, its input holds only what `WORK_IDS` and `WORK_WORDS` name
 * (`workInputWithoutWords`). A new field stays out until it is named there.
 *
 * Leaf: template resolution imports it.
 */
import {
  ExternalMessageReceivedPayload,
  ExternalMessageSentPayload,
} from "@synap-core/types/fact-catalog";
import { isUuid } from "@synap-core/types/property-render";

/** The mark on `trigger.payload` of a run that is not handed the record. */
export const RECORD_WITHHELD_KEY = "recordWithheld";

/** The message's own fields: what its facts declare, minus the record's id. */
const MESSAGE_FIELDS: ReadonlySet<string> = new Set(
  [
    ...Object.keys(ExternalMessageReceivedPayload.shape),
    ...Object.keys(ExternalMessageSentPayload.shape),
  ].filter((key) => key !== "entityId")
);

/** Every spelling under which a trigger input names the record. */
const RECORD_PATHS: ReadonlySet<string> = new Set([
  "trigger.subject",
  "trigger.payload.subjectId",
  "trigger.payload.data.entityId",
  "trigger.payload.message.entityId",
]);

/**
 * A message event's trigger input without the record it is filed on: the
 * declared message fields only, and the conversation as its subject.
 */
export function messageInputWithoutRecord(
  input: Record<string, unknown>
): Record<string, unknown> {
  const data = (input.data ?? {}) as Record<string, unknown>;
  const { entityId: _record, ...message } = (input.message ?? {}) as Record<
    string,
    unknown
  >;
  return {
    ...input,
    subjectId: data.channelId,
    data: Object.fromEntries(
      Object.entries(data).filter(([key]) => MESSAGE_FIELDS.has(key))
    ),
    ...(input.message ? { message } : {}),
    [RECORD_WITHHELD_KEY]: true,
  };
}

/** The mark on `trigger.payload` of a run that is not handed the work's words. */
export const WORDS_WITHHELD_KEY = "wordsWithheld";

/** What of a session's or goal's event may travel: who and what, by id... */
const WORK_IDS: ReadonlySet<string> = new Set([
  "sessionId",
  "trackId",
  "projectId",
  "workspaceId",
  "playbookId",
  "subjectId",
  "userId",
  "ownerId",
  "agentUserId",
  "recipientUserId",
  "answeredBy",
  "attestedBy",
  "approvedBy",
  "withdrawnBy",
  "handedBackBy",
  "transitionId",
  "proposalId",
  "messageId",
  "questionId",
  "decisionId",
  "blockId",
]);

/** ...where it stands, how it was judged, and when. */
const WORK_WORDS: ReadonlySet<string> = new Set([
  "status",
  "fromStatus",
  "toStatus",
  "from",
  "to",
  "fromCategory",
  "category",
  "subjectType",
  "property",
  "actorKind",
  "actorClass",
  "origin",
  "closedAs",
  "attached",
  "signal",
  "verdict",
  "handedBack",
  "personAskOpen",
  "backdated",
  "occurredAt",
  "recordedAt",
  "answeredAt",
  "attestedAt",
  "withdrawnAt",
  "handedBackAt",
  "handedAt",
  "endedAt",
  "openedAt",
  "liftedAt",
  "beganAt",
]);

/** The steps it moved between: only ones its playbook declares may travel. */
const WORK_STEPS: ReadonlySet<string> = new Set(["fromStage", "toStage"]);

/** A code, a number, a flag or a date, or an object of them: never a sentence. */
function isPlainWord(value: unknown, deep = true): boolean {
  if (typeof value === "string") return /^\S{1,64}$/.test(value);
  if (value === null || typeof value !== "object") return value !== undefined;
  return (
    deep &&
    !Array.isArray(value) &&
    Object.values(value).every((v) => isPlainWord(v, false))
  );
}

/**
 * A session's or goal's trigger input without its words. `workId` is its
 * subject: a slot's own id spells the slot's name. `playbookSteps` are the
 * steps its playbook declares; a step named for this one session is not there.
 */
export function workInputWithoutWords(
  input: Record<string, unknown>,
  workId: string,
  playbookSteps: readonly string[]
): Record<string, unknown> {
  return {
    eventType: input.eventType,
    subjectId: workId,
    userId: input.userId,
    timestamp: input.timestamp,
    data: Object.fromEntries(
      Object.entries((input.data ?? {}) as Record<string, unknown>).filter(
        ([key, value]) =>
          (WORK_IDS.has(key) && (value === null || isUuid(value))) ||
          (WORK_WORDS.has(key) && isPlainWord(value)) ||
          (WORK_STEPS.has(key) &&
            (value === null || playbookSteps.includes(value as string)))
      )
    ),
    [WORDS_WITHHELD_KEY]: true,
  };
}

type TriggerContext = { trigger: { payload: Record<string, unknown> } };

/** A step names what a marked input does not hold: stop it, and say so. */
export function refuseWithheldRecord(
  segments: readonly string[] | null,
  context: TriggerContext
): void {
  const input = context.trigger?.payload;
  const path = segments?.join(".");
  if (!path || !segments) return;
  if (
    input?.[WORDS_WITHHELD_KEY] === true &&
    path.startsWith("trigger.payload.data.") &&
    !((segments[3] ?? "") in ((input.data ?? {}) as object))
  ) {
    throw new Error(
      `This step uses {{${path}}}, which was left out: the work this event is about is not shared with this space. Share it with everybody there, or check that it is there before this step.`
    );
  }
  if (input?.[RECORD_WITHHELD_KEY] !== true || !RECORD_PATHS.has(path)) return;
  throw new Error(
    `This step uses {{${path}}}, the record this message is filed on, and not everybody who reads this run can read that record. Share the record with everybody there, or check that it is there before this step.`
  );
}

/** The same context for a condition, which may ask whether the record is there. */
export function askingWhetherThereIsARecord<C extends TriggerContext>(
  context: C
): C {
  const input = context.trigger?.payload;
  if (!input?.[RECORD_WITHHELD_KEY] && !input?.[WORDS_WITHHELD_KEY]) {
    return context;
  }
  const {
    [RECORD_WITHHELD_KEY]: _record,
    [WORDS_WITHHELD_KEY]: _words,
    ...payload
  } = input;
  return { ...context, trigger: { ...context.trigger, payload } };
}
