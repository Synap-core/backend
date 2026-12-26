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
import { startAnswers } from "../playbooks/fill-run-params.js";
import { START_RULE } from "../playbooks/start-rule.js";
import {
  and,
  asc,
  desc,
  eq,
  focusSessions,
  getDb,
  gte,
  inArray,
  playbooks,
} from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  OPEN_SESSION_STATUSES,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import { criterionMove } from "@synap-core/types/goal";
import {
  operationWeekStart,
  trackStatusCategory,
  type GoalCriterionView,
} from "@synap-core/types/units";
import {
  collectPlaybookCriteria,
  fillParamsFromSubject,
  readPlaybookParams,
} from "@synap/playbooks";
import { AccessContext, scopedDb } from "../../access/index.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { closedNotDoneRecordedSql } from "../focus-sessions/session-closed-as.js";
import { recordFirstWords } from "../focus-sessions/param-slots.js";
import type {
  CriterionPlaybook,
  CriterionPlaybooks,
} from "./goal-criterion-playbooks.js";
import {
  readClosedRuns,
  standOfRecord,
  type RecordStand,
} from "./goal-record-runs.js";
import type { TrackView } from "./tracks-service.js";

const logger = createLogger({ module: "goal-next-steps" });

/** Playbooks named for the next check, and for each later one. */
const NEXT_PLAYBOOKS = 3;
/** Records named beside the one in the call: the next step alone, a whole goal. */
const RECORDS_NEXT = 6;
const RECORDS_GOAL = 3;
/** More open records than this: how many to do is the person's to say. */
const RECORDS_ASK_ABOVE = 10;
/** The caller's open sessions named, the longest open first. */
const OPEN_SESSIONS = 6;
const SAID_MAX = 90;

/**
 * A record that exists is never offered as a start: in three trial runs an AI
 * opened a sale on the project's only open deal, which was not the goal's
 * offer, because the call carried its id (25 Dec 2026).
 */
const CHECK_BELONGS =
  "`records` exist in the project; nobody said they are part of this goal. Check that each fits it before you start on it, and leave out one that does not; if none fits, say so and go on. They are what a run can start on, not all there are: never tell the person that they are.";

export interface GoalStepCall {
  tool: "synap_start_session";
  arguments: Record<string, unknown>;
}

export interface GoalNextSteps {
  /** The next move, in words. */
  next: string;
  /** What starts it; a value in `<…>` is the caller's to fill. */
  call?: GoalStepCall;
  /** What exists in the project for it, not said to be this goal's. */
  records?: string[];
  /** The next check's other playbooks: change these in `call`. */
  orElse?: string[];
  /** The caller's own open sessions in this goal, and who each waits for. */
  openSessions?: string[];
  /** The other checks not proven yet, in the goal's order. */
  later?: string[];
}

/** What this file reads of a goal. */
export type GoalOfSteps = Pick<
  TrackView,
  "id" | "projectId" | "status" | "criteria" | "workKind"
>;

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
  recordsOf: ((goalId: string, kind: string) => Promise<GoalRecords>) | null;
}

export interface GoalRecords {
  /** How many are open, listed below or not. */
  open: number;
  /** The open ones first; not all of them in a large set. */
  records: GoalRecord[];
  /** The kind cannot be listed: none here does not mean none exists. */
  unknown?: true;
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
  /** The caller has a session of it in this goal, open or closed. */
  ran: boolean;
  /** `null` = it takes no record, or none could be asked for. */
  records: {
    /** The ones no session of the caller's took yet, the open ones first. */
    free: GoalRecord[];
    /** Open records no session took yet, listed or not. */
    left: number;
    done: number;
    /** Taken by a session that is still open. */
    underWay: number;
    /** None of its kind in the project, as far as the caller can see. */
    none: boolean;
    /** An AI's run on it closed as not done, once: offered again, last. */
    again: Array<GoalRecord & { reason: string }>;
    /** Closed without being done, and not to be started again: why, in words. */
    kept: string[];
    /** How many closed without being done, named above or not. */
    notDone: number;
  } | null;
  /**
   * The project has no record it could start on, and the start's own rule
   * (`startAnswers`) refuses one without: a record comes first. `false` with
   * no record: it starts without one.
   */
  needsRecord: boolean;
}

