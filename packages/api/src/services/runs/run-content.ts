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
import { AUTOMATION_SKIP_REASONS } from "@synap-core/types/automations";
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
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { scopedDb, type AccessContext } from "../../access/index.js";

const logger = createLogger({ module: "run-content" });

export const CONTENT_NOT_SHOWN = "The content is not shown.";

/** What a run's event is about: the table, and where the payload names the row. */
type RecordOf = {
  table: { id: AnyPgColumn };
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

/** Families about the space's own set-up or an outside system: no record. */
export const FAMILIES_WITHOUT_RECORD: ReadonlySet<string> = new Set([
  "command",
  "connection_sync",
  "connector_sync",
  "external_webhook",
  "feed",
  "messaging_account",
  "role",
  "skill",
  "template",
  "tool",
  "workspace",
  "ci",
  "dev",
]);

/** One person's own: shown to who started the run, as any family not listed. */
export const PERSONAL_FAMILIES: ReadonlySet<string> = new Set([
  "access_request",
  "apiKey",
  "capture",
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
/** A key that says its value is a record (`entityId`, `sourceEntityId`, …), in JSON or JSON kept as text. */
const NAMED_UUID = `[eE]ntity_?[iI]d\\\\*"\\s*:\\s*\\\\*"${UUID}`;
const IS_UUID = new RegExp(`^${UUID}$`);

/** Which part of a run holds a reference: what started it, its outcome, or a step. */
type Part = "start" | "outcome" | (string & {});
interface Ref {
  runId: string;
  part: Part;
  ref: string;
  /** The text calls it a record: gone is not readable. Else it may be any id. */
  named: boolean;
}

/** Every id written in the content of `runIds`, read in the database: the content itself may be large. */
async function refsOf(runIds: readonly string[]): Promise<Ref[]> {
  const sources = [
    drizzleSql`select ${automationRuns.id} as run_id, 'start' as part, ${automationRuns.triggerPayload}::text as body from ${automationRuns} where ${inArray(automationRuns.id, [...runIds])}`,
    drizzleSql`select ${automationRuns.id}, 'outcome', coalesce(${automationRuns.outputSummary}::text, '') || ' ' || coalesce(${automationRuns.errorMessage}, '') from ${automationRuns} where ${inArray(automationRuns.id, [...runIds])}`,
    drizzleSql`select ${automationStepRuns.runId}, ${automationStepRuns.id}::text, coalesce(${automationStepRuns.resolvedInputs}::text, '') || ' ' || coalesce(${automationStepRuns.output}::text, '') || ' ' || coalesce(${automationStepRuns.errorMessage}, '') from ${automationStepRuns} where ${inArray(automationStepRuns.runId, [...runIds])}`,
  ];
  const result = (await db.execute(drizzleSql`
    with content as (${drizzleSql.join(sources, drizzleSql` union all `)})
    select distinct run_id, part, (regexp_matches(body, ${UUID}, 'g'))[1] as ref, false as named from content
    union
    select distinct run_id, part, (regexp_matches(body, ${NAMED_UUID}, 'g'))[1] as ref, true as named from content
  `)) as unknown;
  const rows = (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as Array<{ run_id: string; part: string; ref: string; named: boolean }>;
  return rows.map((r) => ({
    runId: r.run_id,
    part: r.part,
    ref: r.ref.toLowerCase(),
    named: r.named,
  }));
}

/** Of `ids`, the rows of `table` the reader reads. */
async function readable(
  access: AccessContext,
  table: { id: AnyPgColumn },
  ids: ReadonlySet<string>
): Promise<Set<string>> {
  if (ids.size === 0) return new Set();
  const deletedAt = (table as { deletedAt?: AnyPgColumn }).deletedAt;
  const rows = await scopedDb(access).findMany<{ id: string }>(table, {
    where: and(
      inArray(table.id, [...ids]),
      deletedAt ? isNull(deletedAt) : undefined
    ),
    columns: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

interface Verdict {
  start: boolean;
  outcome: boolean;
  steps: Map<string, boolean>;
}

async function judge(
  access: AccessContext,
  runIds: readonly string[]
): Promise<Map<string, Verdict>> {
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

  // The record each run is about, by table.
  const about = new Map<RecordOf["table"], Set<string>>();
  const aboutOf = new Map<
    string,
    { table: RecordOf["table"]; id: string } | "none" | "hidden"
  >();
  for (const r of runs) {
    const family = r.eventType?.split(".")[0] ?? r.subjectType;
    // A clock, a person's "run now", an outside call: nothing it is about but
    // what it names.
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
    const ids = about.get(record.table) ?? new Set<string>();
    about.set(record.table, ids.add(id));
  }
  const readableAbout = new Map<RecordOf["table"], Set<string>>();
  for (const [table, ids] of about)
    readableAbout.set(table, await readable(access, table, ids));

  // Every other record the content names: things, and documents.
  const ids = new Set(refs.map((r) => r.ref));
  for (const r of runs) if (r.subjectEntityId) ids.add(r.subjectEntityId);
  const list = [...ids];
  const [things, docs, readsThings, readsDocs] = list.length
    ? await Promise.all([
        db
          .select({ id: entities.id })
          .from(entities)
          .where(inArray(entities.id, list)),
        db
          .select({ id: documents.id })
          .from(documents)
          .where(inArray(documents.id, list)),
        readable(access, entities, ids),
        readable(access, documents, ids),
      ])
    : [[], [], new Set<string>(), new Set<string>()];
  const isThing = new Set(things.map((e) => e.id));
  const isDoc = new Set(docs.map((d) => d.id));
  const refused = (ref: string, named: boolean): boolean =>
    named || isThing.has(ref)
      ? !readsThings.has(ref)
      : isDoc.has(ref) && !readsDocs.has(ref);

  const refusedParts = new Set<string>();
  for (const r of refs)
    if (refused(r.ref, r.named)) refusedParts.add(`${r.runId}:${r.part}`);

  const verdicts = new Map<string, Verdict>();
  for (const r of runs) {
    const what = aboutOf.get(r.id)!;
    const start =
      what !== "hidden" &&
      (what === "none" ||
        (readableAbout.get(what.table)?.has(what.id) ?? false)) &&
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
  ...Object.values(AUTOMATION_SKIP_REASONS),
  SAID_WITHOUT_A_NAME,
]);

/** What stays of a step's answer: its status and a stable reason code. */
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

const hiddenError = (error: string | null | undefined) =>
  !error || REASON_CODES.has(error) ? error : CONTENT_NOT_SHOWN;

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
          ? { errorMessage: hiddenError(row.errorMessage) }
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
          ? { errorMessage: hiddenError(row.errorMessage) }
          : {}),
      };
    },
  };
}
