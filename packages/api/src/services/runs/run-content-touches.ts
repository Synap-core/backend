/**
 * WHAT A RUN CAN TOUCH, declared: for every kind of start and every kind of
 * step, where its content can come from, so `run-content.ts` can PROVE that a
 * reader may read all of it.
 *
 * The rule is turned around on purpose: nothing here lists what is private. A
 * kind declares what it can hold; one that declares nothing, or something that
 * cannot be checked, is `undeclared` and shown to nobody but the person whose
 * rights the run used. A new kind of step does not compile without a line here,
 * and `__tripwires__/run-content-one-door.test.ts` holds the lists against the
 * executor's own.
 */
import type {
  Automation,
  AutomationNode,
  OutputNodeDef,
} from "@synap/database/schema";
import {
  automationRuns,
  channels,
  documents,
  entities,
  entityFacets,
  focusSessions,
  links,
  playbookRuns,
  projects,
  projectTracks,
  proposals,
  relations,
  views,
} from "@synap/database/schema";
import {
  CONTENT_NOT_SHOWN,
  RUN_REASON_CODES,
} from "@synap/jobs/utils/run-error-shown.js";

/** The tables a reader's right to a record is asked in. */
export type RecordTable =
  | typeof entities
  | typeof entityFacets
  | typeof documents
  | typeof channels
  | typeof proposals
  | typeof focusSessions
  | typeof playbookRuns
  | typeof automationRuns
  | typeof projects
  | typeof projectTracks
  | typeof views
  | typeof relations
  | typeof links;
export const RECORD_TABLES: readonly RecordTable[] = [
  entities,
  entityFacets,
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
];

/** A record that must exist and be readable. */
export interface Needed {
  table: RecordTable;
  id: string;
}

/** The records some content is made of; null = it cannot be told, so not shown. */
export type Records = Needed[] | null;

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

/** One record per item of a list; an item without its id cannot be told. */
function each(
  list: unknown,
  table: RecordTable,
  idOf: (item: Record<string, unknown>) => unknown = (i) => i.id
): Records {
  if (!Array.isArray(list)) return null;
  const out: Needed[] = [];
  for (const item of list) {
    const id = idOf(object(item));
    if (typeof id !== "string") return null;
    out.push({ table, id });
  }
  return out;
}
const all = (...parts: Records[]): Records =>
  parts.some((p) => p === null) ? null : parts.flatMap((p) => p!);

// ── Steps ───────────────────────────────────────────────────────────────────

/**
 * - `given`: it computes from what the run gave it: what started it and the
 *   steps before.
 * - `acts`: it writes or starts something from what it was given, and answers
 *   with ids and its own words. Its ERROR is a door's: it can quote a record
 *   the step never named, so it is undeclared.
 * - `reads`: records it names one by one; `records` finds them in its answer.
 * - `body`: a loop: each step of its body, judged as its own kind.
 * - `undeclared`: anything else: an AI's words, an outside system's answer,
 *   another run's result.
 */
export type StepTouches =
  | "given"
  | "acts"
  | "body"
  | "undeclared"
  | { records: (output: Record<string, unknown>) => Records };

export const STEP_TOUCHES: Record<
  AutomationNode["type"],
  StepTouches | "by_output"
> = {
  trigger: "given",
  condition: "given",
  switch: "given",
  transform: "given",
  guard: "given",
  compute: "given",
  select: "given",
  delay: "given",
  claim: "given",
  playbook_run: "acts",
  query: { records: (o) => each(o.entities, entities) },
  entity_read: { records: (o) => each([o.entity], entities) },
  related_entities: {
    records: (o) =>
      all(each(o.entities, entities), each(o.relations, relations)),
  },
  messages_query: {
    records: (o) =>
      all(
        // How many of its person's conversations it left out is theirs to know.
        o.leftOut === undefined ? [] : null,
        Array.isArray(o.messages) &&
          (o.messages.length === 0 || typeof o.channelId === "string")
          ? typeof o.channelId === "string"
            ? [{ table: channels, id: o.channelId }]
            : []
          : each(o.messages, channels, (m) => object(m.source).channelId),
        o.channels === undefined ? [] : each(o.channels, channels),
        o.documents === undefined
          ? []
          : all(
              each(o.documents, documents, (d) => d.documentId),
              each(o.documents, entities, (d) => d.entityId)
            )
      ),
  },
  proposals_query: { records: (o) => each(o.proposals, proposals) },
  runs_query: {
    // It gives reason codes only (`runErrorShown`); an answer stored before
    // that holds error texts, which are other runs' content.
    records: (o) =>
      Array.isArray(o.runs) &&
      o.runs.every((r) => {
        const run = object(r);
        const steps = Array.isArray(run.steps) ? run.steps : [];
        return [run.error, ...steps.map((s) => object(s).errorMessage)].every(
          (e) =>
            e === null ||
            e === undefined ||
            e === CONTENT_NOT_SHOWN ||
            RUN_REASON_CODES.has(e as string)
        );
      })
        ? each(o.runs, automationRuns)
        : null,
  },
  loop: "body",
  output: "by_output",
  command: "undeclared",
  skill: "undeclared",
  capability: "undeclared",
  fetch: "undeclared",
  sub_automation: "undeclared",
};

