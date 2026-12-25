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
import type {
  CriterionPlaybook,
  CriterionPlaybooks,
} from "./goal-criterion-playbooks.js";
import type { TrackView } from "./tracks-service.js";

const logger = createLogger({ module: "goal-next-steps" });

/** Playbooks named for the next check, and for each later one. */
const NEXT_PLAYBOOKS = 3;
/** Records named beside the one in the call: the next step alone, a whole goal. */
const RECORDS_NEXT = 6;
const RECORDS_GOAL = 3;
const SAID_MAX = 90;
/**
 * When to start, when to only name: the words of `playbooks/start-rule.ts`
 * (#2755). Read from there once that is on main, before this merges.
 */
const START_RULE =
  "They clearly asked for that work: start it now. They asked a question or only mentioned something: name what fits and wait. A goal, or work that runs by itself: after their yes.";

export interface GoalStepCall {
  tool: "synap_start_session";
  arguments: Record<string, unknown>;
}

export interface GoalNextSteps {
  /** The next move, in words. */
  next: string;
  /** What starts it; a value in `<…>` is the caller's to fill. */
  call?: GoalStepCall;
  /** The records after the one in `call`: each takes its own session. */
  thenRecords?: string[];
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
   * `null` for a key that does not read playbooks: that is said.
   */
  playbooksOf:
    | ((
        goalId: string,
        criterionKey: string
      ) => Promise<Pick<CriterionPlaybooks, "playbooks" | "missing">>)
    | null;
  /**
   * The records of a kind or role in the goal's project, the open ones first
   * (`lifecycle.board`), or `null` for a key that does not read records.
   */
  recordsOf: ((goalId: string, kind: string) => Promise<GoalRecord[]>) | null;
}

/** A record a playbook can be started on. */
export interface GoalRecord {
  id: string;
  title: string;
  /** Its status, when that is a finished one. */
  ended: string | null;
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
  /** The records the caller's sessions of it in this goal are about. */
  worked: ReadonlySet<string | null>;
  /** The records it can still be started on; `null` = not asked, or none known. */
  records: GoalRecord[] | null;
}

/** What moves one check: what the caller can start, and what it cannot. */
interface Movers {
  start: Startable[];
  /** Named by the goal, and not for this caller to start: why. */
  persons: string[];
}

const recordSaid = (r: GoalRecord): string =>
  `${cut(r.title, 40)} (${r.id}${r.ended ? `, ${r.ended}` : ""})`;

/** The record a start names: the goal's own, else the next one, else its kind. */
function subjectOf(s: Startable): string | null {
  return (
    s.playbook.subjectId ??
    s.records?.[0]?.id ??
    (s.playbook.record ? `<id of one ${s.playbook.record.kind}>` : null)
  );
}

/**
 * `"Qualify a lead" (templateId …, subjectEntityId <id of one lead>)`; by name
 * alone once its ids were said.
 */
