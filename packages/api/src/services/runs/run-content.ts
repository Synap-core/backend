/**
 * RUN CONTENT FOLLOWS THE READER'S RIGHTS: the ONE place that decides what of
 * an automation run a reader is given.
 *
 * A run is its space's: every member sees that it happened, when, of which
 * automation, its status and a stable reason. Its CONTENT is what started it,
 * what each step received and produced, its outcome and its error texts. That
 * repeats what the run read, so it is shown only when all of it is PROVEN
 * readable for this reader. Decided on reading, so it holds for runs stored
 * before this rule.
 *
 *   - Every kind of start and step declares what it can touch
 *     (`run-content-touches.ts`), and names the records its content is made
 *     of. Each must exist and be readable by the person AND the key.
 *   - Beside that, no id written anywhere in it may be a row they cannot read.
 *   - A step also needs what started the run and each step up to it, because
 *     its text can come from them. The outcome and the run's error need all.
 *   - What cannot be proven (an AI's words, an outside answer, a kind nobody
 *     declared, a record that is gone, a failed lookup, a run too large to
 *     look through) is replaced by {@link CONTENT_NOT_SHOWN}, never an error.
 *   - One exception: the person whose rights the run used sees what is
 *     undeclared too, and the start only when it was theirs. The records it
 *     names still count for them.
 *
 * ONE run is read at a time (`readRunContent`). A LIST gives no content at all
 * (`withoutContent`). Every door uses one of the two
 * (`__tripwires__/run-content-one-door.test.ts` finds the doors itself).
 */
import {
  and,
  automationRuns,
  automations,
  automationStepRuns,
  db,
  drizzleSql,
  entities,
  eq,
  getRequestGrant,
  getTableColumns,
  inArray,
  isNull,
  personOfOwner,
} from "@synap/database";
import { OperationalEventTypes } from "@synap/events";
import { createLogger } from "@synap-core/core";
import {
  CONTENT_NOT_SHOWN,
  RUN_REASON_CODES,
  runErrorShown,
} from "@synap/jobs/utils/run-error-shown.js";
import {
  NOT_LISTED_KEY,
  NOT_SHARED_KEY,
} from "@synap/jobs/utils/not-listed.js";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import { scopedDb, type AccessContext } from "../../access/index.js";
import {
  isNothing,
  RECORD_TABLES,
  recordsOfStart,
  recordsOfStep,
  START_TOUCHES,
  type Needed,
  type RecordTable,
  type Records,
  sentFromOutside,
} from "./run-content-touches.js";

const logger = createLogger({ module: "run-content" });

export { CONTENT_NOT_SHOWN };

/** What a list says of a run that stopped, to everybody: its text is content. */
export const OPEN_THE_RUN = "Open the run to read why it stopped.";

/** To somebody who is not the rule's owner, beside {@link CONTENT_NOT_SHOWN}. */
export const ASK_THE_OWNER = `${CONTENT_NOT_SHOWN} Ask the rule's owner why it stopped.`;
/** To the owner, when the error may quote what they cannot read. */
export const MAY_QUOTE = `${CONTENT_NOT_SHOWN} It may name something you cannot open.`;
/** An error text the owner reads: what came from outside may be quoted in it. */
const OWNER_ERROR_MAX = 300;

/** Short, on one line, and no address a page could turn into a link. */
function ownerError(text: string): string {
  const line = text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\//gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > OWNER_ERROR_MAX
    ? `${line.slice(0, OWNER_ERROR_MAX - 1)}…`
    : line;
}

/** To the owner of the rule: what one of its lists did not look at. */
export const notListedWords = (n: number | null): string =>
  n === null
    ? "More of these may be kept in spaces this step does not look in: they could not be counted."
    : `${n} more of these, which you can open, ${n === 1 ? "is" : "are"} kept in spaces this step does not look in.`;

/** To the owner of the rule: what one of its reads left out for its readers. */
export const notSharedWords = (n: number | null): string =>
  n === null
    ? "Records may have been left out because not everybody in this space can read them: they could not be counted."
    : `${n} ${n === 1 ? "record" : "records"} left out: not everybody in this space can read ${n === 1 ? "it" : "them"}.`;

/**
 * A step's inputs without the reserved keys, and what they say, for the rule's
 * owner alone: the numbers tell of records others may not see.
 */
