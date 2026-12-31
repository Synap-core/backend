/**
 * A playbook's METHOD, rendered once for every door that binds one.
 *
 * The method is what a playbook teaches the agent that works it: the
 * human-approved "how to run this playbook" context skill, and the current
 * stage's goal, expected outputs, suggested tasks, lessons from earlier runs
 * and advisory grants. Until this module, only the IS executor rendered it
 * (into the run's kickoff message); an MCP agent that bound the same playbook
 * with `synap_start_session { templateId }` or `synap_update_session
 * { followPlaybookId }` got none of it. Both doors now render through
 * {@link renderPlaybookMethod}, so the two can never drift.
 *
 * The method also carries the RULES the playbook follows (its declared
 * `guidance`, design b199a3a4): the current, person-approved version of each
 * ref, rendered by the ONE pure renderer (`@synap-core/types/guidance`)
 * through {@link loadMethodGuidance}. Every door renders it: the IS kickoff,
 * the MCP bind doors and the external-agent dispatch.
 */

import { createLogger } from "@synap-core/core";
import {
  getDb,
  focusSessions,
  playbooks,
  skills,
  links,
  eq,
  and,
  desc,
  drizzleSql,
} from "@synap/database";
import {
  isAbsentParamValue,
  readPlaybookLessons,
  readPlaybookParams,
  readStageLessons,
  readWhatWorked,
  type PlaybookStage,
  type PlaybookStageEndAsk,
} from "@synap/playbooks";
import { askPromptOf } from "@synap-core/types/ask";
import {
  guidanceSnapshotOf,
  guidanceUnavailableText,
  type GuidanceSnapshot,
} from "@synap-core/types/guidance";
import {
  loadPlaybookGuidance,
  recordRunGuidance,
  type GuidanceOverride,
} from "./playbook-guidance.js";
import { START_STANDING_META_KEY } from "../focus-sessions/session-metadata.js";
import { stageEndAskSchema } from "../../schemas/playbook-stage.js";
import { trialStampOf, type TrialSessionStamp } from "@synap/capability-gate";

const logger = createLogger({ module: "playbooks/playbook-method" });

/** The heading the context skill is rendered under. */
export const PLAYBOOK_HOW_TO_HEADING = "## How to run this playbook";

/**
 * The active-stage section: name, goal, expected outputs, suggested tasks,
 * advisory grants, and the stage's LESSONS — what earlier runs of this stage
 * taught (`PlaybookStage.lessons`, revised by the lessons scanner). One
 * channel: lessons ride with the goal they qualify, never a second prompt.
 */
export function buildStageSection(stage: PlaybookStage): string {
  const lines = [`## Current stage: ${stage.name}`];
  if (stage.goal) lines.push(stage.goal);
  if (stage.expectedOutputs?.length) {
    lines.push(
      `Expected outputs: ${stage.expectedOutputs
        .map((o) => o.label)
        .join(", ")}`
    );
  }
  if (stage.suggestedTasks?.length) {
    lines.push(`Suggested tasks: ${stage.suggestedTasks.join(", ")}`);
  }
  const lessons = readStageLessons(stage);
  if (lessons.length) {
    lines.push(
      `Lessons from earlier runs of this stage:\n${lessons
        .map((l) => `- ${l}`)
        .join("\n")}`
    );
  }
  if (stage.tools?.length) {
    lines.push(`Tools of this stage: ${stage.tools.join(", ")}`);
  }
  return lines.join("\n");
}

/** The heading of what earlier runs of the whole playbook taught. */
export const PLAYBOOK_LEARNED_HEADING =
  "## What earlier runs of this playbook taught";

/**
 * The playbook-level learning, from `playbooks.metadata`: the
 * lessons no stage can hold and the tools and skills its successful runs
 * used. Both were proposed by the lessons scanner and approved by a person.
 * "" when there is none.
 */
export function buildLearnedSection(metadata: unknown): string {
  const lessons = readPlaybookLessons(metadata);
  const worked = readWhatWorked(metadata);
  if (lessons.length === 0 && !worked) return "";
  const lines = [PLAYBOOK_LEARNED_HEADING, ...lessons.map((l) => `- ${l}`)];
  if (worked) {
    lines.push(
      `Successful runs used: ${worked.parts
        .map((p) => `${p.name} (${p.kind}, ${p.runs} of ${worked.runs} runs)`)
        .join(", ")}`
    );
  }
  return lines.join("\n");
}