function named(s: Startable, saidIds: Set<string>): string {
  if (saidIds.has(s.playbook.id)) return `"${s.playbook.name}" (ids above)`;
  saidIds.add(s.playbook.id);
  const subject = subjectOf(s);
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
    const subject = subjectOf(start);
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
 * What moves a check. The order is the template's; the first one not worked in
 * this goal leads. One already begun goes before it while a record waits for
 * it: five leads are one step, not one lead and then the next playbook. Once
 * every one was worked, the last leads again.
 */
async function moversOf(
  goalId: string,
  criterionKey: string,
  reader: GoalStepsReader
): Promise<Movers> {
  const read = reader.playbooksOf
    ? await reader.playbooksOf(goalId, criterionKey)
    : { playbooks: [], missing: [] };
  const usable = (p: CriterionPlaybook) =>
    p.blocked === null || (p.blocked === "record" && !!p.record);
  const own = read.playbooks.filter((p) => p.why !== "suggested");
  const persons = [
    ...read.missing.map((m) =>
      m.space
        ? `"${m.name}" is archived in the space "${m.space}"`
        : m.install
          ? `"${m.name}" comes with the space "${m.install}", which they can install`
          : `"${m.name}" is not here for you`
    ),
    ...own
      .filter((p) => !usable(p))
      .map((p) => `"${p.name}" is not yours to start`),
  ];
  // A playbook only the matcher found is a guess: it stands alone, never
  // beside, or in place of, what the goal itself names.
  const offered =
    own.length + persons.length > 0
      ? own.filter(usable)
      : read.playbooks.filter(usable).slice(0, 1);
  if (offered.length === 0) return { start: [], persons };
  const ids = offered.map((p) => p.id);
  const db = await getDb();
  const [rows, ran] = await Promise.all([
    scopedDb(
      AccessContext.agent({
        userId: reader.userId,
        agentUserId: reader.agentUserId ?? undefined,
      })
    ).findMany<Playbook>(playbooks, { where: inArray(playbooks.id, ids) }),
    db
      .select({
        playbookId: focusSessions.playbookId,
        subjectId: focusSessions.subjectEntityId,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.trackId, goalId),
          eq(focusSessions.userId, reader.userId),
          inArray(focusSessions.playbookId, ids),
          inArray(focusSessions.status, [...OPEN_SESSION_STATUSES, "closed"])
        )
      ),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const all = (
    await Promise.all(
      offered.map(async (playbook): Promise<Startable[]> => {
        const row = byId.get(playbook.id);
        if (!row) return [];
        const worked = new Set(
          ran
            .filter((r) => r.playbookId === playbook.id)
            .map((r) => r.subjectId)
        );
        const kind = playbook.record?.kind;
        const records =
          kind && reader.recordsOf
            ? (await reader.recordsOf(goalId, kind)).filter(
                (r) => !worked.has(r.id)
              )
            : null;
        return [{ playbook, row, worked, records }];
      })
    )
  ).flat();
  const lead =
    all.find(begunWithRecords) ??
    all.find((s) => s.worked.size === 0) ??
    all.at(-1);
  return {
    start: lead ? [lead, ...all.filter((s) => s !== lead)] : [],
    persons,
  };
}

/** Begun in this goal, and an open record still waits for it. */
const begunWithRecords = (s: Startable): boolean =>
  s.worked.size > 0 && !!s.records?.some((r) => !r.ended);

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
  type Row = (typeof rows)[number];

  const movers = new Map<Row, Movers>();
  const read = async (r: Row) => {
    movers.set(r, await moversOf(goal.id, r.c.key, reader));
  };
  /**
   * Can this caller start work on it? A check a session works on is taken,
   * unless its playbook goes record by record and one still waits.
   */
  const canStart = (r: Row): boolean => {
    const m = movers.get(r);
    if (r.person || !m) return false;
    if (r.move.kind === "working") return m.start.some(begunWithRecords);
    return (
      r.move.kind === "start" && (m.start.length > 0 || m.persons.length === 0)
    );
  };
  const mayMove = open.filter(
    (r) => r.move.kind === "start" || r.move.kind === "working"
  );
  if (opts.nextOnly) {
    // Only as far as the first one: a session's reply is read often.
    for (const r of mayMove) {
      if (r.person) continue;
      await read(r);
      if (canStart(r)) break;
    }
  } else {
    await Promise.all(mayMove.map(read));
  }
  const lead = open.find(canStart) ?? null;

  // A playbook's ids are said once, where it is first named.
  const saidIds = new Set<string>();
  const status = (r: Row): string => {
    if (r.move.kind === "working") {
      const s = r.move.session;
      return s
        ? `session "${cut(s.title, 50)}" (${s.sessionId}) works on it`
        : "someone works on it";
    }
    if (r.move.kind !== "start") return "claimed, waits for the goal's judge";
    if (r.person) return "a person proves this, not you";
    const m = movers.get(r);
    if (m && m.start.length === 0 && m.persons.length > 0) {
      return `a person does this: ${m.persons.join(", ")}`;
    }
    return standing(r.c);
  };
  const laterLine = (r: Row): string => {
    const line = `${said(r.c)}: ${status(r)}.`;
    if (r.move.kind !== "start") return line;
    const by = movers.get(r)?.start[0];
    if (by)
      return `${line} ${r.person ? "Its work" : "By"}: ${named(by, saidIds)}.`;
    return r.person || movers.get(r)?.persons.length
      ? line
      : `${line} No playbook.`;
  };

  if (!lead) {
    return {
      next: `No check waits for a new start by you.${opts.nextOnly ? ` ${open.map((r) => `${r.c.key}: ${status(r)}.`).join(" ")}` : ""}`,
      ...(opts.nextOnly ? {} : { later: open.map(laterLine) }),
    };
  }
  // The next check first, then the others.
  const { start, persons } = movers.get(lead)!;
  const [first, ...others] = start.slice(0, NEXT_PLAYBOOKS);
  const head = `NEXT MOVE for ${said(lead.c)}, ${standing(lead.c)}:`;
  if (first) saidIds.add(first.playbook.id);
  const orElse = others.map((s) => named(s, saidIds));
  const later = opts.nextOnly
    ? []
    : open.filter((r) => r !== lead).map(laterLine);
  const rest = later.length > 0 ? { later } : {};
  if (!first) {
    return {
      next: `${head} ${reader.playbooksOf ? "no playbook is offered for it" : "this key cannot see playbooks, so whether one moves it is unknown"}; work it in a session. ${START_RULE}`,
      call: callOf(goal.id, lead.c.key, null),
      ...rest,
    };
  }
  const waiting = (first.records ?? []).filter(
    (r) => !r.ended || r === first.records![0]
  );
  const [record, ...more] = waiting;
  const shown = more.slice(0, opts.nextOnly ? RECORDS_NEXT : RECORDS_GOAL);
  const thenRecords = [
    ...shown.map(recordSaid),
    ...(more.length > shown.length
      ? [`${more.length - shown.length} more`]
      : []),
  ];
  const guess =
    first.playbook.why === "suggested"
      ? " (its words match; check it fits)"
      : "";
  // Said, because an AI that adds `launch` leaves a draft nobody works, and
  // one lead done is not the check (measured 25 Dec 2026).
  const how =
    first.row.executor === "generate"
      ? "It runs by itself."
      : `Without \`launch\`: YOU do the work, by the \`method\` its reply gives, then \`complete_session\`.${thenRecords.length > 0 ? " Then one session for each of `thenRecords`; do not do them by hand." : ""}`;
  return {
    next: `${head} the playbook "${first.playbook.name}"${guess}${record ? ` on ${cut(record.title, 40)}${record.ended ? ` (${record.ended})` : ""}` : ""}. ${how}${orElse.length > 0 ? " Its result is already in the pod: the next in `orElse`." : ""}${persons.length > 0 ? ` A person's: ${persons.join(", ")}.` : ""} ${START_RULE}`,
    call: callOf(goal.id, lead.c.key, first),
    ...(thenRecords.length > 0 ? { thenRecords } : {}),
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
    ...(steps.thenRecords
      ? [`thenRecords: ${steps.thenRecords.join("; ")}.`]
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
