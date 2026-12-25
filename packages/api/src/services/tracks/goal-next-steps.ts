/**
 * THE NEXT STEP OF A GOAL, SAID TO AN AI: for each check not proven yet, what
 * is true now, the playbook that moves it and the call that starts it. A
 * person sees the same on the goal page (Start under each check).
 *
 * Why: measured 25 Dec 2026, an AI that worked in a goal started from a
 * template was told only the checks. It wrote drafts by hand, started none of
 * the playbooks the template names, and proved nothing.
 *
 * Nothing is derived here a second time: the marks are the goal view's
 * (`TrackView.criteria`), the move of a check is `criterionMove`, and its
 * playbooks are `readCriterionPlaybooks`' (passed in through its one door), on
 * the caller's own floor. Words only: a start is `synap_start_session`, with
 * its own checks and approval. A check a person proves is never the next move.
 */
import {
  and,
  eq,
  focusSessions,
  getDb,
  inArray,
  playbooks,
} from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { criterionMove } from "@synap-core/types/goal";
import {
  trackStatusCategory,
  type GoalCriterionView,
} from "@synap-core/types/units";
import { collectPlaybookCriteria, readPlaybookParams } from "@synap/playbooks";
import { AccessContext, scopedDb } from "../../access/index.js";
import type { CriterionPlaybook } from "./goal-criterion-playbooks.js";
import type { TrackView } from "./tracks-service.js";

const logger = createLogger({ module: "goal-next-steps" });

/** Playbooks named for the next check, and for each later one. */
const NEXT_PLAYBOOKS = 3;
const LATER_PLAYBOOKS = 1;
const SAID_MAX = 90;

export interface GoalStepCall {
  tool: "synap_start_session";
  arguments: Record<string, unknown>;
}

export interface GoalNextSteps {
  /** The next move, in words. */
  next: string;
  /** What starts it; a value in `<…>` is the caller's to fill. */
  call?: GoalStepCall;
  /** The next check's other playbooks: change these in `call`. */
  orElse?: string[];
  /** The other checks not proven yet, in the goal's order. */
  later?: string[];
}

/** What this file reads of a goal. */
export type GoalOfSteps = Pick<TrackView, "id" | "status" | "criteria">;

export interface GoalStepsReader {
  userId: string;
  agentUserId?: string | null;
  /**
   * The one read of a check's playbooks (`tracks.criterionPlaybooks`), or
   * `null` for a key that does not read playbooks: none is then named.
   */
  playbooksOf:
    | ((
        goalId: string,
        criterionKey: string
      ) => Promise<readonly CriterionPlaybook[]>)
    | null;
}