/**
 * Dated on purpose: the sentence stays on the session, and a person may have
 * moved the record since. It never says where the record stands NOW.
 */
export const STANDING_LEAD =
  "When this run last tried to move its record (read where it stands now before you act on this):";

/** The heading of the playbook's own main text at a door that binds one. */
export const PLAYBOOK_MAIN_TEXT_HEADING = "## How this playbook works";
/** The most it takes of a reply, its heading and note included. */
export const PLAYBOOK_MAIN_TEXT_MAX = 6_000;
/** Less than this of it is not worth reading: only the call that reads it. */
const MAIN_TEXT_MIN = 600;
/** Kept free for the sentence that says what is left out. */
const LEFT_OUT_ROOM = 300;
/** The blank lines between the parts. */
const BETWEEN_PARTS = 20;

/** What a text costs in a reply: as JSON (a line break is two characters). */
const sizeOf = (text: string) => JSON.stringify(text).length - 2;

/** The longest start of `text` that costs at most `room`, cut after a sentence or a line. */
function startWithin(text: string, room: number): string {
  let end = Math.min(text.length, Math.max(0, room));
  for (;;) {
    const over = sizeOf(text.slice(0, end)) - room;
    if (over <= 0 || end === 0) break;
    // One character costs six at most: never cuts more than it has to.
    end = Math.max(0, end - Math.ceil(over / 6));
  }
  const start = text.slice(0, end);
  if (end === text.length) return start;
  const at = Math.max(start.lastIndexOf("\n"), start.lastIndexOf(". ") + 1);
  return start.slice(0, at > end / 2 ? at : end).trimEnd();
}

/**
 * The playbook's main text (`goalTemplate`, rendered), for an agent that came
 * with a goal of its own. Longer than its `room` in the reply, it says how much
 * is left out and the exact call that reads all of it: never cut in silence.
 * "" when the playbook has none, or it only repeats its name.
 */
export function buildMainTextSection(
  playbookId: string,
  playbookName: string,
  text: string,
  room: number = PLAYBOOK_MAIN_TEXT_MAX
): { text: string; leftOut?: string } {
  const whole = text.trim();
  if (!whole || whole === playbookName.trim()) return { text: "" };
  const head = `${PLAYBOOK_MAIN_TEXT_HEADING}\nWhat the person said themselves comes first, then this, then your own wording of the goal. Where that wording and this differ on a rule or on who decides, follow this and say so.\n\n`;
  const most = Math.min(room, PLAYBOOK_MAIN_TEXT_MAX) - sizeOf(head);
  if (sizeOf(whole) <= most) return { text: `${head}${whole}` };
  const forText = most - LEFT_OUT_ROOM;
  const shown = forText < MAIN_TEXT_MIN ? "" : startWithin(whole, forText);
  const leftOut = `${whole.length - shown.length} of ${whole.length} characters of the main text left out. Read all of it before you begin: synap_list_playbooks { playbookId: "${playbookId}", limit: 1 }, field goalTemplate.`;
  return {
    text: `${head}${shown ? `${shown}\n\n` : ""}[${leftOut}]`,
    leftOut,
  };
}

/** The heading of the steps' questions, for an agent whose turns the pod does not end. */
export const PLAYBOOK_ASKS_HEADING = "## What you ask the person yourself";

/**
 * A step can declare a question to the person (`endAsk`). The pod raises it
 * only for a run whose turns it ends (`settleStageEndAsk`); a main text written
 * for such a run says "stop there: the pod asks". Nobody asks for an agent that
 * started the playbook itself, so it gets the exact call, with the slot the pod
 * would have raised (`stageAskSlot`). "" when no step has one.
 */
export async function buildOwnAsksSection(
  stages: readonly PlaybookStage[],
  sessionId?: string | null
): Promise<string> {
  const { stageAskSlot } = await import("../runs/stage-end-ask.js");
  const id = JSON.stringify(sessionId ?? "<this session's id>");
  const asks = stages.flatMap((stage) => {
    const parsed = stageEndAskSchema.safeParse(stage?.endAsk);
    if (!parsed.success) return [];
    const endAsk = parsed.data as PlaybookStageEndAsk;
    const { slot, blockedReason } = stageAskSlot(endAsk, stage.name);
    const outcome = {
      kind: slot.kind,
      label: slot.label,
      blockedReason,
      why: endAsk.why ?? askPromptOf(endAsk.ask),
      unblocks: slot.unblocks,
      ask: endAsk.ask,
    };
    // Words for the agent, not a slot: nothing is asked here. The question is
    // filed, and the person told, when the agent makes this call.
    const sent = `{"owner":"human",${JSON.stringify(outcome).slice(1)}`;
    const more = endAsk.optionsFrom
      ? ` Put first, as options, the records linked to the subject by "${endAsk.optionsFrom.relation}" (label: the title, value: the id).`
      : "";
    return [
      `- When "${stage.name}" is done: synap_update_session { sessionId: ${id}, outcomes: [${sent}] }${more}`,
    ];
  });
  if (asks.length === 0) return "";
  return [
    PLAYBOOK_ASKS_HEADING,
    `Where this playbook says the pod asks the person, in this session you ask, each question once, with this call. Then wait for the answer: synap_wait_for_answer { sessionId: ${id} }.`,
    ...asks,
  ].join("\n");
}