/** What moves one check: what the caller can start, and what it cannot. */
interface Movers {
  start: Startable[];
  /** Named by the goal, and not for this caller to start: why. */
  persons: string[];
  /** Every playbook had its turn: what is left is not another start. */
  spent: boolean;
  /** The records closed without being done that no start is offered for. */
  kept: string[];
}

/** `generate` is one model call: it runs, nobody works it. */
const runsItself = (s: Startable): boolean => s.row.executor === "generate";

const recordSaid = (r: GoalRecord): string =>
  `${cut(r.title, 40)} (${r.id}${r.ended ? `, ${r.ended}` : ""})`;

/** Why a record is not offered again, in words; `null` = nothing to say. */
function keptSaid(r: GoalRecord, stand: RecordStand): string | null {
  const why =
    stand.state === "waits"
      ? `its run waits for ${stand.for}`
      : stand.state === "left_open"
        ? `its run was closed with ${stand.checks} required ${stand.checks === 1 ? "check" : "checks"} open`
        : stand.state === "ask"
          ? stand.reason === null
            ? "its run was closed without being done"
            : `two runs on it were closed without being done, the last one saying "${cut(stand.reason)}": ask the person`
          : null;
  return why && `${recordSaid(r)}: ${why}`;
}

/** Nothing of its kind is in the project, open or finished. */
const noRecord = (s: Startable): boolean =>
  !s.playbook.subjectId && !!s.records && s.records.none && !!s.playbook.record;

/** The record a start names: the goal's own, else its kind for the caller to fill. */
function subjectOf(s: Startable): string | null {
  if (s.playbook.subjectId) return s.playbook.subjectId;
  const kind = s.playbook.record?.kind;
  if (!kind) return null;
  if (!noRecord(s)) return `<id of one ${kind}>`;
  return s.needsRecord ? `<id of the ${kind} you made first>` : null;
}

/** What to do first when a start would be refused for want of a record. */
function recordFirst(s: Startable, projectId: string): string {
  if (!noRecord(s) || !s.needsRecord) return "";
  const record = s.playbook.record!;
  return ` FIRST: you see no ${record.kind} in this project, and this playbook starts on one. ${recordFirstWords({ ...record, projectId })}`;
}

/**
 * `"Qualify a lead" (templateId …, subjectEntityId <id of one lead>)`; by name
 * alone once its ids were said.
 */
function named(s: Startable, saidIds: Set<string>): string {
  if (saidIds.has(s.playbook.id)) return `"${s.playbook.name}" (ids above)`;
  saidIds.add(s.playbook.id);
  const subject = subjectOf(s);
  const first =
    noRecord(s) && s.needsRecord
      ? `; no ${s.playbook.record!.kind} here yet`
      : "";
  return `"${s.playbook.name}" (templateId ${s.playbook.id}${subject ? `, subjectEntityId ${subject}` : ""}${first})`;
}

