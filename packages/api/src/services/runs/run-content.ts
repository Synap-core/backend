/**
 * RUN CONTENT FOLLOWS THE READER'S RIGHTS: the ONE place that decides what of
 * an automation run a reader is given.
 *
 * A run is its space's: every member sees that it happened, when, of which
 * automation, its status and why it stopped. Its CONTENT is what started it
 * (`trigger_payload`), what each step received and produced, its outcome and
 * its error texts. That content repeats records (a title, a changed value), so
 * it is given only to a reader who may read each record it names. Decided on
 * reading, so it holds for runs stored before this rule.
 *
 *   - what started the run: the record it is about, and every record it names;
 *   - a step: the same, and what started the run, and each step up to it (a
 *     step's text can come from an earlier one);
 *   - the outcome and the run's error: all of it.
 *
 * A record that is gone, or cannot be looked up, is not readable: the content
 * is replaced by {@link CONTENT_NOT_SHOWN}, never an error, never the content.
 * A stable reason code (`AUTOMATION_SKIP_REASONS`) names no record and stays.
 *
 * The reader is the person AND the key: every lookup goes through `scopedDb`,
 * which adds the request's key grant to the person's floor.
 *
 * Every door that returns a content column calls {@link runContentFor}
 * (`__tripwires__/run-content-one-door.test.ts` finds the doors itself).
 */
import {
  and,
  automationRuns,
  automationStepRuns,
  channels,
  db,
  documents,
  drizzleSql,
  entities,
  focusSessions,
  inArray,
  isNull,
  links,
  playbookRuns,
  projects,
  projectTracks,
  proposals,
  relations,
  views,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  CONTENT_NOT_SHOWN,
  RUN_REASON_CODES,
  runErrorShown,
} from "@synap/jobs/utils/run-error-shown.js";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { scopedDb, type AccessContext } from "../../access/index.js";

const logger = createLogger({ module: "run-content" });

export { CONTENT_NOT_SHOWN };

/**
 * The tables whose rows are content someone may not read. An id in a run's
 * content that is a row of one of them is a record it names: a conversation,
 * a request, a session and another run as much as a thing or a document.
 */
const RECORD_TABLES = [
  entities,
  documents,
  channels,
  proposals,
  focusSessions,
  playbookRuns,
  automationRuns,
  projects,
  projectTracks,
  views,
  relations,
  links,
] as const;
type RecordTable = (typeof RECORD_TABLES)[number];

/** What a run's event is about: the table, and where the payload names the row. */
type RecordOf = {
  table: RecordTable;
  at: "subjectId" | "entityId" | "channelId" | "sessionId";
};

/** Event family (`<family>.<action>…`) → the record a reader must read. */
export const RECORD_OF_FAMILY: Readonly<Record<string, RecordOf>> = {
  entity: { table: entities, at: "subjectId" },
  entity_facet: { table: entities, at: "entityId" },
  document: { table: documents, at: "subjectId" },
  relation: { table: relations, at: "subjectId" },
  link: { table: links, at: "subjectId" },
  view: { table: views, at: "subjectId" },
  project: { table: projects, at: "subjectId" },
  track: { table: projectTracks, at: "subjectId" },
  proposal: { table: proposals, at: "subjectId" },
  playbook_run: { table: playbookRuns, at: "subjectId" },
  focus_session: { table: focusSessions, at: "subjectId" },
  slot: { table: focusSessions, at: "sessionId" },
  channel_message: { table: channels, at: "channelId" },
  external_message: { table: channels, at: "channelId" },
  message: { table: channels, at: "channelId" },
};

/** Families about the space's own set-up: no record, and nobody's own words. */
export const FAMILIES_WITHOUT_RECORD: ReadonlySet<string> = new Set([
  "connection_sync",
  "connector_sync",
  "messaging_account",
  "role",
  "skill",
  "template",
  "tool",
  "workspace",
  "ci",
  "dev",
]);

/**
 * One person's own, or whatever somebody typed or sent from outside, with no
 * record to judge it by: shown to who started the run, as any family not listed.
 */
