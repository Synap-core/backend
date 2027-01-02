/**
 * ONE ANSWER PER DOOR ("one decision point", step 2): may this caller do this
 * door's act, on its target as STORED, in this session? Computed from the rule
 * the door declares (`door-rule.ts`) and the readers that already decide each
 * part; no rule is written a second time here.
 *
 * REPORT MODE: read by `door-report.ts` only, which counts the answer. Nothing
 * may turn a verdict into a refusal yet.
 *
 * What these readers cannot answer is `unknown` with its reason, never a guess:
 *  - `role_table_missing`: the act needs the roles table (`teamRoleAllows`,
 *    #3135), not on main yet. {@link mayAct} is where it plugs in;
 *  - `key_limits`: a limited key's write. `grantWriteDenial` is NOT asked: it
 *    files an access request when it refuses;
 *  - `gate_decides`: an AI's or a key's governed write is ruled by the
 *    approval gate (`checkPermissionOrPropose`), after the door.
 *
 * Load it with `import()` from a request path: every router imports the seam,
 * and these readers reach services that import routers.
 */

import { isFullAccessGrant } from "@synap/database";
import { projects } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { getTableName, inArray, type Table } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  isRunOwnBookkeeping,
  readStrictestSessionRule,
  requestRuleSessionIds,
} from "../utils/session-governance.js";
import { getWorkspaceRole, isPodAdmin } from "../utils/workspace-role.js";
import type { ShareKind } from "../services/sharing/exposure-policy.js";
import { asksFirstOf, type DoorAct, type DoorRule } from "./door-rule.js";
import { canRead, canWrite, readableIds, type Principal } from "./door.js";
import { getVisibilityEntry, registeredTables } from "./visibility.js";

export type DoorCallerKind = "person" | "agent" | "key" | "app" | "system";

/** Who calls a door: the access door's principal, its kind, its session. */
export interface DoorCaller extends Principal {
  readonly kind: DoorCallerKind;
  /** The session the request verifiably names. */
  readonly sessionId?: string | null;
  /**
   * The call is a run of an automation stamped to ask before it writes
   * (`automationAsksFirst`): its governed writes ask, its owner's too.
   */
  readonly asksFirst?: boolean;
}

export type DoorVerdict = "go ahead" | "ask" | "refuse" | "unknown";

export type DoorReason =
  // go ahead
  | "open"
  | "own"
  | "own_run"
  | "pod_admin"
  | "may_read"
  | "may_act"
  // ask, refuse
  | "session_asks_first"
  | "automation_asks_first"
  | "trial_session"
  | "person_only"
  | "not_pod_admin"
  | "may_not_read"
  | "may_not_act"
  // unknown
  | "act_missing"
  | "gate_decides"
  | "key_limits"
  | "not_own_run"
  | "owner_unknown"
  | "pod_target"
  | "reader_failed"
  | "role_table_missing"
  | "table_unknown"
  | "target_deleted"
  | "target_invalid"
  | "target_missing"
  | "target_not_named"
  | "timed_out"
  | "too_many_rows";

export interface DoorAnswer {
  verdict: DoorVerdict;
  reason: DoorReason;
}

export interface DoorDecision extends DoorAnswer {
  /** One answer per named row, for a row target. The decision is the strictest. */
  rows?: Array<DoorAnswer & { id: string }>;
}

/** More rows than this in one call are not read. */
export const MAX_DECIDED_ROWS = 500;

const goAhead = (reason: DoorReason): DoorAnswer => ({
  verdict: "go ahead",
  reason,
});
const refuse = (reason: DoorReason): DoorAnswer => ({
  verdict: "refuse",
  reason,
});
const unknown = (reason: DoorReason): DoorAnswer => ({
  verdict: "unknown",
  reason,
});

/** Never throws: a reader that fails is `unknown`, `reader_failed`. */
export async function decideDoor(
  caller: DoorCaller,
  rule: DoorRule,
  input: unknown
): Promise<DoorDecision> {
  try {
    return await decide(caller, rule, input);
  } catch {
    return unknown("reader_failed");
  }
}

async function decide(
  caller: DoorCaller,
  rule: DoorRule,
  input: unknown
): Promise<DoorDecision> {
  if (rule.class === "open") return goAhead("open");
  if (rule.class === "person-only" && caller.kind !== "person")
    return refuse("person_only");

  const onTarget = await answerTarget(caller, rule, input);
  const rows = "rows" in onTarget ? onTarget.rows : null;
  const answers: DoorAnswer[] = rows ?? [onTarget as DoorAnswer];
  if (answers.every((a) => a.verdict === "refuse"))
    return summed(rows, answers);

  const inSession = await sessionStep(caller, rule);
  return summed(
    rows?.map((r) => ({ ...r, ...inSession(r) })) ?? null,
    answers.map(inSession)
  );
}

const STRICTEST: readonly DoorVerdict[] = [
  "refuse",
  "unknown",
  "ask",
  "go ahead",
];