/**
 * The main text with this session's own values in it: what it was given for
 * the playbook's params, its subject by name. One nobody answered reads as not
 * given yet, never as an empty gap or a `{placeholder}`. THROWS on a failed
 * read.
 */
async function renderMainText(input: {
  playbook: { id: string; goalTemplate: string; params: unknown };
  userId: string;
  metadata: Record<string, unknown>;
  subjectEntityId?: string | null;
}): Promise<string> {
  const { playbook, userId, metadata, subjectEntityId } = input;
  const {
    RUN_PARAMS_METADATA_KEY,
    renderSubjectParamValues,
    resolveGoal,
    visibleObjectName,
  } = await import("./playbook-lifecycle.js");
  const db = await getDb();
  const declared = readPlaybookParams(playbook.params);
  const given =
    (metadata[RUN_PARAMS_METADATA_KEY] as
      Record<string, unknown> | undefined) ?? {};
  const values = renderSubjectParamValues(
    declared,
    { ...given },
    subjectEntityId
      ? {
          id: subjectEntityId,
          title: await visibleObjectName(db, userId, subjectEntityId),
        }
      : null
  );
  for (const p of declared) {
    if (isAbsentParamValue(values[p.name]))
      values[p.name] = `${p.label ?? p.name}: not given yet`;
  }
  return resolveGoal(playbook.goalTemplate, values, playbook.id);
}

/**
 * THE renderer. Sections, in order, each omitted when empty: the context
 * skill ("how to run this playbook"), the rules this playbook follows (the
 * rendered guidance section, {@link loadMethodGuidance}), what earlier runs
 * of the whole playbook taught ({@link buildLearnedSection}), the `body` (the
 * executor's goal block; at the MCP doors the playbook's main text,
 * {@link buildMainTextSection}: the goal the agent holds there is its own, not
 * the playbook's), the current stage. Joined by one blank line.
 */
export function renderPlaybookMethod(input: {
  contextSkill?: string | null;
  guidance?: string | null;
  learned?: string | null;
  body?: string | null;
  stage?: PlaybookStage | null;
  /** Where the subject stood at the start ({@link loadStartStanding}). */
  standing?: string | null;
}): string {
  const howTo = input.contextSkill?.trim();
  return [
    howTo ? `${PLAYBOOK_HOW_TO_HEADING}\n${howTo}` : "",
    input.guidance?.trim() ?? "",
    input.learned?.trim() ?? "",
    input.body ?? "",
    input.stage ? buildStageSection(input.stage) : "",
    input.standing ? `${STANDING_LEAD} ${input.standing}` : "",
  ]
    .filter((s) => s.length > 0)
    .join("\n\n");
}

/**
 * The playbook's layer-2 CONTEXT SKILL body — the "how to run THIS playbook"
 * instruction, linked to the playbook by a non-grant `documents` edge. `null`
 * when it has none. THROWS on a failed read: the caller decides whether that
 * is fatal (the executor proceeds without it; the MCP doors say so).
 */