function notListedOf(
  inputs: Step["resolvedInputs"],
  toOwner: boolean
): {
  inputs: Step["resolvedInputs"];
  said: { notListed?: string; notShared?: string };
} {
  const bag = inputs ? object(inputs) : null;
  if (
    !bag ||
    (!Object.hasOwn(bag, NOT_LISTED_KEY) && !Object.hasOwn(bag, NOT_SHARED_KEY))
  )
    return { inputs, said: {} };
  const { [NOT_LISTED_KEY]: listed, [NOT_SHARED_KEY]: shared, ...rest } = bag;
  const count = (n: unknown) => (typeof n === "number" ? n : null);
  return {
    inputs: rest,
    said: toOwner
      ? {
          ...(Object.hasOwn(bag, NOT_LISTED_KEY)
            ? { notListed: notListedWords(count(listed)) }
            : {}),
          ...(Object.hasOwn(bag, NOT_SHARED_KEY)
            ? { notShared: notSharedWords(count(shared)) }
            : {}),
        }
      : {},
  };
}

/** Content longer than this, in all, is not looked through: it is not shown. */
export const RUN_CONTENT_MAX = 5_000_000;
/** Ids per lookup: a statement takes 65 535 parameters at most. */
const LOOKUP_MAX = 10_000;

type Run = typeof automationRuns.$inferSelect;
type Step = typeof automationStepRuns.$inferSelect;

const UUID = "([0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})";
const IS_UUID = new RegExp(`^${UUID}$`);
/**
 * Every id, and whether its key says it is a thing (`entityId`,
 * `sourceEntityId`, …), in JSON or in JSON kept as text.
 */
const REF = new RegExp(
  `(?:([eE]ntity_?[iI]d)\\\\*"\\s*:\\s*\\\\*")?${UUID}`,
  "g"
);

/** One part of a run: the records it is made of, and every id written in it. */
interface Part {
  records: Records;
  /** The things it names as such, also when nothing else of it can be told. */
  things: Needed[];
  ids: Set<string>;
}
function partOf(records: Records, ...content: unknown[]): Part {
  const ids = new Set<string>();
  const things: Needed[] = [];
  for (const [, key, id] of JSON.stringify(content).matchAll(REF)) {
    ids.add(id!.toLowerCase());
    if (key) things.push({ table: entities, id: id! });
  }
  // A thing named as such must be there: one that is gone is not readable.
  return {
    records: records && [...records, ...things],
    things,
    ids: withAll(ids, things),
  };
}
const isEmpty = (s: Step) =>
  isNothing(s.errorMessage) &&
  isNothing(s.output) &&
  isNothing(s.resolvedInputs);
const withAll = (ids: Set<string>, needed: readonly Needed[]) => {
  for (const n of needed) ids.add(n.id.toLowerCase());
  return ids;
};

/** Of `ids`, the rows of `table` that exist, and whether the reader reads each. */
async function rowsOf(
  access: AccessContext,
  table: RecordTable,
  ids: readonly string[]
): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>();
  const { id, deletedAt } = table as {
    id: AnyPgColumn;
    deletedAt?: AnyPgColumn;
  };
  // The person's floor and the key's grant; a deleted row is not readable.
  const reads = and(
    scopedDb(access).predicate(table),
    deletedAt ? isNull(deletedAt) : undefined
  );
  for (let i = 0; i < ids.length; i += LOOKUP_MAX) {
    const rows = await db
      .select({
        id: drizzleSql<string>`${id}`,
        reads: reads
          ? drizzleSql<boolean>`coalesce((${reads}), false)`
          : drizzleSql<boolean>`true`,
      })
      .from(table as PgTable)
      .where(inArray(id, ids.slice(i, i + LOOKUP_MAX)));
    for (const r of rows) found.set(r.id, r.reads === true);
  }
  return found;
}

interface Verdict {
  start: boolean;
  steps: Map<string, boolean>;
  /** The reader's part in the rule: its owner reads why it stopped. */
  owner:
    | "reads why"
    | "may quote what they cannot read"
    | "not the owner"
    | "not judged";
}