/** An `output` step, by what it does. */
export const OUTPUT_TOUCHES: Record<
  OutputNodeDef["data"]["outputType"],
  "acts" | "undeclared"
> = {
  notification: "acts",
  record_observation: "acts",
  entity_create: "acts",
  entity_update: "acts",
  facet_attach: "acts",
  facet_update: "acts",
  facet_detach: "acts",
  relation_create: "acts",
  // It keeps the address and the status, never the answer.
  webhook: "acts",
  channel_message: "acts",
  session_update: "acts",
  complete_outcome: "acts",
  post_evidence: "acts",
  reevaluate_criterion: "acts",
  set_state: "acts",
  // It looks for records a text names, and says what it found of each.
  move_named: "undeclared",
};

/**
 * The automation's own part of the context: its saved state is what EARLIER
 * runs left, in no step of this one. Every way the path grammar reaches it
 * (`context-path.ts`: `automation.x`, `automation["x"]`, the whole object), in
 * braces or bare; `automation.id` alone is safe.
 */
const SAVED_STATE =
  /(?<![\w$.-])automation(?:\.(?!id(?![\w$.[-]))[\w$-]|\[)|\{\{\s*automation\s*\}\}|"\s*automation\s*"(?!\s*:)/;

/** What the step `node` can touch, from the flow the run executed. */
export function touchesOf(node: unknown): StepTouches {
  const { type, data } = object(node);
  if (typeof type !== "string" || !Object.hasOwn(STEP_TOUCHES, type))
    return "undeclared";
  // A tab or a line break is written `\\t` / `\\n` in the text: read as the space
  // the template reader takes it for.
  const text = JSON.stringify(data ?? {}).replace(
    /\\(?:[bfnrt]|u[0-9a-f]{4})/gi,
    " "
  );
  if (SAVED_STATE.test(text)) return "undeclared";
  const declared = STEP_TOUCHES[type as AutomationNode["type"]];
  if (declared !== "by_output") return declared;
  const does = object(data).outputType;
  return typeof does === "string" && Object.hasOwn(OUTPUT_TOUCHES, does)
    ? OUTPUT_TOUCHES[does as keyof typeof OUTPUT_TOUCHES]
    : "undeclared";
}

/** Nothing stored. A number or a boolean is an answer. */
export const isNothing = (v: unknown): boolean =>
  v === null ||
  v === undefined ||
  v === "" ||
  (typeof v === "object" && Object.keys(v).length === 0);

/** The records an answer is made of, or null when it cannot be told. */
export function recordsOfStep(
  node: unknown,
  { output, error }: { output: unknown; error: unknown },
  nodeById: ReadonlyMap<string, unknown>
): Records {
  const touches = touchesOf(node);
  if (touches === "undeclared") return null;
  if (touches === "given") return [];
  if (!isNothing(error) && !RUN_REASON_CODES.has(error as string)) return null;
  if (touches === "acts" || isNothing(output)) return [];
  const o = object(output);
  if (touches !== "body") return touches.records(o);
  if (!Array.isArray(o.results)) return null;
  return all(
    ...o.results.map((r): Records => {
      const { nodeId, output: answer, error: failed } = object(r);
      const child = nodeById.get(String(nodeId));
      // A loop in a loop does not run; never follow one.
      return touchesOf(child) === "body"
        ? null
        : recordsOfStep(child, { output: answer, error: failed }, nodeById);
    })
  );
}

// ── What started it ─────────────────────────────────────────────────────────

/**
 * An event, by its family (`<family>.<action>…`): the record it is about and
 * where it names it; `none` = the pod's own report that holds no one's words.
 * A family that is not here is undeclared.
 */
export const EVENT_TOUCHES: Readonly<
  Record<
    string,
    | "none"
    | {
        table: RecordTable;
        at: "subjectId" | "entityId" | "channelId" | "sessionId";
      }
  >
> = {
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
  // It carries the rule, the run and a reason code.
  automation_run: { table: automationRuns, at: "subjectId" },
  focus_session: { table: focusSessions, at: "subjectId" },
  // Its id is `<session id>/<slot key>`.
  slot: { table: focusSessions, at: "sessionId" },
  channel_message: { table: channels, at: "channelId" },
  external_message: { table: channels, at: "channelId" },
  message: { table: channels, at: "channelId" },
  // Provider, counts and ids of a sync.
  connection_sync: "none",
  connector_sync: "none",
};

/**
 * Families left undeclared on purpose: a person's own, what somebody typed, or
 * what an outside system sent. Listed so that a new family is a decision.
 */
export const UNDECLARED_EVENTS: ReadonlySet<string> = new Set([
  "access_request",
  "apiKey",
  // That an automation left out its person's conversation: theirs alone.
  "automation",
  "playbook",
  // The pod's own setup: a kind, a relation type, a cell, who is in a project.
  "profile",
  "relation_def",
  "cell",
  "projectMember",
  // Facts a development or CI tool reports: a subject the pod does not hold.
  "ci",
  "dev",
  "capture",
  "command",
  "external_webhook",
  "feed",
  "hydration",
  "inbox_item",
  "messaging_account",
  "notification",
  "proactive",
  "role",
  "skill",
  "template",
  "tool",
  "user",
  "workspace",
]);

/**
 * Every kind of start. A set = the only keys the pod itself writes for it:
 * with any other key, somebody typed something in and it cannot be told.
 * (A run another run started carries what its author mapped: no `type`.)
 */
export const START_TOUCHES: Readonly<
  Record<
    Automation["triggerType"] | "reaction",
    ReadonlySet<string> | "by_event" | "undeclared"
  >
> = {
  event: "by_event",
  // The body an outside system sent.
  webhook: "undeclared",
  cron: new Set(["type", "expression", "scheduledAt"]),
  // `entityId` is looked up like every id; anything else was typed in.
  manual: new Set(["type", "triggeredBy", "timestamp", "entityId"]),
  reaction: new Set([
    "type",
    "reactionId",
    "transitionId",
    "subjectType",
    "subjectId",
    "fact",
    "from",
    "to",
    "userId",
    "timestamp",
  ]),
};

/**
 * Did an outside system start this run, as the pod itself stored it? A start by
 * hand always carries `triggeredBy` beside whatever was typed, and a run
 * another automation started says so on its row: neither can pass for one.
 */
export function sentFromOutside(run: {
  triggeredBy: string | null;
  triggerPayload: unknown;
}): boolean {
  const p = object(run.triggerPayload);
  if (run.triggeredBy === "automation" || "triggeredBy" in p) return false;
  return typeof p.eventType === "string"
    ? // Only the signed ingress sends it. Not `ci` or `dev`: any key on the
      // pod, and any automation, can write those facts in its own words.
      p.eventType.startsWith("external_webhook.")
    : p.type === "webhook" && typeof p.webhookSubscriptionId === "string";
}

/** The records a run's start is made of; null = it cannot be told. */
export function recordsOfStart(payload: unknown): Records {
  const p = object(payload);
  const keys = Object.keys(p);
  if (keys.length === 0) return [];
  let family: unknown;
  if (typeof p.eventType === "string") family = p.eventType.split(".")[0];
  else {
    const known =
      typeof p.type === "string" && Object.hasOwn(START_TOUCHES, p.type)
        ? START_TOUCHES[p.type as keyof typeof START_TOUCHES]
        : null;
    if (!(known instanceof Set) || keys.some((k) => !known.has(k))) return null;
    if (p.type !== "reaction") return [];
    family = p.subjectType;
  }
  const touches =
    typeof family === "string" && Object.hasOwn(EVENT_TOUCHES, family)
      ? EVENT_TOUCHES[family]!
      : null;
  if (touches === null) return null;
  if (touches === "none") return [];
  const data = object(p.data);
  const id = {
    subjectId: p.subjectId,
    entityId: data.entityId,
    channelId: data.channelId,
    sessionId: String(p.subjectId ?? "").split("/")[0],
  }[touches.at];
  return typeof id === "string" && id ? [{ table: touches.table, id }] : null;
}