function callOf(
  goalId: string,
  criterionKeys: string[],
  start: Startable | null
): GoalStepCall {
  const args: Record<string, unknown> = {
    trackId: goalId,
    goalCriterionKeys: criterionKeys,
  };
  const runs = !!start && runsItself(start);
  if (start) {
    args.templateId = start.playbook.id;
    const subject = subjectOf(start);
    const kind = start.playbook.record?.kind;
    if (subject) args.subjectEntityId = subject;
    const declared = readPlaybookParams(start.row.params);
    const asked = declared.filter(
      (p) => p.required && p.default === undefined && !p.from
    );
    // The answers the start itself takes from the record.
    const ofRecord = fillParamsFromSubject(
      declared,
      undefined,
      subject ? { id: subject, title: null, kinds: kind ? [kind] : [] } : null
    ).values;
    if (asked.length > 0) {
      args.params = Object.fromEntries(
        // The param that IS the record ("lead" of a lead's playbook) takes its
        // id: left to fill, two AIs wrote the lead's name and were refused.
        asked.map((p) => [
          p.name,
          ofRecord[p.name] ?? `<${cut(p.label ?? p.name, 60)}>`,
        ])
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
 * it: five leads are one step, not one lead and then the next playbook.
 *
 * It ENDS: a playbook has had its turn once it ran and no open record is left
 * for it. So has one that never ran here and whose records are all finished,
 * when a later one can go on from them: the positioning is approved, so the
 * leads come next (measured 25 Dec 2026: two AIs were sent to write it again,
 * and one moved it back to draft). With each one's turn over, none is started.
 */
async function moversOf(
  goal: GoalOfSteps,
  criterionKey: string,
  reader: GoalStepsReader
): Promise<Movers> {
  const read = reader.playbooksOf
    ? await reader.playbooksOf(goal.id, criterionKey)
    : { playbooks: [], missing: [] };
  const usable = (p: CriterionPlaybook) =>
    p.blocked === null || (p.blocked === "record" && !!p.record);
  // The goal's own playbook moves only the checks no other is named for.
  const own = read.playbooks.filter((p) => p.moves.includes(criterionKey));
  // Named only where a person can act on it. One this caller may not start, or
  // that is here and not theirs to see, is said to exist, never by its name.
  const where = read.missing.flatMap((m) =>
    m.space
      ? [`"${m.name}" is archived in the space "${m.space}"`]
      : m.install
        ? [
            `"${m.name}" comes with the space "${m.install}", which they can install`,
          ]
        : []
  );
  const unnamed =
    read.missing.length - where.length + own.filter((p) => !usable(p)).length;
  const persons = [
    ...where,
    ...(unnamed > 0
      ? [
          `${unnamed === 1 ? "a playbook" : `${unnamed} playbooks`} you may not start`,
        ]
      : []),
  ];
  // A playbook only the matcher found is a guess: it stands alone, never
  // beside, or in place of, what the goal itself names.
  const offered =
    own.length + persons.length > 0
      ? own.filter(usable)
      : read.playbooks
          .filter((p) => p.why === "suggested" && usable(p))
          .slice(0, 1);
  if (offered.length === 0)
    return { start: [], persons, spent: false, kept: [] };
  const ids = offered.map((p) => p.id);
  const db = await getDb();
  const [rows, ran] = await Promise.all([
    scopedDb(
      AccessContext.agent({
        userId: reader.userId,
        agentUserId: reader.agentUserId ?? undefined,
      })
    ).findMany<Playbook>(playbooks, { where: inArray(playbooks.id, ids) }),
    // SESSION-KIND-LENS-EXEMPT: folded into which record had its turn (id, playbook, record, status), never a session row; any run of the goal took its turn, whatever its kind or triage.
    db
      .select({
        id: focusSessions.id,
        playbookId: focusSessions.playbookId,
        subjectId: focusSessions.subjectEntityId,
        status: focusSessions.status,
        notDone: closedNotDoneRecordedSql(),
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.trackId, goal.id),
          eq(focusSessions.userId, reader.userId),
          inArray(focusSessions.playbookId, ids),
          inArray(focusSessions.status, [...OPEN_SESSION_STATUSES, "closed"]),
          // A goal kept every week starts each week anew.
          goal.workKind === "operation"
            ? gte(focusSessions.createdAt, operationWeekStart(new Date()))
            : undefined
        )
      )
      .orderBy(desc(focusSessions.createdAt), desc(focusSessions.id)),
  ]);
  const onRecord = ran.filter((r) => r.status === "closed" && r.subjectId);
  const closed = await readClosedRuns(
    onRecord.map((r) => r.id),
    new Set(onRecord.filter((r) => r.notDone).map((r) => r.id)),
    reader.userId
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const all = (
    await Promise.all(
      offered.map(async (playbook): Promise<Startable[]> => {
        const row = byId.get(playbook.id);
        if (!row) return [];
        const mine = ran.filter((r) => r.playbookId === playbook.id);
        const kind = playbook.record?.kind;
        const read =
          kind && reader.recordsOf
            ? await reader.recordsOf(goal.id, kind)
            : null;
        const taken = new Set(
          mine.flatMap((r) => (r.subjectId ? [r.subjectId] : []))
        );
        const openRecords = new Map(
          (read?.records ?? []).flatMap((r) => (r.ended ? [] : [[r.id, r]]))
        );
        const allListed = openRecords.size === read?.open;
        const again: Array<GoalRecord & { reason: string }> = [];
        const kept: string[] = [];
        const count = { done: 0, underWay: 0, notDone: 0 };
        for (const id of read ? taken : []) {
          const stand = standOfRecord(
            mine
              .filter((r) => r.subjectId === id)
              .map((r) => closed.get(r.id) ?? null)
          );
          const record = openRecords.get(id);
          if (stand.state === "under_way") count.underWay++;
          // An end status is an answer too: a dropped lead is no work left.
          else if (stand.state === "done" || (!record && allListed))
            count.done++;
          else {
            count.notDone++;
            if (record && stand.state === "again")
              again.push({ ...record, reason: stand.reason });
            const said = record && keptSaid(record, stand);
            if (said) kept.push(said);
          }
        }
        const none =
          !!read &&
          !read.unknown &&
          read.open === 0 &&
          read.records.length === 0;
        const needsRecord =
          !!read &&
          (
            await startAnswers({
              recordKind: kind ?? null,
              declared: readPlaybookParams(row.params),
              supplied: undefined,
              subjectId: null,
              userId: reader.userId,
              workspaceId: playbook.workspaceId,
              database: db,
            })
          ).ofRecord.length > 0;
        return [
          {
            playbook,
            row,
            // A run without its record was no turn of one that needs it. Two are:
            // the same offer never comes back for ever.
            ran:
              none && needsRecord
                ? mine.length > 1 || mine.some((r) => r.subjectId)
                : mine.length > 0,
            needsRecord,
            records: read && {
              none,
              free: read.records.filter((r) => !taken.has(r.id)),
              left:
                read.open -
                read.records.filter((r) => !r.ended && taken.has(r.id)).length,
              ...count,
              again,
              kept,
            },
          },
        ];
      })
    )
  ).flat();
  // Only finished records, and it was never run here: its work was done
  // elsewhere. Starting it would reopen what a person approved.
  const onlyFinished = (s: Startable): boolean =>
    !s.ran && s.records?.left === 0 && s.records.free.length > 0;
  const hadItsTurn = (s: Startable, i: number): boolean => {
    if (onlyFinished(s)) {
      return all
        .slice(i + 1)
        .some((l) => l.ran || onlyFinished(l) || (l.records?.left ?? 0) > 0);
    }
    return s.ran && !begunWithRecords(s);
  };
  const left = all.filter((s, i) => !hadItsTurn(s, i));
  const lead =
    left.find(begunWithRecords) ?? left.find((s) => !s.ran) ?? left[0];
  return {
    start: lead ? [lead, ...left.filter((s) => s !== lead)] : [],
    persons,
    spent: all.length > 0 && left.length === 0,
    kept: all.flatMap((s) => s.records?.kept ?? []),
  };
}

/** Begun in this goal, and an open record still waits for it, or once more. */
const begunWithRecords = (s: Startable): boolean =>
  s.ran && !!s.records && s.records.left + s.records.again.length > 0;

/**
 * The caller's own open sessions in a goal, each with who it waits for: THE
 * session's next move (`attachNextMove`). An AI that says "nothing left to do"
 * with three of its runs open was not told of them (measured 25 Dec 2026).
 */
async function openSessionsOf(
  goalId: string,
  userId: string
): Promise<string[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.trackId, goalId),
        // The one session read rule: it carries the calling key's own limits.
        sessionReadableWhere({ userId }),
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])
      )
    )
    .orderBy(asc(focusSessions.createdAt), asc(focusSessions.id));
  if (rows.length === 0) return [];
  const { attachNextMove } =
    await import("../focus-sessions/session-path-sections.js");
  const shown = await attachNextMove(rows.slice(0, OPEN_SESSIONS), { userId });
  const who = { user: "waits for the person", ai: "yours to go on" } as const;
  return [
    ...shown.map((r) => {
      const { actor, label } = r.nextMove;
      return `"${cut(resolveSessionTitle({ title: r.title, goal: r.goal }), 50)}" (${r.id}): ${actor === "none" ? "" : `${who[actor]}: `}${cut(label)}`;
    }),
    ...(rows.length > shown.length
      ? [`${rows.length - shown.length} more`]
      : []),
  ];
}