function cut(text: string, max = SAID_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** What is true now of a check nobody works on. */
function standing(c: GoalCriterionView): string {
  if (
    c.acceptanceState === "changes_asked" ||
    c.acceptanceState === "rejected"
  ) {
    const note = c.acceptance?.note?.trim();
    return `its judge sent it back${note ? ` ("${cut(note)}")` : ""}`;
  }
  if (c.currentValue) return `now ${cut(c.currentValue)}`;
  return c.mark === "not_started" ? "nobody on it" : "worked on, not proven";
}

/** A start needs these beside the playbook's id. */
interface Startable {
  playbook: CriterionPlaybook;
  row: Pick<Playbook, "executor" | "criteria" | "stages" | "params">;
  /** The caller already has a session of it in this goal. */
  ranHere: boolean;
}

/** The record a start names: the goal's own, or one of the kind it works on. */
function subjectOf(p: CriterionPlaybook): string | null {
  return p.subjectId ?? (p.record ? `<id of one ${p.record.kind}>` : null);
}

/**
 * `"Qualify a lead" (templateId …, subjectEntityId <id of one lead>)`; by name
 * alone once its ids were said.
 */
function named(s: Startable, saidIds: Set<string>): string {
  if (saidIds.has(s.playbook.id)) return `"${s.playbook.name}" (ids above)`;
  saidIds.add(s.playbook.id);
  const subject = subjectOf(s.playbook);
  return `"${s.playbook.name}" (templateId ${s.playbook.id}${subject ? `, subjectEntityId ${subject}` : ""})`;
}

function callOf(
  goalId: string,
  criterionKey: string,
  start: Startable | null
): GoalStepCall {
  const args: Record<string, unknown> = {
    trackId: goalId,
    goalCriterionKeys: [criterionKey],
  };
  // `generate` is one model call: it runs, nobody works it.
  const runs = start?.row.executor === "generate";
  if (start) {
    args.templateId = start.playbook.id;
    const subject = subjectOf(start.playbook);
    if (subject) args.subjectEntityId = subject;
    const asked = readPlaybookParams(start.row.params).filter(
      (p) => p.required && p.default === undefined && !p.from
    );
    if (asked.length > 0) {
      args.params = Object.fromEntries(
        asked.map((p) => [p.name, `<${cut(p.label ?? p.name, 60)}>`])
      );
    }
  }
  if (runs) {
    args.launch = true;
  } else {
    args.goal = "<its outcome, one sentence>";
    // A start that declares nothing, by a playbook that declares nothing, is
    // refused (NO_CRITERIA): the goal's own check does not count.
    if (!start || collectPlaybookCriteria(start.row).length === 0) {
      args.criteria = [
        {
          key: "done",
          statement: "<what is true when it is done>",
          check: { kind: "judge" },
        },
      ];
    }
  }
  return { tool: "synap_start_session", arguments: args };
}

/**
 * The playbooks of a check that can start, in the pod's order, from where the
 * caller's own work in this goal stands.
 */
async function startablesOf(
  goalId: string,
  offered: readonly CriterionPlaybook[],
  reader: GoalStepsReader
): Promise<Startable[]> {
  const open = offered.filter(
    (p) => p.blocked === null || (p.blocked === "record" && p.record)
  );
  // A playbook only the matcher found is a guess: it stands alone, never
  // beside what the goal itself names.
  const own = open.filter((p) => p.why !== "suggested");
  const usable = own.length > 0 ? own : open.slice(0, 1);
  if (usable.length === 0) return [];
  const ids = usable.map((p) => p.id);
  const db = await getDb();
  const [rows, ran] = await Promise.all([
    scopedDb(
      AccessContext.agent({
        userId: reader.userId,
        agentUserId: reader.agentUserId ?? undefined,
      })
    ).findMany<Playbook>(playbooks, { where: inArray(playbooks.id, ids) }),
    db
      .select({ playbookId: focusSessions.playbookId })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.trackId, goalId),
          eq(focusSessions.userId, reader.userId),
          inArray(focusSessions.playbookId, ids),
          inArray(focusSessions.status, [...OPEN_SESSION_STATUSES, "closed"])
        )
      )
      .groupBy(focusSessions.playbookId),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const here = new Set(ran.map((r) => r.playbookId));
  const all = usable.flatMap((playbook) => {
    const row = byId.get(playbook.id);
    return row ? [{ playbook, row, ranHere: here.has(playbook.id) }] : [];
  });
  // The one after the last worked here leads, or that one again (another
  // record). An earlier one nobody ran was passed over: it goes last.
  const last = all.map((s) => s.ranHere).lastIndexOf(true);
  const from = Math.max(0, Math.min(last + 1, all.length - 1));
  return [...all.slice(from), ...all.slice(0, from).reverse()];
}

/**
 * The next steps of an open goal for the AI that reads it. `undefined` when
 * there is nothing to say: the goal is not active, has no checks, or each is
 * met. A failed read says so, never "nothing to do", and never fails the reply
 * it rides on.
 *
 *   `ownSessionId`  the caller's own session: while it follows no playbook it is
 *                   not "someone on it" for a check it carries;
 *   `nextOnly`      the next check alone, with its words.
 */
export async function readGoalNextSteps(
  goal: GoalOfSteps,
  reader: GoalStepsReader,
  opts: { ownSessionId?: string; nextOnly?: boolean } = {}
): Promise<GoalNextSteps | undefined> {
  if (trackStatusCategory(goal.status) !== "active") return undefined;
  if (goal.criteria.length === 0) return undefined;
  try {
    return await stepsOf(goal, reader, opts);
  } catch (err) {
    logger.warn({ err, goalId: goal.id }, "a goal's next step was NOT read");
    return {
      next: "This goal's next step could not be read. Read the goal again: synap_list_tracks with its trackId.",
    };
  }
}