export async function loadPlaybookContextSkill(
  playbookId: string
): Promise<string | null> {
  const db = await getDb();
  const [ctxSkill] = await db
    .select({ body: skills.body })
    .from(links)
    // `skills.id` is uuid, `links.toId` is text → SQLSTATE 42883 without the
    // cast (it once failed silently inside the executor's non-fatal catch, so
    // the prefix never injected on any pod with real data).
    .innerJoin(skills, eq(drizzleSql`${skills.id}::text`, links.toId))
    .where(
      and(
        eq(links.fromType, "playbook"),
        eq(links.fromId, playbookId),
        eq(links.linkType, "documents"),
        eq(links.toType, "skill"),
        eq(skills.kind, "instruction"),
        // SECURITY — only HUMAN-APPROVED prose. This body is prompt surface on
        // every door that renders it. Agent-authored instruction skills are
        // born unapproved (playbooks.ts / skills.ts) precisely so an agent
        // cannot write into its own future prompts without review — above all
        // a "learning" derived from fetched web content.
        eq(skills.approved, true)
      )
    )
    // Deterministic pick: a composed template or re-install can leave more
    // than one instruction skill linked; always take the newest.
    .orderBy(desc(skills.createdAt))
    .limit(1);
  const body = ctxSkill?.body?.trim();
  return body ? body : null;
}

/**
 * The guidance section for one reader, and what a run records of it. NEVER
 * throws: a failed read renders a section that says the rules could not be
 * loaded (never an empty one, which would read as "no rules") and snapshots
 * `{ status: "unavailable" }`. `text` is "" when the playbook declares none.
 */
export async function loadMethodGuidance(
  playbookId: string,
  userId: string,
  /** A trial's drafts, rendered in place of the current versions they name. */
  override?: GuidanceOverride,
  /** The run's subject: what `subject:<relation>` refs resolve on. */
  subjectEntityId?: string | null
): Promise<{ text: string; snapshot: GuidanceSnapshot }> {
  try {
    const { rendered } = await loadPlaybookGuidance(
      playbookId,
      { userId, subjectEntityId },
      override
    );
    return { text: rendered.text, snapshot: guidanceSnapshotOf(rendered) };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return {
      text: guidanceUnavailableText(error),
      snapshot: { status: "unavailable", error },
    };
  }
}

/** The run id the runner threads into an executor's `input` (`runId`). */
export function runIdOf(input: unknown): string | null {
  const id = (input as { runId?: unknown } | null | undefined)?.runId;
  return typeof id === "string" && id ? id : null;
}

/**
 * What an EXECUTOR renders the method from, read once per run: the context
 * skill and the guidance section, with the guidance the run used stamped on
 * its definition snapshot (`runId`). Shared by the IS kickoff and the
 * external-agent dispatch so the two cannot read the method differently.
 * Never throws: a failed context-skill read is logged and skipped (the
 * executor's long-standing rule), a failed guidance read says so in the
 * section, and a failed stamp is logged.
 */
export async function loadRunMethodParts(input: {
  playbookId: string | undefined;
  userId: string;
  runId?: string | null;
  /**
   * The run's session: a TRIAL session (`metadata.trial`, the rule lab)
   * renders its drafts in place of the current versions they name.
   */
  sessionId?: string | null;
  /**
   * The run's subject, when the caller holds it; otherwise it is read off
   * the session. `subject:<relation>` refs resolve on it.
   */
  subjectEntityId?: string | null;
  warn: (obj: Record<string, unknown>, msg: string) => void;
}): Promise<{
  contextSkill: string | null;
  guidance: string;
  /** What earlier runs of the playbook taught (`buildLearnedSection`). */
  learned: string;
  /** The run is a trial: its kickoff says so (`TRIAL_KICKOFF_NOTE`). */
  trial: boolean;
}> {
  if (!input.playbookId) {
    return { contextSkill: null, guidance: "", learned: "", trial: false };
  }
  let contextSkill: string | null = null;
  let learned = "";
  try {
    contextSkill = await loadPlaybookContextSkill(input.playbookId);
  } catch (err) {
    // Logged because this query runs on EVERY playbook run: a persistent
    // failure would silently degrade every run otherwise.
    input.warn(
      { err, playbookId: input.playbookId },
      "context skill lookup failed (non-fatal)"
    );
  }
  try {
    learned = await loadPlaybookLearned(input.playbookId);
  } catch (err) {
    // Same rule as the context skill: logged, and the run goes on without it.
    input.warn(
      { err, playbookId: input.playbookId },
      "what earlier runs taught could not be read (non-fatal)"
    );
  }
  // A trial's drafts come from its OWN session's stamp, written by the
  // runner: never from the executor's input. An unreadable session renders
  // no rules and says so: a trial must never quietly render the current
  // versions (the lab would compare the current text with itself).
  // The same read gives the run's subject, which `subject:` refs resolve on.
  let trial: TrialSessionStamp | null = null;
  let subjectEntityId: string | null = input.subjectEntityId ?? null;
  let sessionUnread: string | null = null;
  if (input.sessionId) {
    try {
      const db = await getDb();
      const [row] = await db
        .select({
          metadata: focusSessions.metadata,
          subjectEntityId: focusSessions.subjectEntityId,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, input.sessionId))
        .limit(1);
      trial = trialStampOf(row?.metadata);
      subjectEntityId ??= row?.subjectEntityId ?? null;
    } catch (err) {
      sessionUnread = err instanceof Error ? err.message : String(err);
      input.warn(
        { err, sessionId: input.sessionId },
        "reading whether the run is a trial failed (the rules section says so)"
      );
    }
  }
  const guidance = sessionUnread
    ? {
        text: guidanceUnavailableText(
          `whether this run tries draft rules could not be read: ${sessionUnread}`
        ),
        snapshot: { status: "unavailable" as const, error: sessionUnread },
      }
    : await loadMethodGuidance(
        input.playbookId,
        input.userId,
        trial?.guidanceOverride,
        subjectEntityId
      );
  if (input.runId) {
    try {
      await recordRunGuidance(input.runId, guidance.snapshot);
    } catch (err) {
      input.warn(
        { err, runId: input.runId },
        "recording the run's guidance failed (non-fatal)"
      );
    }
  }
  return {
    contextSkill,
    guidance: guidance.text,
    learned,
    trial: trial !== null,
  };
}