export interface GoalStepsOptions {
  /**
   * The caller's own session: while it follows no playbook it is not "someone
   * on it" for a check it carries.
   */
  ownSessionId?: string;
  /** The next check alone, with its words. */
  nextOnly?: boolean;
  /** The reply that starts a session: its open ones are left out. */
  starting?: boolean;
}

/**
 * The next steps of an open goal for the AI that reads it. `undefined` when
 * there is nothing to say: the goal is not active, has no checks, or each is
 * met. A failed read says so, never "nothing to do", and never fails the reply
 * it rides on.
 */
export async function readGoalNextSteps(
  goal: GoalOfSteps,
  reader: GoalStepsReader,
  opts: GoalStepsOptions = {}
): Promise<GoalNextSteps | undefined> {
  if (trackStatusCategory(goal.status) !== "active") return undefined;
  if (goal.criteria.length === 0) return undefined;
  try {
    const [steps, openSessions] = await Promise.all([
      stepsOf(goal, reader, opts),
      opts.starting ? [] : openSessionsOf(goal.id, reader.userId),
    ]);
    return steps && openSessions.length > 0
      ? { ...steps, openSessions }
      : steps;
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
  opts: GoalStepsOptions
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
    movers.set(r, await moversOf(goal, r.c.key, reader));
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
      r.move.kind === "start" &&
      (m.start.length > 0 || (m.persons.length === 0 && !m.spent))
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
    if (m?.spent) {
      return `${standing(r.c)}, and each playbook had its turn: grade it, or ask the person what is missing${m.kept.length > 0 ? `. Not done: ${m.kept.slice(0, RECORDS_NEXT).join("; ")}` : ""}`;
    }
    return standing(r.c);
  };
  const laterLine = (r: Row): string => {
    const line = `${said(r.c)}: ${status(r)}.`;
    if (r.move.kind !== "start") return line;
    const by = movers.get(r)?.start[0];
    if (by)
      return `${line} ${r.person ? "Its work" : "By"}: ${named(by, saidIds)}.`;
    const m = movers.get(r);
    return r.person || m?.spent || m?.persons.length
      ? line
      : `${line} No playbook.`;
  };

  if (!lead) {
    return {
      next: `No check waits for a new start by you: finish what is in \`openSessions\`, if any, before you say you are done.${opts.nextOnly ? ` ${open.map((r) => `${r.c.key}: ${status(r)}.`).join(" ")}` : ""}`,
      ...(opts.nextOnly ? {} : { later: open.map(laterLine) }),
    };
  }
  // The next check first, then the others.
  const { start, persons } = movers.get(lead)!;
  const [first, ...others] = start.slice(0, NEXT_PLAYBOOKS);
  const head = `NEXT MOVE for ${said(lead.c)}, ${standing(lead.c)}:`;
  if (first) saidIds.add(first.playbook.id);
  // Every open check the goal says a playbook moves: a run carries only what
  // its start names, and once the playbook had its turn no start names the rest
  // ("2 invoices are paid" and "none is overdue" are both one bill's work).
  const keysOf = (s: Startable): string[] => [
    lead.c.key,
    ...mayMove
      .filter(
        (r) => r !== lead && !r.person && s.playbook.moves.includes(r.c.key)
      )
      .map((r) => r.c.key),
  ];
  const orElse = others.map((s) => {
    // The call was written for the first one: what differs here is said, or
    // this one would carry the first one's checks.
    const differs = [
      ...(String(keysOf(s)) === String(keysOf(first!))
        ? []
        : [`goalCriterionKeys ${JSON.stringify(keysOf(s))}`]),
      ...(runsItself(s) === runsItself(first!)
        ? []
        : [runsItself(s) ? "launch true" : "no launch"]),
    ];
    return `${named(s, saidIds)}${differs.length > 0 ? `, with ${differs.join(", ")}` : ""}`;
  });
  const later = opts.nextOnly
    ? []
    : open.filter((r) => r !== lead).map(laterLine);
  const rest = later.length > 0 ? { later } : {};
  if (!first) {
    return {
      next: `${head} ${reader.playbooksOf ? "no playbook is offered for it" : "this key cannot see playbooks, so whether one moves it is unknown"}; work it in a session. ${START_RULE}`,
      call: callOf(goal.id, [lead.c.key], null),
      ...rest,
    };
  }
  const {
    free = [],
    left = 0,
    done = 0,
    underWay = 0,
    again = [],
    kept = [],
    notDone = 0,
  } = first.records ?? {};
  // The goal's own record is in the call; any other is only listed.
  const exist = first.playbook.subjectId
    ? []
    : free.filter((r, i) => !r.ended || (i === 0 && again.length === 0));
  const listed = exist.slice(0, opts.nextOnly ? RECORDS_NEXT : RECORDS_GOAL);
  const unlisted =
    Math.max(exist.length, listed.length > 0 ? left : 0) - listed.length;
  const many = left > RECORDS_ASK_ABOVE;
  const offered = [
    ...listed.map(recordSaid),
    ...(unlisted > 0 ? [`${unlisted} more`] : []),
    // Once more, and last: an AI's own close is no answer about the record.
    ...again
      .slice(0, RECORDS_NEXT)
      .map(
        (r) =>
          `${left > 0 ? "after the others, " : ""}once more: ${recordSaid(r)}, its run was closed without being done, saying "${cut(r.reason)}"`
      ),
  ];
  // Said beside the open ones: "each finished job has its invoice" was about
  // the one left out, and an AI called the open job the only one there was
  // (measured 25 Dec 2026). "At least": the read stops at some per status.
  const finished = first.playbook.subjectId
    ? 0
    : free.filter((r) => r.ended && !listed.includes(r)).length;
  const records =
    offered.length > 0
      ? [
          ...offered,
          ...kept.slice(0, RECORDS_NEXT).map((k) => `not offered: ${k}`),
          ...(finished > 0
            ? [
                `not offered: at least ${finished} already finished; if the check is about finished ones, read them`,
              ]
            : []),
        ]
      : offered;
  const total = done + underWay + notDone + left;
  const count =
    (left > 0 && total > 1) || notDone > 0
      ? ` ${[
          `${done} of ${total} done`,
          ...(underWay > 0 ? [`${underWay} open`] : []),
          ...(notDone > 0
            ? [`${notDone} closed without being done`, `${left} left`]
            : []),
        ].join(", ")}.`
      : "";
  // Three hundred leads are not one errand.
  const howMany = many
    ? " Do only as many as the person said; ask how many if they did not."
    : "";
  const guess =
    first.playbook.why === "suggested"
      ? " (its words match; check it fits)"
      : "";
  // Said, because an AI that adds `launch` leaves a draft nobody works, and
  // one lead done is not the check (measured 25 Dec 2026).
  const how = runsItself(first)
    ? "It runs by itself."
    : `Without \`launch\`: YOU do the work, by the \`method\` its reply gives, then \`complete_session\`.${offered.length > 1 ? " One session for each record; do not do them by hand." : ""}`;
  const belongs = records.length > 0 ? ` ${CHECK_BELONGS}` : "";
  return {
    next: `${head} the playbook "${first.playbook.name}"${guess}.${recordFirst(first, goal.projectId)}${belongs}${count}${howMany} ${how}${orElse.length > 0 ? " If its result is already in the pod, take the next in `orElse`." : ""}${persons.length > 0 ? ` A person's: ${persons.join(", ")}.` : ""} ${START_RULE}`,
    call: callOf(goal.id, keysOf(first), first),
    ...(records.length > 0 ? { records } : {}),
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
    ...(steps.records ? [`records: ${steps.records.join("; ")}.`] : []),
    ...(steps.orElse ? [`orElse: ${steps.orElse.join("; ")}.`] : []),
  ].join(" ");
}

/** What a goal that waits for a yes tells the AI that asked for it. */
export function proposedGoalLine(
  goal: { trackId: string | undefined } | "in a new project"
): string {
  const read =
    goal === "in a new project"
      ? // Neither has an id before the yes.
        "take the project's id from synap_list_projects and call synap_list_tracks with it"
      : goal.trackId
        ? `call synap_list_tracks with trackId ${goal.trackId}`
        : "read it with synap_list_tracks";
  return `The goal opens when the person says yes. Then ${read}: its \`nextSteps\` names the playbook to start. Start nothing in it before.`;
}