/** Which parts of the run are proven readable: its start, and each step. */
async function judge(
  viewer: AccessContext,
  run: Run,
  steps: readonly Step[]
): Promise<Verdict> {
  // May they read it at all: never narrowed by the space they are looking at.
  const access = viewer.withLens(undefined);
  const flow = (
    run.definitionSnapshot as {
      flowDefinition?: { nodes?: unknown } | null;
    } | null
  )?.flowDefinition;
  const nodeById = new Map<string, unknown>(
    (Array.isArray(flow?.nodes) ? flow.nodes : []).map((n: unknown) => [
      String((n as { id?: unknown } | null)?.id),
      n,
    ])
  );

  const about: Needed[] = run.subjectEntityId
    ? [{ table: entities, id: run.subjectEntityId }]
    : [];
  const start = partOf(recordsOfStart(run.triggerPayload), run.triggerPayload);
  withAll(start.ids, about);
  const parts = new Map(
    steps.map((s) => [
      s.id,
      partOf(
        // One that never ran holds nothing, whatever its kind can touch.
        isEmpty(s)
          ? []
          : recordsOfStep(
              nodeById.get(s.nodeId),
              { output: s.output, error: s.errorMessage },
              nodeById
            ),
        s.resolvedInputs,
        s.output,
        s.errorMessage
      ),
    ])
  );

  const everyPart = [start, ...parts.values()];
  const ids = new Set(everyPart.flatMap((p) => [...p.ids]));
  for (const p of everyPart) if (p.records) withAll(ids, p.records);
  const list = [...ids].filter((id) => IS_UUID.test(id));
  const found = new Map<RecordTable, Map<string, boolean>>();
  await Promise.all(
    RECORD_TABLES.map(async (table) =>
      found.set(table, await rowsOf(access, table, list))
    )
  );
  const reads = (n: Needed) =>
    found.get(n.table)!.get(n.id.toLowerCase()) === true;
  const refused = (id: string) =>
    [...found.values()].some((rows) => rows.get(id) === false);

  // The person whose rights the run used. A limited key is not them: nothing
  // says what it holds, so nothing says the key may read it.
  const [owner] = await db
    .select({ createdBy: automations.createdBy })
    .from(automations)
    .where(eq(automations.id, run.automationId))
    .limit(1);
  const grant = getRequestGrant();
  const isOwner =
    !!owner &&
    !(grant && isFencedGrant(grant)) &&
    (owner.createdBy === access.userId ||
      (await personOfOwner(db, owner.createdBy)) === access.userId);
  // A start says who it came from only when it was them: another run, the
  // system or nobody named may carry another person's words.
  const startedIt = isOwner && run.triggeredBy === access.userId;

  const proven = (p: Part, undeclaredToo: boolean) =>
    (p.records ? p.records.every(reads) : undeclaredToo) &&
    ![...p.ids].some(refused);

  const startShown = about.every(reads) && proven(start, startedIt);
  const bad = steps.filter((s) => !proven(parts.get(s.id)!, isOwner));
  // Why their own rule stopped: the error text only. It may quote anything the
  // run held, so not when a record it names is one they may not read (or is
  // gone, which nobody can look up), and not when it started from words of
  // somebody else on this pod, which can name a record without its id.
  const mayQuote =
    [...ids].some(refused) ||
    ![
      ...about,
      ...everyPart.flatMap((p) => [...(p.records ?? []), ...p.things]),
    ].every(reads) ||
    !(start.records || startedIt || sentFromOutside(run));
  return {
    owner: !isOwner
      ? "not the owner"
      : mayQuote
        ? "may quote what they cannot read"
        : "reads why",
    start: startShown,
    steps: new Map(
      steps.map((s) => [
        s.id,
        startShown &&
          !bad.some(
            (b) =>
              b.id === s.id ||
              !b.startedAt ||
              !s.startedAt ||
              b.startedAt <= s.startedAt
          ),
      ])
    ),
  };
}

const object = (v: unknown) =>
  (v && typeof v === "object" ? v : {}) as Record<string, unknown>;

/** A step answers this reason with a sentence of its own that names no record. */
const SAID_WITHOUT_A_NAME = "subject_not_usable";

/** What stays of a step's answer: a stable reason code, and that it skipped. */
function hiddenAnswer(value: unknown): Record<string, unknown> {
  const v = object(value);
  const reason =
    typeof v.reason === "string" &&
    (RUN_REASON_CODES.has(v.reason) || v.reason === SAID_WITHOUT_A_NAME)
      ? v.reason
      : null;
  return {
    ...(reason && v.status === "skipped" ? { status: v.status } : {}),
    ...(reason ? { reason } : {}),
    ...(reason === SAID_WITHOUT_A_NAME && typeof v.message === "string"
      ? { message: v.message }
      : {}),
    // Whether that record was the run's own: yes or no, never which.
    ...(reason === SAID_WITHOUT_A_NAME && typeof v.ownSubject === "boolean"
      ? { ownSubject: v.ownSubject }
      : {}),
    note: CONTENT_NOT_SHOWN,
  };
}

/** What stays of a start: which kind it was, when that is the pod's own word. */
function hiddenStart(value: unknown): Record<string, unknown> {
  const { type, eventType } = object(value);
  return {
    ...(typeof type === "string" && Object.hasOwn(START_TOUCHES, type)
      ? { type }
      : {}),
    ...(Object.values(OperationalEventTypes).some((e) => e.type === eventType)
      ? { eventType }
      : {}),
    note: CONTENT_NOT_SHOWN,
  };
}

function hiddenOutcome(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  const v = object(value);
  return {
    ...(typeof v.stepsCompleted === "number"
      ? { stepsCompleted: v.stepsCompleted }
      : {}),
    lastStepOutput: hiddenAnswer(v.lastStepOutput),
    note: CONTENT_NOT_SHOWN,
  };
}