/**
 * What the start found out about the subject when it stood past the first
 * stage (`START_STANDING_META_KEY`); null when there is nothing to say. Never
 * throws: a failed read is logged, and the run goes on without it.
 */
export async function loadStartStanding(
  sessionId: string | null | undefined,
  warn: (obj: Record<string, unknown>, msg: string) => void
): Promise<string | null> {
  if (!sessionId) return null;
  try {
    const db = await getDb();
    const [row] = await db
      .select({ metadata: focusSessions.metadata })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .limit(1);
    const say = (row?.metadata as Record<string, unknown> | null | undefined)?.[
      START_STANDING_META_KEY
    ];
    return typeof say === "string" && say ? say : null;
  } catch (err) {
    warn({ err, sessionId }, "where the subject stood could not be read");
    return null;
  }
}

/** The playbook-level learning section, read by id. THROWS on a failed read. */
export async function loadPlaybookLearned(playbookId: string): Promise<string> {
  const db = await getDb();
  const [row] = await db
    .select({ metadata: playbooks.metadata })
    .from(playbooks)
    .where(eq(playbooks.id, playbookId))
    .limit(1);
  return buildLearnedSection(row?.metadata);
}

/** What a binding door hands the agent: the method, or why it could not. */
export type BoundPlaybookMethod =
  | {
      status: "ok";
      playbookId: string;
      playbookName: string;
      /** The stage the session is in, or null (a follow names none by default). */
      stageKey: string | null;
      /** The rendered method; "" when the playbook declares none. */
      text: string;
      /** What of the method is NOT in `text`, and the call that reads it. */
      leftOut?: string;
    }
  | { status: "unavailable"; playbookId: string; error: string };

/**
 * The method of the playbook a session just bound, for the binding door's
 * reply. The bind already passed the playbook's access floor, so the row is
 * read by id. `stages` is the session's own snapshot when it has one (a
 * session started from the playbook); otherwise (a follow) the playbook's.
 * A failed read is `unavailable`, never an empty method.
 */
