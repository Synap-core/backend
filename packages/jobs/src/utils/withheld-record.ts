/**
 * THE RECORD A RUN IS NOT HANDED. A message starts the automations of who
 * reads its conversation (decision eff3f76e), whoever may read the record it is
 * filed on. When the automation's person may not read that record, the trigger
 * matcher hands the run the message alone: what the conversation shows, no
 * record (`messageInputWithoutRecord`), and marks the input.
 *
 * On a marked input a step that names the record FAILS and says why
 * (`refuseWithheldRecord`): an empty id would be written, or read as a filter.
 * A condition or a guard still asks "is there a record?" and hears no, so a
 * flow can branch on it.
 *
 * Leaf: template resolution imports it.
 */
import {
  ExternalMessageReceivedPayload,
  ExternalMessageSentPayload,
} from "@synap-core/types/fact-catalog";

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

type TriggerContext = { trigger: { payload: Record<string, unknown> } };

/** A step names the record a marked input does not hold: stop it, and say so. */
export function refuseWithheldRecord(
  segments: readonly string[] | null,
  context: TriggerContext
): void {
  if (context.trigger?.payload?.[RECORD_WITHHELD_KEY] !== true) return;
  const path = segments?.join(".");
  if (!path || !RECORD_PATHS.has(path)) return;
  throw new Error(
    `This step uses {{${path}}}, the record this message is filed on, and the person this automation runs for cannot read that record. Share the record with them, or check that it is there before this step.`
  );
}

/** The same context for a condition, which may ask whether the record is there. */
export function askingWhetherThereIsARecord<C extends TriggerContext>(
  context: C
): C {
  if (context.trigger?.payload?.[RECORD_WITHHELD_KEY] !== true) return context;
  const { [RECORD_WITHHELD_KEY]: _mark, ...payload } = context.trigger.payload;
  return { ...context, trigger: { ...context.trigger, payload } };
}