async function stepsOf(
  goal: GoalOfSteps,
  reader: GoalStepsReader,
  opts: { ownSessionId?: string; nextOnly?: boolean }
): Promise<GoalNextSteps | undefined> {
  const said = (c: GoalCriterionView) =>
    opts.nextOnly ? `${c.key} ("${cut(c.statement)}")` : c.key;
  const rows = goal.criteria.map((c) => {
    const others = c.servedBy?.filter((s) => s.sessionId !== opts.ownSessionId);
    const onlyOwn = !!c.servedBy?.length && others?.length === 0;
    const mark = onlyOwn && c.mark === "under_way" ? "not_met" : c.mark;
    return {
      c,
      person: c.check.kind === "human",
      move: criterionMove({
        mark: { state: mark ?? "unmeasured" },
        // Accepting is a person's: an AI is told it waits.
        judgeable: false,
        servedBy: others ?? null,
      }),
    };
  });
  if (rows.some((r) => r.c.mark === null)) {
    throw new Error("the goal's marks were not read");
  }
  const open = rows.filter((r) => r.move.kind !== "none");
  if (open.length === 0) return undefined;
  const lead = open.find((r) => r.move.kind === "start" && !r.person) ?? null;

  const startables = new Map<string, Startable[]>();
  await Promise.all(
    open
      .filter((r) => r.move.kind === "start" && (!opts.nextOnly || r === lead))
      .map(async ({ c }) => {
        const offered = reader.playbooksOf
          ? await reader.playbooksOf(goal.id, c.key)
          : [];
        startables.set(c.key, await startablesOf(goal.id, offered, reader));
      })
  );

  // A playbook's ids are said once, where it is first named.
  const saidIds = new Set<string>();
  const waits = (r: (typeof rows)[number]): string => {
    if (r.move.kind === "working") {
      const s = r.move.session;
      return s
        ? `session "${cut(s.title, 50)}" (${s.sessionId}) works on it`
        : "someone works on it";
    }
    return "claimed, waits for the goal's judge";
  };
  const laterLine = (r: (typeof rows)[number]): string => {
    if (r.move.kind !== "start") return `${said(r.c)}: ${waits(r)}.`;
    const by = (startables.get(r.c.key) ?? []).slice(0, LATER_PLAYBOOKS);
    const work = by.map((s) => named(s, saidIds)).join(", ");
    if (r.person) {
      return `${said(r.c)}: a person proves this, not you.${work ? ` Its work: ${work}.` : ""}`;
    }
    return `${said(r.c)}: ${standing(r.c)}. ${work ? `Start ${work}` : "No playbook: start a session"}.`;
  };
  // The next check first, then the others.
  const [first, ...others] = lead
    ? (startables.get(lead.c.key) ?? []).slice(0, NEXT_PLAYBOOKS)
    : [];
  if (first) saidIds.add(first.playbook.id);
  const orElse = others.map((s) => named(s, saidIds));
  const later = opts.nextOnly
    ? []
    : open.filter((r) => r !== lead).map(laterLine);
  const rest = later.length > 0 ? { later } : {};

  if (!lead) {
    const why = opts.nextOnly
      ? ` ${open
          .map((r) =>
            r.person && r.move.kind === "start"
              ? `${r.c.key}: a person proves this.`
              : `${r.c.key}: ${waits(r)}.`
          )
          .join(" ")}`
      : "";
    return {
      next: `No check waits for a new start by you.${why}`,
      ...rest,
    };
  }
  const head = `NEXT MOVE for ${said(lead.c)}, ${standing(lead.c)}:`;
  if (!first) {
    return {
      next: `${head} no playbook is offered for it, so start a session.`,
      call: callOf(goal.id, lead.c.key, null),
      ...rest,
    };
  }
  const again = first.ranHere ? " again, on what is still missing" : "";
  const guess =
    first.playbook.why === "suggested"
      ? " (its words match; check it fits)"
      : "";
  // Said, because an AI that adds `launch` leaves a draft nobody works
  // (measured 25 Dec 2026: four runs started, none worked).
  const how =
    first.row.executor === "generate"
      ? "It runs by itself."
      : "Send `call` without `launch`: YOU do the work, one session per record, by the `method` its reply gives, then `complete_session`.";
  return {
    next: `${head} start the playbook "${first.playbook.name}"${again}${guess}. ${how}${orElse.length > 0 ? " Its result is already in the pod? Take the next in `orElse`." : ""}`,
    call: callOf(goal.id, lead.c.key, first),
    ...(orElse.length > 0 ? { orElse } : {}),
    ...rest,
  };
}

/** The same next step as ONE line of a session's `workLoop`. */
export function goalNextLine(steps: GoalNextSteps): string {
  return [
    `This session's goal. ${steps.next}`,
    ...(steps.call
      ? [`Call ${steps.call.tool} ${JSON.stringify(steps.call.arguments)}.`]
      : []),
    ...(steps.orElse ? [`orElse: ${steps.orElse.join("; ")}.`] : []),
  ].join(" ");
}

/** What a goal that waits for a yes tells the AI that asked for it. */
export function proposedGoalLine(pendingTrackId: string | undefined): string {
  return pendingTrackId
    ? `The goal opens when the person says yes. Then call synap_list_tracks with trackId ${pendingTrackId}: its \`nextSteps\` names the playbook to start. Start nothing in it before.`
    : "The goal opens when the person says yes. Then read it with synap_list_tracks: its `nextSteps` names the playbook to start. Start nothing in it before.";
}