export async function loadBoundPlaybookMethod(input: {
  playbookId: string;
  stageKey: string | null;
  stages?: unknown;
  /** The reader: the guidance renders what THEY may read. */
  userId: string;
  /** The session's subject: what `subject:<relation>` refs resolve on. */
  subjectEntityId?: string | null;
  /** The session: what its start found out about the subject is said here. */
  sessionId?: string | null;
  /**
   * The pod bound it from facts and says so in one line (d01–d03): the main
   * text alone, without the sections that line stands for.
   */
  mainTextOnly?: boolean;
  /**
   * What the reply has left for `text` (as JSON). The main text takes what the
   * other parts leave; the reply cap would cut the END of the whole method,
   * which is the current stage. Absent: the main text's own maximum.
   */
  room?: number;
}): Promise<BoundPlaybookMethod> {
  try {
    const db = await getDb();
    const [playbook] = await db
      .select({
        name: playbooks.name,
        goalTemplate: playbooks.goalTemplate,
        params: playbooks.params,
        stages: playbooks.stages,
        metadata: playbooks.metadata,
      })
      .from(playbooks)
      .where(eq(playbooks.id, input.playbookId))
      .limit(1);
    if (!playbook) {
      return {
        status: "unavailable",
        playbookId: input.playbookId,
        error: "the bound playbook could not be read",
      };
    }
    const own = Array.isArray(input.stages) ? input.stages : [];
    const stages = (
      own.length > 0
        ? own
        : Array.isArray(playbook.stages)
          ? playbook.stages
          : []
    ) as PlaybookStage[];
    const [session] = input.sessionId
      ? await db
          .select({ metadata: focusSessions.metadata })
          .from(focusSessions)
          .where(eq(focusSessions.id, input.sessionId))
          .limit(1)
      : [];
    const metadata = (session?.metadata ?? {}) as Record<string, unknown>;
    const mainText = await renderMainText({
      playbook: {
        id: input.playbookId,
        goalTemplate: playbook.goalTemplate ?? "",
        params: playbook.params,
      },
      userId: input.userId,
      metadata,
      subjectEntityId: input.subjectEntityId,
    });
    // A launched run carries its prompt from birth, and the pod ends its
    // turns: there it asks (`settleStageEndAsk`).
    const { RUN_PROMPT_METADATA_KEY } = await import("./playbook-lifecycle.js");
    const asks =
      RUN_PROMPT_METADATA_KEY in metadata
        ? ""
        : await buildOwnAsksSection(
            // From the current step on: an earlier one's question is settled.
            stages.slice(
              Math.max(
                0,
                stages.findIndex((s) => s?.key === input.stageKey)
              )
            ),
            input.sessionId
          );
    const room = input.room ?? Infinity;
    /** The main text in what `others` leaves, and the questions after it. */
    const bodyBeside = (others: string) => {
      const main = buildMainTextSection(
        input.playbookId,
        playbook.name,
        mainText,
        room - sizeOf(others) - sizeOf(asks) - BETWEEN_PARTS
      );
      return {
        leftOut: main.leftOut,
        body: [main.text, asks].filter((t) => t.length > 0).join("\n\n"),
      };
    };
    if (input.mainTextOnly) {
      const main = bodyBeside("");
      return {
        status: "ok",
        playbookId: input.playbookId,
        playbookName: playbook.name,
        stageKey: input.stageKey,
        text: main.body,
        leftOut: [
          main.leftOut,
          `Only the main text is here. Its steps, criteria and rules: synap_list_playbooks { playbookId: "${input.playbookId}" }.`,
        ]
          .filter(Boolean)
          .join(" "),
      };
    }
    const stage = input.stageKey
      ? (stages.find((s) => s?.key === input.stageKey) ?? null)
      : null;
    const contextSkill = await loadPlaybookContextSkill(input.playbookId);
    const guidance = await loadMethodGuidance(
      input.playbookId,
      input.userId,
      undefined,
      input.subjectEntityId
    );
    const standing = await loadStartStanding(input.sessionId, (obj, msg) =>
      logger.warn(obj, msg)
    );
    const long = { howTo: contextSkill ?? "", rules: guidance.text };
    const render = (body: string) =>
      renderPlaybookMethod({
        contextSkill: long.howTo,
        guidance: long.rules,
        learned: buildLearnedSection(playbook.metadata),
        body,
        stage,
        standing,
      });
    let main = bodyBeside(render(""));
    // A how-to can fill a reply alone (20,000 characters), rules half of one:
    // they give way next, each saying so. The questions and the current stage
    // always stay whole.
    const notes: string[] = [];
    for (const [part, name] of [
      ["howTo", "how to run it"],
      ["rules", "its rules"],
    ] as const) {
      const over = sizeOf(render(main.body)) - room;
      const whole = long[part];
      if (over <= 0 || !whole) continue;
      const shown = startWithin(whole, sizeOf(whole) - over - LEFT_OUT_ROOM);
      const note = `${whole.length - shown.length} of ${whole.length} characters of ${name} left out: no room in this reply. The person can open the whole text on the playbook's page.`;
      notes.push(note);
      long[part] = `${shown ? `${shown}\n\n` : ""}[${note}]`;
      main = bodyBeside(render(""));
    }
    const leftOut = [main.leftOut, ...notes].filter(Boolean).join(" ");
    return {
      status: "ok",
      playbookId: input.playbookId,
      playbookName: playbook.name,
      stageKey: input.stageKey,
      ...(leftOut ? { leftOut } : {}),
      text: render(main.body),
    };
  } catch (err) {
    return {
      status: "unavailable",
      playbookId: input.playbookId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