export const PERSONAL_FAMILIES: ReadonlySet<string> = new Set([
  "access_request",
  "apiKey",
  "capture",
  "command",
  "external_webhook",
  "feed",
  "hydration",
  "inbox_item",
  "notification",
  "proactive",
  "user",
]);

interface RunRow {
  id: string;
  triggerPayload?: unknown;
  outputSummary?: unknown;
  errorMessage?: string | null;
}
interface StepRow {
  id: string;
  runId: string;
  resolvedInputs?: unknown;
  output?: unknown;
  errorMessage?: string | null;
}

/** What the reader is given of these runs. A row not asked about is hidden. */
export interface RunContent {
  /** The row, its content columns replaced where the reader may not read them. */
  run<T extends RunRow>(row: T): T;
  step<T extends StepRow>(row: T): T;
}

const UUID = "([0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})";
/**
 * Every id, and whether its key says it is a thing (`entityId`,
 * `sourceEntityId`, …), in JSON or in JSON kept as text.
 */
const REF = new RegExp(
  `(?:([eE]ntity_?[iI]d)\\\\*"\\s*:\\s*\\\\*")?${UUID}`,
  "g"
);
const IS_UUID = new RegExp(`^${UUID}$`);

/** Ids per lookup: a statement takes 65 535 parameters at most. */
const LOOKUP_MAX = 10_000;
/** A part longer than this is not looked through, so it is not shown. */
const BODY_MAX = 2_000_000;

/** Which part of a run holds a reference: what started it, its outcome, or a step. */
type Part = "start" | "outcome" | (string & {});
interface Ref {
  runId: string;
  part: Part;
  /** null: the part was too long to look through. */
  ref: string | null;
  /** The text calls it a thing: gone is not readable. Else it may be any id. */
  named: boolean;
}

/**
 * Every id written in the content of `runIds`. The content is read as text and
 * scanned here: in the database the same scan took 3 s for 23 MB, here 0.2 s.
 */
async function refsOf(runIds: readonly string[]): Promise<Ref[]> {
  const body = (...columns: AnyPgColumn[]) => {
    const text = drizzleSql.join(
      columns.map((c) => drizzleSql`coalesce(${c}::text, '')`),
      drizzleSql` || ' ' || `
    );
    return drizzleSql<
      string | null
    >`case when length(${text}) <= ${BODY_MAX}::int then ${text} end`;
  };
  const [runs, steps] = await Promise.all([
    db
      .select({
        runId: automationRuns.id,
        start: body(automationRuns.triggerPayload),
        outcome: body(
          automationRuns.outputSummary,
          automationRuns.errorMessage
        ),
      })
      .from(automationRuns)
      .where(inArray(automationRuns.id, [...runIds])),
    db
      .select({
        runId: automationStepRuns.runId,
        part: automationStepRuns.id,
        text: body(
          automationStepRuns.resolvedInputs,
          automationStepRuns.output,
          automationStepRuns.errorMessage
        ),
      })
      .from(automationStepRuns)
      .where(inArray(automationStepRuns.runId, [...runIds])),
  ]);
  const parts: Array<{ runId: string; part: Part; text: string | null }> = [
    ...runs.flatMap((r) => [
      { runId: r.runId, part: "start", text: r.start },
      { runId: r.runId, part: "outcome", text: r.outcome },
    ]),
    ...steps,
  ];
  return parts.flatMap(({ runId, part, text }): Ref[] => {
    if (text === null) return [{ runId, part, ref: null, named: true }];
    const refs = new Map<string, Ref>();
    for (const [, key, id] of text.matchAll(REF)) {
      const ref = id!.toLowerCase();
      const named = key !== undefined || refs.get(ref)?.named === true;
      refs.set(ref, { runId, part, ref, named });
    }
    return [...refs.values()];
  });
}

/**
 * Of `ids`, the rows of `table` that exist, and whether the reader reads each
 * (person and key: `scopedDb`). A deleted row is not readable.
 */
