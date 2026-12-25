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
  readPlaybookLessons,
  readPlaybookParams,
  readStageLessons,
  readWhatWorked,
  type PlaybookStage,
  type SlotAsk,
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
/** Room for it beside the rest of a start's reply (`REPLY_CAP_CHARS`). */
export const PLAYBOOK_MAIN_TEXT_MAX = 6_000;

/**
 * The playbook's main text (`goalTemplate`, rendered), for an agent that came
 * with a goal of its own. Longer than its room, it says how much is left out
 * and the exact call that reads all of it: never cut in silence. "" when the
 * playbook has none, or it only repeats its name.
 */
export function buildMainTextSection(
  playbookId: string,
  playbookName: string,
  text: string
): { text: string; leftOut?: string } {
  const whole = text.slice(0, 0);
  if (!whole || whole === playbookName.trim()) return { text: "" };
  const head = `${PLAYBOOK_MAIN_TEXT_HEADING}\nYour session's goal says what you are asked for; this says how it is done here. Where the two differ on a rule or on who decides, follow this and say so.`;
  if (whole.length <= PLAYBOOK_MAIN_TEXT_MAX)
    return { text: `${head}\n\n${whole}` };
  const room = whole.slice(0, PLAYBOOK_MAIN_TEXT_MAX);
  const at = Math.max(room.lastIndexOf("\n"), room.lastIndexOf(". ") + 1);
  const shown = room
    .slice(0, at > PLAYBOOK_MAIN_TEXT_MAX / 2 ? at : room.length)
    .trimEnd();
  const leftOut = `${whole.length - shown.length} of ${whole.length} characters of the main text left out. Read the rest before you begin: synap_list_playbooks { playbookId: "${playbookId}" }, field goalTemplate.`;
  return { text: `${head}\n\n${shown}\n\n[${leftOut}]`, leftOut };
}

/** The heading of the steps' questions, for an agent whose turns the pod does not end. */
export const PLAYBOOK_ASKS_HEADING = "## What you ask the person yourself";

/**
 * A step can declare a question to the person (`endAsk`). The pod raises it
 * only for a run whose turns it ends (`settleStageEndAsk`); a main text written
 * for such a run says "stop there: the pod asks". Nobody asks for an agent that
 * started the playbook itself, so it is told to. "" when no step has one.
 */
export function buildOwnAsksSection(stages: readonly PlaybookStage[]): string {
  const asks = stages.flatMap((stage) => {
    const parsed = stageEndAskSchema.safeParse(stage?.endAsk);
    if (!parsed.success) return [];
    const { label, why, ask } = parsed.data;
    const said = askPromptOf(ask as SlotAsk);
    const options =
      ask.mode === "choose" && ask.options?.length
        ? ` Options: ${ask.options.map((o) => o.label).join(" / ")}.`
        : "";
    return [
      `- When "${stage.name}" is done: ${label}.${why ? ` ${why}` : ""}${said ? ` ${said}` : ""}${options}`,
    ];
  });
  if (asks.length === 0) return "";
  return [
    PLAYBOOK_ASKS_HEADING,
    "In this session the pod does not ask these by itself, also where the text above says it does. Ask the person yourself, each once, then wait for the answer:",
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
    if (values[p.name] === undefined || values[p.name] === null)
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
    const main = buildMainTextSection(
      input.playbookId,
      playbook.name,
      await renderMainText({
        playbook: {
          id: input.playbookId,
          goalTemplate: playbook.goalTemplate ?? "",
          params: playbook.params,
        },
        userId: input.userId,
        metadata,
        subjectEntityId: input.subjectEntityId,
      })
    );
    // A launched run carries its prompt from birth, and the pod ends its
    // turns: there it asks (`settleStageEndAsk`).
    const { RUN_PROMPT_METADATA_KEY } = await import("./playbook-lifecycle.js");
    const podAsks = RUN_PROMPT_METADATA_KEY in metadata;
    const body = [main.text, podAsks ? "" : buildOwnAsksSection(stages)]
      .filter((s) => s.length > 0)
      .join("\n\n");
    if (input.mainTextOnly) {
      return {
        status: "ok",
        playbookId: input.playbookId,
        playbookName: playbook.name,
        stageKey: input.stageKey,
        text: body,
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
    return {
      status: "ok",
      playbookId: input.playbookId,
      playbookName: playbook.name,
      stageKey: input.stageKey,
      ...(main.leftOut ? { leftOut: main.leftOut } : {}),
      text: renderPlaybookMethod({
        contextSkill,
        guidance: guidance.text,
        learned: buildLearnedSection(playbook.metadata),
        body,
        stage,
        standing: await loadStartStanding(input.sessionId, (obj, msg) =>
          logger.warn(obj, msg)
        ),
      }),
    };
  } catch (err) {
    return {
      status: "unavailable",
      playbookId: input.playbookId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