function summed(
  rows: DoorDecision["rows"] | null,
  answers: readonly DoorAnswer[]
): DoorDecision {
  const first = [...answers].sort(
    (a, b) => STRICTEST.indexOf(a.verdict) - STRICTEST.indexOf(b.verdict)
  )[0]!;
  return {
    verdict: first.verdict,
    reason: first.reason,
    ...(rows ? { rows } : {}),
  };
}

/**
 * What the session does to an answer. The rule binds AI writes, not a
 * person's; an automation's own stamp binds both, and turns only a yes.
 */
async function sessionStep(
  caller: DoorCaller,
  rule: DoorRule
): Promise<(a: DoorAnswer) => DoorAnswer> {
  const asks = asksFirstOf(rule);
  const stamped = caller.asksFirst === true && rule.class === "governed";
  const ownWord = (a: DoorAnswer): DoorAnswer =>
    stamped && a.verdict === "go ahead"
      ? { verdict: "ask", reason: "automation_asks_first" }
      : a;
  if (
    caller.kind === "person" ||
    (asks === "go ahead" && rule.class !== "governed")
  )
    return ownWord;
  const session = await readStrictestSessionRule([caller.sessionId]);
  return (a) => {
    if (a.verdict === "refuse") return a;
    if (session.trial) return refuse("trial_session");
    if (session.forceProposeWrites && asks === "refuse")
      return refuse("session_asks_first");
    if (a.verdict === "unknown") return a;
    if (session.forceProposeWrites && asks === "propose")
      return { verdict: "ask", reason: "session_asks_first" };
    if (stamped) return ownWord(a);
    return rule.class === "governed" ? unknown("gate_decides") : a;
  };
}

// ── The target, as stored ───────────────────────────────────────────────────

type RowAnswers = { rows: Array<DoorAnswer & { id: string }> };

async function answerTarget(
  caller: DoorCaller,
  rule: DoorRule,
  input: unknown
): Promise<DoorAnswer | RowAnswers> {
  if (rule.class === "admin")
    return (await isPodAdmin(caller.userId))
      ? goAhead("pod_admin")
      : refuse("not_pod_admin");
  const { target } = rule;
  if (target.on === "own") return goAhead("own");
  if (target.on === "pod") return unknown("pod_target");

  const fields = (input ?? {}) as Record<string, unknown>;
  const named = fields[target.field];
  if (named === undefined || named === null || named === "")
    return unknown("target_not_named");

  if (target.on === "space") {
    if (!isUuid(named)) return unknown("target_invalid");
    if (rule.class === "read") {
      // `canRead` of a space asks a key for the space's event feed, which is
      // more than most of these reads.
      if (isLimited(caller)) return unknown("key_limits");
      return (await canRead(caller, { workspace: named }))
        ? goAhead("may_read")
        : refuse("may_not_read");
    }
    if (rule.class === "bookkeeping") return unknown("not_own_run");
    if (!rule.act) return unknown("act_missing");
    return mayAct(caller, rule.act, { workspaceId: named, ownerId: null });
  }

  const ids: unknown[] = Array.isArray(named) ? named : [named];
  if (ids.length === 0) return unknown("target_not_named");
  if (ids.length > MAX_DECIDED_ROWS) return unknown("too_many_rows");
  const table =
    "table" in target ? target.table : tableOfKind(fields[target.kindField]);
  return answerRows(caller, rule, table, ids);
}

/** The table of a kind an input names (the share doors' kinds). */
const KIND_TABLES = {
  entity: "entities",
  document: "documents",
  view: "views",
  project: "projects",
} satisfies Record<ShareKind, string>;

function tableOfKind(kind: unknown): string | undefined {
  return typeof kind === "string" && Object.hasOwn(KIND_TABLES, kind)
    ? KIND_TABLES[kind as ShareKind]
    : undefined;
}

type RowTable = {
  id: AnyPgColumn;
  workspaceId?: AnyPgColumn;
  userId?: AnyPgColumn;
  ownerId?: AnyPgColumn;
  projectId?: AnyPgColumn;
  deletedAt?: AnyPgColumn;
};

interface StoredRow {
  id: string;
  workspaceId?: string | null;
  userId?: string | null;
  ownerId?: string | null;
  projectId?: string | null;
  deletedAt?: Date | null;
}

const ROW_COLUMNS = [
  "id",
  "workspaceId",
  "userId",
  "ownerId",
  "projectId",
  "deletedAt",
] as const;