/**
 * One run and its steps, with the content `viewer` may read. The caller has
 * already decided that they see the RUN. Null: there is no such run.
 */
export async function readRunContent(
  viewer: AccessContext,
  runId: string
): Promise<{ run: Run; steps: Step[] } | null> {
  const size = (...columns: AnyPgColumn[]) =>
    drizzleSql.join(
      columns.map((c) => drizzleSql`coalesce(length(${c}::text), 0)`),
      drizzleSql` + `
    );
  const [runSize] = await db
    .select({
      size: drizzleSql<number>`(${size(automationRuns.triggerPayload, automationRuns.outputSummary, automationRuns.errorMessage)})::float8`,
    })
    .from(automationRuns)
    .where(eq(automationRuns.id, runId));
  if (!runSize) return null;
  const [stepsSize] = await db
    .select({
      size: drizzleSql<number>`coalesce(sum(${size(automationStepRuns.resolvedInputs, automationStepRuns.output, automationStepRuns.errorMessage)}), 0)::float8`,
    })
    .from(automationStepRuns)
    .where(eq(automationStepRuns.runId, runId));
  const tooLarge =
    Number(runSize.size) + Number(stepsSize?.size ?? 0) > RUN_CONTENT_MAX;

  // Too large to look through: its content is not even loaded.
  const nothing = drizzleSql`'{}'::jsonb`;
  const [run] = await db
    .select({
      ...getTableColumns(automationRuns),
      ...(tooLarge ? { triggerPayload: nothing, outputSummary: nothing } : {}),
    })
    .from(automationRuns)
    .where(eq(automationRuns.id, runId));
  const steps = await db
    .select({
      ...getTableColumns(automationStepRuns),
      ...(tooLarge ? { resolvedInputs: nothing, output: nothing } : {}),
    })
    .from(automationStepRuns)
    .where(eq(automationStepRuns.runId, runId));
  if (!run) return null;
  return shown(viewer, run as Run, steps as Step[], tooLarge);
}

async function shown(
  viewer: AccessContext,
  run: Run,
  steps: Step[],
  tooLarge: boolean
): Promise<{ run: Run; steps: Step[] }> {
  let verdict: Verdict = {
    start: false,
    steps: new Map(),
    owner: "not judged",
  };
  if (!tooLarge)
    try {
      verdict = await judge(viewer, run, steps);
    } catch (err) {
      // Not looked up is not "readable": all of it is hidden.
      logger.error({ err, runId: run.id }, "run content not judged: not shown");
    }
  const why = <T extends string | null | undefined>(error: T): T | string => {
    const told = runErrorShown(error);
    if (told === error || !error) return error;
    switch (verdict.owner) {
      case "reads why":
        return ownerError(error);
      case "may quote what they cannot read":
        return MAY_QUOTE;
      case "not the owner":
        return ASK_THE_OWNER;
      case "not judged":
        return CONTENT_NOT_SHOWN;
    }
  };
  const toOwner =
    verdict.owner === "reads why" ||
    verdict.owner === "may quote what they cannot read";
  const outcome =
    verdict.start && steps.every((s) => verdict.steps.get(s.id) === true);
  return {
    run: {
      ...run,
      ...(verdict.start
        ? {}
        : { triggerPayload: hiddenStart(run.triggerPayload) }),
      ...(outcome
        ? {}
        : {
            outputSummary: hiddenOutcome(run.outputSummary),
            errorMessage: why(run.errorMessage),
          }),
    },
    steps: steps.map((s) => {
      const { inputs, said } = notListedOf(s.resolvedInputs, toOwner);
      return verdict.steps.get(s.id)
        ? {
            ...s,
            resolvedInputs:
              said.notListed || said.notShared
                ? { ...inputs, ...said }
                : inputs,
          }
        : {
            ...s,
            resolvedInputs: { note: CONTENT_NOT_SHOWN, ...said },
            output: hiddenAnswer(s.output),
            errorMessage: why(s.errorMessage),
          };
    }),
  };
}

/** What a list says of a run's error: a stable reason code, or where to read it. */
export const listedError = <T extends string | null | undefined>(
  error: T
): T | string => (!error || RUN_REASON_CODES.has(error) ? error : OPEN_THE_RUN);

/**
 * The columns of `automation_runs` a LIST reads: no content is loaded, for
 * anybody.
 */
export const listedRunColumns = () => ({
  ...getTableColumns(automationRuns),
  triggerPayload: drizzleSql<Record<string, unknown>>`'{}'::jsonb`,
  outputSummary: drizzleSql<null>`null`,
});