async function rowsOf(
  access: AccessContext,
  table: RecordTable,
  ids: ReadonlySet<string>
): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>();
  const list = [...ids];
  const { id, deletedAt } = table as {
    id: AnyPgColumn;
    deletedAt?: AnyPgColumn;
  };
  const reads = and(
    scopedDb(access).predicate(table),
    deletedAt ? isNull(deletedAt) : undefined
  );
  for (let i = 0; i < list.length; i += LOOKUP_MAX) {
    const rows = await db
      .select({
        id: drizzleSql<string>`${id}`,
        reads: reads
          ? drizzleSql<boolean>`coalesce((${reads}), false)`
          : drizzleSql<boolean>`true`,
      })
      .from(table as PgTable)
      .where(inArray(id, list.slice(i, i + LOOKUP_MAX)));
    for (const r of rows) found.set(r.id, r.reads === true);
  }
  return found;
}

interface Verdict {
  start: boolean;
  outcome: boolean;
  steps: Map<string, boolean>;
}

async function judge(
  viewer: AccessContext,
  runIds: readonly string[]
): Promise<Map<string, Verdict>> {
  // May they read it at all: never narrowed by the space they are looking at.
  const access = viewer.withLens(undefined);
  const [runs, steps, refs] = await Promise.all([
    db
      .select({
        id: automationRuns.id,
        subjectEntityId: automationRuns.subjectEntityId,
        triggeredBy: automationRuns.triggeredBy,
        eventType: drizzleSql<
          string | null
        >`${automationRuns.triggerPayload}->>'eventType'`,
        // A reaction's run names its subject's type beside its id.
        subjectType: drizzleSql<
          string | null
        >`${automationRuns.triggerPayload}->>'subjectType'`,
        subjectId: drizzleSql<
          string | null
        >`${automationRuns.triggerPayload}->>'subjectId'`,
        entityId: drizzleSql<
          string | null
        >`${automationRuns.triggerPayload}->'data'->>'entityId'`,
        channelId: drizzleSql<
          string | null
        >`${automationRuns.triggerPayload}->'data'->>'channelId'`,
        sessionId: drizzleSql<
          string | null
        >`split_part(${automationRuns.triggerPayload}->>'subjectId', '/', 1)`,
      })
      .from(automationRuns)
      .where(inArray(automationRuns.id, [...runIds])),
    db
      .select({
        id: automationStepRuns.id,
        runId: automationStepRuns.runId,
        startedAt: automationStepRuns.startedAt,
      })
      .from(automationStepRuns)
      .where(inArray(automationStepRuns.runId, [...runIds])),
    refsOf(runIds),
  ]);

  // Every id the runs hold, looked up once in each table that holds content.
  const ids = new Set(refs.flatMap((r) => (r.ref ? [r.ref] : [])));
  // The record each run is about.
  const aboutOf = new Map<
    string,
    { table: RecordTable; id: string } | "none" | "hidden"
  >();
  for (const r of runs) {
    if (r.subjectEntityId) ids.add(r.subjectEntityId);
    const family = r.eventType?.split(".")[0] ?? r.subjectType;
    // A clock, a person's "run now": nothing it is about but what it names.
    if (!family || FAMILIES_WITHOUT_RECORD.has(family)) {
      aboutOf.set(r.id, "none");
      continue;
    }
    const record = Object.hasOwn(RECORD_OF_FAMILY, family)
      ? RECORD_OF_FAMILY[family]!
      : null;
    if (!record) {
      aboutOf.set(r.id, r.triggeredBy === access.userId ? "none" : "hidden");
      continue;
    }
    const id = r[record.at]?.toLowerCase();
    if (!id || !IS_UUID.test(id)) {
      aboutOf.set(r.id, "hidden");
      continue;
    }
    aboutOf.set(r.id, { table: record.table, id });
    ids.add(id);
  }
  const found = new Map(
    await Promise.all(
      RECORD_TABLES.map(
        async (table) => [table, await rowsOf(access, table, ids)] as const
      )
    )
  );
  const refused = (ref: string | null, named: boolean): boolean =>
    ref === null ||
    (named && !found.get(entities)!.has(ref)) ||
    [...found.values()].some((rows) => rows.get(ref) === false);

  const refusedParts = new Set<string>();
  for (const r of refs)
    if (refused(r.ref, r.named)) refusedParts.add(`${r.runId}:${r.part}`);

  const verdicts = new Map<string, Verdict>();
  for (const r of runs) {
    const what = aboutOf.get(r.id)!;
    const start =
      what !== "hidden" &&
      (what === "none" || found.get(what.table)?.get(what.id) === true) &&
      !(r.subjectEntityId && refused(r.subjectEntityId, true)) &&
      !refusedParts.has(`${r.id}:start`);
    const own = steps.filter((s) => s.runId === r.id);
    const bad = own.filter((s) => refusedParts.has(`${r.id}:${s.id}`));
    const verdict: Verdict = {
      start,
      outcome:
        start && bad.length === 0 && !refusedParts.has(`${r.id}:outcome`),
      steps: new Map(
        own.map((s) => [
          s.id,
          start &&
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
    verdicts.set(r.id, verdict);
  }
  return verdicts;
}

/** A step answers this reason with a sentence of its own that names no record. */
const SAID_WITHOUT_A_NAME = "subject_not_usable";
const REASON_CODES: ReadonlySet<string> = new Set([
  ...RUN_REASON_CODES,
  SAID_WITHOUT_A_NAME,
]);

/** What stays of a step's answer: a stable reason code, and that it skipped. */
function hiddenAnswer(value: unknown): Record<string, unknown> {
  const v = (value && typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  const reason =
    typeof v.reason === "string" && REASON_CODES.has(v.reason)
      ? v.reason
      : null;
  return {
    ...(reason && v.status === "skipped" ? { status: v.status } : {}),
    ...(reason ? { reason } : {}),
    ...(reason === SAID_WITHOUT_A_NAME && typeof v.message === "string"
      ? { message: v.message }
      : {}),
    note: CONTENT_NOT_SHOWN,
  };
}

function hiddenStart(value: unknown): Record<string, unknown> {
  const v = (value && typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  const kind = (key: "eventType" | "type") =>
    typeof v[key] === "string" && /^[a-zA-Z_.]{1,80}$/.test(v[key])
      ? { [key]: v[key] }
      : {};
  return { ...kind("eventType"), ...kind("type"), note: CONTENT_NOT_SHOWN };
}

function hiddenOutcome(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const v = (typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    ...(typeof v.stepsCompleted === "number"
      ? { stepsCompleted: v.stepsCompleted }
      : {}),
    lastStepOutput: hiddenAnswer(v.lastStepOutput),
    note: CONTENT_NOT_SHOWN,
  };
}

/**
 * What `access` is given of the content of `runIds`. The caller has already
 * decided which RUNS the reader sees; pass each row it returns through `run`
 * or `step`.
 */
export async function runContentFor(
  access: AccessContext,
  runIds: readonly string[]
): Promise<RunContent> {
  let verdicts = new Map<string, Verdict>();
  if (runIds.length > 0) {
    try {
      verdicts = await judge(access, [...new Set(runIds)]);
    } catch (err) {
      // Not looked up is not "readable": every row below is hidden.
      logger.error({ err }, "run content not judged: it is not shown");
    }
  }
  return {
    run(row) {
      const v = verdicts.get(row.id);
      return {
        ...row,
        ...("triggerPayload" in row && !v?.start
          ? { triggerPayload: hiddenStart(row.triggerPayload) }
          : {}),
        ...("outputSummary" in row && !v?.outcome
          ? { outputSummary: hiddenOutcome(row.outputSummary) }
          : {}),
        ...("errorMessage" in row && !v?.outcome
          ? { errorMessage: runErrorShown(row.errorMessage) }
          : {}),
      };
    },
    step(row) {
      if (verdicts.get(row.runId)?.steps.get(row.id)) return row;
      return {
        ...row,
        ...("resolvedInputs" in row
          ? { resolvedInputs: { note: CONTENT_NOT_SHOWN } }
          : {}),
        ...("output" in row ? { output: hiddenAnswer(row.output) } : {}),
        ...("errorMessage" in row
          ? { errorMessage: runErrorShown(row.errorMessage) }
          : {}),
      };
    },
  };
}