async function answerRows(
  caller: DoorCaller,
  rule: DoorRule,
  tableName: string | undefined,
  ids: readonly unknown[]
): Promise<DoorAnswer | RowAnswers> {
  const table = registeredTables().find(
    (t) => getTableName(t as Table) === tableName
  ) as RowTable | undefined;
  if (!table) return unknown("table_unknown");
  // A bad id is never sent to the database, nor kept in an answer.
  if (!ids.every(isUuid)) return unknown("target_invalid");
  const valid = [...new Set(ids.map((id) => id.toLowerCase()))];

  const stored = (await getVisibilityEntry(table)
    .query()
    .findMany({
      where: inArray(table.id, valid),
      columns: Object.fromEntries(
        ROW_COLUMNS.filter((c) => c in table).map((c) => [c, true])
      ),
    })) as StoredRow[];
  const byId = new Map(stored.map((r) => [r.id, r]));
  const places = await goalPlaces(tableName, stored);
  const answer = await rowJudge(
    caller,
    rule,
    table,
    tableName!,
    stored,
    places
  );
  const rows: RowAnswers["rows"] = [];
  for (const id of valid) {
    const row = byId.get(id);
    rows.push({ id, ...(row ? await answer(row) : unknown("target_missing")) });
  }
  return { rows };
}

type Place = { workspaceId: string | null; ownerId: string | null };

/**
 * A goal (`project_tracks`) has no space of its own: its writer gates on its
 * PROJECT's (`assertProjectWrite`, tracks-service.ts): the project's space, or
 * its owner when it has none. By name, because only this table's real writer
 * is known to do so. One query for every row; a goal whose project is gone has
 * no entry (answered `unknown`, never a refusal).
 */
async function goalPlaces(
  tableName: string | undefined,
  stored: readonly StoredRow[]
): Promise<Map<string, Place> | null> {
  if (tableName !== "project_tracks") return null;
  const projectIds = [
    ...new Set(stored.map((r) => r.projectId).filter((p): p is string => !!p)),
  ];
  const places = new Map<string, Place>();
  if (projectIds.length === 0) return places;
  const found = (await getVisibilityEntry(projects)
    .query()
    .findMany({
      where: inArray(projects.id, projectIds),
      columns: { id: true, workspaceId: true, userId: true },
    })) as Array<{ id: string; workspaceId: string | null; userId: string }>;
  for (const p of found)
    places.set(p.id, {
      workspaceId: p.workspaceId,
      ownerId: p.workspaceId ? null : p.userId,
    });
  return places;
}

async function rowJudge(
  caller: DoorCaller,
  rule: DoorRule,
  table: RowTable,
  tableName: string,
  stored: readonly StoredRow[],
  places: Map<string, Place> | null
): Promise<(row: StoredRow) => DoorAnswer | Promise<DoorAnswer>> {
  if (rule.class === "bookkeeping") {
    const own = [caller.sessionId, ...requestRuleSessionIds()];
    return (row) =>
      tableName === "focus_sessions" &&
      isRunOwnBookkeeping(
        { subjectType: "focus_session", data: { id: row.id } },
        own
      )
        ? goAhead("own_run")
        : unknown("not_own_run");
  }
  const { act } = rule;
  if (rule.class === "read" || !act) {
    const live = stored.filter((r) => !r.deletedAt).map((r) => r.id);
    const readable = await readableIds(caller, table, live);
    return (row) => {
      if (row.deletedAt) return unknown("target_deleted");
      if (!readable.has(row.id)) return refuse("may_not_read");
      return rule.class === "read"
        ? goAhead("may_read")
        : unknown("act_missing");
    };
  }
  // Many rows of one space and one owner are one question.
  const asked = new Map<string, Promise<DoorAnswer>>();
  return (row) => {
    const place = places
      ? ((row.projectId && places.get(row.projectId)) ?? null)
      : {
          workspaceId: row.workspaceId ?? null,
          // The owner column, as `ScopedMutation` reads it.
          ownerId: row.userId ?? row.ownerId ?? null,
        };
    if (!place) return unknown("target_missing");
    if (!place.workspaceId && !place.ownerId) return unknown("owner_unknown");
    const key = place.workspaceId ?? `owner:${place.ownerId}`;
    let answer = asked.get(key);
    if (!answer) asked.set(key, (answer = mayAct(caller, act, place)));
    return answer;
  };
}

/**
 * May the caller do `act` in the place the stored row sits in? The write floor
 * refuses for every act that changes the row or its space. It is not the
 * answer for a message, a comment, an ask, a start or an approval: a viewer
 * may be allowed those.
 */
async function mayAct(
  caller: DoorCaller,
  act: DoorAct,
  row: { workspaceId: string | null; ownerId: string | null }
): Promise<DoorAnswer> {
  if (
    act !== "record.change" &&
    act !== "record.delete" &&
    act !== "space.manage"
  )
    return unknown("role_table_missing");
  if (!(await canWrite(caller, { row }))) return refuse("may_not_act");
  if (act === "record.delete") return unknown("role_table_missing");
  if (act === "space.manage") {
    if (!row.workspaceId) return unknown("role_table_missing");
    if (
      !isSpaceManageRole(await getWorkspaceRole(caller.userId, row.workspaceId))
    )
      return refuse("may_not_act");
  }
  return isLimited(caller) ? unknown("key_limits") : goAhead("may_act");
}

const isLimited = (caller: DoorCaller): boolean =>
  caller.grant !== null && !isFullAccessGrant(caller.grant);
