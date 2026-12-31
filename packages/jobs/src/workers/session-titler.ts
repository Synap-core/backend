/**
 * Session Titler — names focus sessions nobody named, the way chat products
 * auto-title a conversation.
 *
 * Every 10 minutes, three bounded passes:
 *
 * 1. BACKFILL (no LLM). Runs and captures written before creators derived a
 *    `title` get one now, from the same `buildDerivedSessionTitle` the creators
 *    use — a playbook run from its playbook's name + subject, every other run
 *    from its goal (ids and raw links stripped). Marked `derived`.
 * 2. EARLY. A work session (or an agent's write receipt) that is a few minutes
 *    old and has something real in it — a message in its room, a proposal, a
 *    declared output — gets ONE generated name from the IS.
 * 3. ROLLING (B4 2026-10-21). A name automation chose FOLLOWS the work: when
 *    the session's proposal count crosses {@link ROLL_THRESHOLDS} (5 / 25 /
 *    100) it is renamed from the LATEST context — at most three renames. The
 *    early name used to be final until close, frozen from the first five
 *    writes (live: 142 writes across six spaces under "Ecosystem market
 *    intelligence foundation").
 * 4. CLOSE. A closed session whose name is still automation's gets ONE
 *    outcome-aware rename from its closing summary. A RECEIPT is closed by the
 *    reaper and never has a summary, so it is renamed from what it holds (the
 *    rolling context: latest proposals, counts by kind) — it used to keep its
 *    first-write name for ever (live: `titleEarlyLastReason: "empty"`).
 *
 * Playbook and automation runs are never generated for: their derived name is
 * already the right one. A title a person or the working agent chose
 * (`titleSource` human|agent, or a legacy titled row) is never selected, and
 * every write is a conditional UPDATE that re-checks the title AND its source
 * it read — a rename that lands while the IS is answering always wins.
 *
 * IS unreachable ⇒ logged, the pass stops, nothing is stamped: the session
 * keeps its derived name and is picked up again next tick. An IS that ANSWERED
 * with nothing usable counts ONE attempt against the early bound and records
 * WHY on the row, so one unnameable session neither burns a call every tick
 * forever nor is written off for good on a single bad answer.
 */

import {
  db,
  and,
  not,
  eq,
  drizzleSql,
  focusSessions,
  playbooks,
  entities,
  messages,
  proposals,
  personalRequestSql,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  buildDerivedSessionTitle,
  sanitizeGeneratedTitle,
  type SessionTitleSource,
} from "@synap-core/types/focus-sessions";
import {
  getDefaultActiveService,
  requestSessionTitle,
  type SessionTitleRequest,
  type SessionTitleResult,
} from "@synap/intelligence-client";

const logger = createLogger({ module: "session-titler" });

export const SESSION_TITLER_QUEUE = "session-titler";
export const SESSION_TITLER_CRON = "*/10 * * * *"; // every 10 minutes

/** Sessions sent to the IS per phase per tick. */
export const TITLER_BATCH = 25;
/** Rows given a derived name per tick (no LLM — cheap). */
export const TITLER_BACKFILL_BATCH = 100;
/** A session younger than this has not said what it is yet. */
const EARLY_MIN_AGE_MINUTES = 2;
/**
 * How many times a phase may ASK and get an unusable answer before it stops
 * asking. An answer the pod rejects (empty, an id, a link) used to stamp the
 * row exactly like a success, so the session stayed unnamed for ever and no
 * tick ever looked at it again — live on 2026-09-20, where the titler had run
 * and produced ZERO names pod-wide with nothing saying why. Bounded, because
 * the opposite failure is paying a model on every tick for a row that will
 * never yield a name.
 */
const MAX_TITLE_ATTEMPTS = 3;
/**
 * How long a row rests between two of those attempts. THREE is a bound on
 * spend, not a retry strategy: without a cool-off the three attempts are three
 * consecutive ticks, thirty minutes, all asking the same model about the same
 * context — a session that has not said what it is yet in the first half hour
 * is exactly the one worth asking again LATER, once its room has more in it.
 * Six hours spreads the three attempts across most of a working day and still
 * ends, for certain, after the third.
 */
const TITLE_RETRY_COOLOFF_MINUTES = 6 * 60;

/** Only recently closed sessions are retitled — history is left as it is. */
const CLOSE_LOOKBACK_DAYS = 7;
const CONTEXT_MAX = 2000;

/**
 * Proposal counts at which an automation-named open session is renamed from
 * its latest context. One rename per threshold crossed, so at most three; a
 * name is stamped with the thresholds its context already covered
 * (`titleRollStage`), so naming a session that already holds 7 proposals does
 * not rename it again at 5.
 */
export const ROLL_THRESHOLDS = [5, 25, 100] as const;
/** Latest proposal summaries read for a rolling rename. */
const ROLL_CONTEXT_PROPOSALS = 8;

/** How many thresholds a session with `count` proposals has reached. */
export function rollStageFor(count: number): number {
  return ROLL_THRESHOLDS.filter((t) => count >= t).length;
}

/** `metadata.source` of an agent's write receipt (resolve-or-create-agent-proposal-session). */
const RECEIPT_SOURCE = "agent-write";

type TitleRequester = (
  payload: SessionTitleRequest
) => Promise<SessionTitleResult>;

// ── Predicates (SQL, exported so the PGlite test drives the real ones) ──────

/**
 * `canAutoRetitle` in SQL: the stored source is automation's, or a legacy
 * row with no title (nobody named it). A legacy TITLED row reads as `agent`.
 */
const NAMED_BY_AUTOMATION = drizzleSql`(
  ${focusSessions.metadata}->>'titleSource' IN ('generated', 'derived')
  OR (${focusSessions.metadata}->>'titleSource' IS NULL AND ${focusSessions.title} IS NULL)
)`;

/**
 * A playbook or automation run — named right at creation, never generated for.
 * Negated as `IS NOT TRUE`, never `NOT`: `origin`/`source` are NULL on a work
 * session, the OR is then NULL, and `NOT NULL` would exclude every one of them.
 *
 * ── WHY `playbookId` IS QUALIFIED (2026-09-20) ────────────────────────────
 * "Named right at creation" is the whole justification for skipping these, and
 * it stopped being true for one row when `followPlaybookId` shipped. Following
 * writes `playbookId` onto a LIVE session and deliberately NEVER rewrites its
 * title or goal (`follow-playbook.ts`), so an unnamed work session that
 * attaches a playbook would be excluded from the early pass AND from the
 * close pass — permanently unnamed, with `titleEarlyLastReason` never able to
 * say why, because the row simply stops being a candidate.
 *
 * `origin` and `source` are untouched by following, so they still carry the
 * honest "minted as a run" signal and are left alone.
 */
const TEMPLATE_RUN = drizzleSql`(
  (${focusSessions.playbookId} IS NOT NULL
   AND ${focusSessions.metadata}->>'followedVia' IS NULL)
  OR ${focusSessions.origin} IN ('playbook', 'automation')
  OR ${focusSessions.metadata}->>'source' = 'automation'
)`;

/** A work session (no run source) or an agent's write receipt. */
const WORK_OR_RECEIPT = drizzleSql`(
  ${focusSessions.metadata}->>'source' IS NULL
  OR ${focusSessions.metadata}->>'source' = ${RECEIPT_SOURCE}
)`;

/**
 * Something real happened: a message in its room, a proposal, a declared
 * output. A personal request is its person's alone: it names no session.
 */
const hasSignal = () => drizzleSql`(
  EXISTS (SELECT 1 FROM ${proposals} WHERE ${proposals.sessionId} = ${focusSessions.id} AND NOT ${personalRequestSql()})
  OR (${focusSessions.channelId} IS NOT NULL
      AND EXISTS (SELECT 1 FROM ${messages} WHERE ${messages.channelId} = ${focusSessions.channelId}))
  OR jsonb_array_length(COALESCE(${focusSessions.expectedOutputs}, '[]'::jsonb)) > 0
)`;

export const earlyTitleCandidate = () =>
  and(
    drizzleSql`${focusSessions.status} IN ('active', 'paused', 'forming')`,
    NAMED_BY_AUTOMATION,
    // Early is once: a generated name is not regenerated before close.
    drizzleSql`COALESCE(${focusSessions.metadata}->>'titleSource', '') <> 'generated'`,
    drizzleSql`COALESCE((${focusSessions.metadata}->>'titleEarlyAttempts')::int, 0) < ${MAX_TITLE_ATTEMPTS}`,
    // Rest between attempts. `titleEarlyAttemptedAt` is re-stamped by EVERY early
    // attempt, so it is already "when we last asked" — a second timestamp field
    // would be a second name for one fact.
    drizzleSql`(
    ${focusSessions.metadata}->>'titleEarlyAttemptedAt' IS NULL
    OR (${focusSessions.metadata}->>'titleEarlyAttemptedAt')::timestamptz
       < now() - (${TITLE_RETRY_COOLOFF_MINUTES}::int * interval '1 minute')
  )`,
    drizzleSql`${TEMPLATE_RUN} IS NOT TRUE`,
    WORK_OR_RECEIPT,
    drizzleSql`${focusSessions.createdAt} < now() - (${EARLY_MIN_AGE_MINUTES}::int * interval '1 minute')`,
    hasSignal()
  );

/**
 * The session's proposal count — what a rolling rename is keyed on. Built from
 * TABLE chunks + column names, never column objects: in a single-table select
 * drizzle renders a column inside a select-field SQL UNQUALIFIED, so the
 * correlation read `session_id = id` (the proposal's own id) and every
 * selected count was 0 — the roll stage was always stamped 0.
 *
 * Built on call, not at import: `@synap/jobs` is imported by the API through
 * its index, and an import-time `drizzleSql.identifier` / column read crashed
 * every API suite whose `@synap/database` stub does not model them.
 */
const proposalCount = () =>
  drizzleSql<number>`(SELECT count(*)::int FROM ${proposals} WHERE ${proposals}.${drizzleSql.identifier(proposals.sessionId.name)} = ${focusSessions}.${drizzleSql.identifier(focusSessions.id.name)} AND NOT ${personalRequestSql()})`;

/** Thresholds already covered by the name the session carries. */
const ROLL_STAGE = drizzleSql`COALESCE((${focusSessions.metadata}->>'titleRollStage')::int, 0)`;

/**
 * An OPEN session whose automation name is due a rolling rename: the early
 * pass is done with it (it named it, or gave up), the name is still
 * automation's — a person or agent naming it LOCKS it (`NAMED_BY_AUTOMATION`)
 * — and its proposal count has crossed the next threshold.
 */
export const rollTitleCandidate = () =>
  and(
    drizzleSql`${focusSessions.status} IN ('active', 'paused', 'forming')`,
    NAMED_BY_AUTOMATION,
    drizzleSql`(
    ${focusSessions.metadata}->>'titleSource' = 'generated'
    OR COALESCE((${focusSessions.metadata}->>'titleEarlyAttempts')::int, 0) >= ${MAX_TITLE_ATTEMPTS}
  )`,
    drizzleSql`${TEMPLATE_RUN} IS NOT TRUE`,
    WORK_OR_RECEIPT,
    drizzleSql`${ROLL_STAGE} < ${ROLL_THRESHOLDS.length}`,
    drizzleSql`${proposalCount()} >= (ARRAY[${drizzleSql.raw(ROLL_THRESHOLDS.join(","))}])[${ROLL_STAGE} + 1]`
  );

export const closeTitleCandidate = () =>
  and(
    eq(focusSessions.status, "closed"),
    NAMED_BY_AUTOMATION,
    drizzleSql`${focusSessions.metadata}->>'titleRetitledAtClose' IS NULL`,
    drizzleSql`${TEMPLATE_RUN} IS NOT TRUE`,
    WORK_OR_RECEIPT,
    drizzleSql`${focusSessions.closedAt} > now() - (${CLOSE_LOOKBACK_DAYS}::int * interval '1 day')`,
    // Outcome-aware needs an outcome: the closing summary, or — for a receipt,
    // which the reaper closes without one — the proposals it holds.
    drizzleSql`(
    COALESCE(${focusSessions.verificationReport}->>'summary', '') <> ''
    OR (${focusSessions.metadata}->>'source' = ${RECEIPT_SOURCE}
        AND EXISTS (SELECT 1 FROM ${proposals} WHERE ${proposals.sessionId} = ${focusSessions.id} AND NOT ${personalRequestSql()}))
  )`
  );

/**
 * A run or capture that predates derived names. Work sessions are left to
 * phase 2.
 *
 * A FOLLOWED session is excluded for the mirror of the reason above: the
 * backfill would name it `kind: "run", name: <playbook>` and throw away the
 * person's own goal, which is the only thing that row was ever named by. The
 * two jobs have to agree about which population it is in, or one names it
 * after the process and the other declines to name it at all.
 */
export const BACKFILL_CANDIDATE = and(
  drizzleSql`${focusSessions.title} IS NULL`,
  drizzleSql`${focusSessions.metadata}->>'titleSource' IS NULL`,
  drizzleSql`((${focusSessions.playbookId} IS NOT NULL
               AND ${focusSessions.metadata}->>'followedVia' IS NULL)
              OR ${focusSessions.metadata}->>'source' IS NOT NULL)`
);

// ── The write ───────────────────────────────────────────────────────────────

/**
 * Write a name only if the row still carries the title AND source the titler
 * read. Returns false when a rename (or any other titler write) got there
 * first — the rename wins, always.
 */
export async function writeTitleIfUnchanged(args: {
  sessionId: string;
  readTitle: string | null;
  readSource: string | null;
  /** New title, or null to only stamp `metadata` (an answer with no usable name). */
  title: string | null;
  metadata: Record<string, unknown>;
}): Promise<boolean> {
  const updated = await db
    .update(focusSessions)
    .set({
      ...(args.title ? { title: args.title } : {}),
      metadata: drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(args.metadata)}::jsonb`,
    })
    .where(
      and(
        eq(focusSessions.id, args.sessionId),
        drizzleSql`${focusSessions.title} IS NOT DISTINCT FROM ${args.readTitle}`,
        drizzleSql`${focusSessions.metadata}->>'titleSource' IS NOT DISTINCT FROM ${args.readSource}`
      )
    )
    .returning({ id: focusSessions.id });
  return updated.length > 0;
}

// ── Passes ──────────────────────────────────────────────────────────────────

type CandidateRow = {
  id: string;
  title: string | null;
  goal: string;
  channelId: string | null;
  expectedOutputs: unknown;
  verificationReport: unknown;
  metadata: unknown;
  proposalCount: number;
};

function readSource(row: { metadata: unknown }): string | null {
  const s = (row.metadata as { titleSource?: unknown } | null)?.titleSource;
  return typeof s === "string" ? s : null;
}

function outputLabels(expectedOutputs: unknown): string[] {
  return Array.isArray(expectedOutputs)
    ? expectedOutputs
        .map((o) => (o as { label?: unknown })?.label)
        .filter((l): l is string => typeof l === "string" && l.trim() !== "")
    : [];
}

async function earlyContext(row: CandidateRow): Promise<string> {
  const parts: string[] = [];
  if (row.channelId) {
    const first = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.channelId, row.channelId))
      .orderBy(messages.timestamp)
      .limit(5);
    parts.push(...first.map((m) => m.content));
  }
  const filed = await db
    .select({
      summary: drizzleSql<string | null>`${proposals.data}->>'summary'`,
    })
    .from(proposals)
    .where(and(eq(proposals.sessionId, row.id), not(personalRequestSql())))
    .orderBy(proposals.createdAt)
    .limit(5);
  parts.push(...filed.map((p) => p.summary).filter((s): s is string => !!s));
  const labels = outputLabels(row.expectedOutputs);
  if (labels.length) parts.push(`Outputs: ${labels.join(", ")}`);
  return parts.join("\n").slice(0, CONTEXT_MAX);
}

/**
 * What the session is about NOW: its latest messages and proposal summaries,
 * and how many changes it holds by kind — never the first five, which is what
 * froze a name on the work's opening minutes.
 */
async function rollingContext(row: CandidateRow): Promise<string> {
  const parts: string[] = [];
  if (row.channelId) {
    const latest = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.channelId, row.channelId))
      .orderBy(drizzleSql`${messages.timestamp} DESC`)
      .limit(5);
    parts.push(...latest.map((m) => m.content).reverse());
  }
  const byKind = await db
    .select({
      kind: proposals.targetType,
      n: drizzleSql<number>`count(*)::int`,
    })
    .from(proposals)
    .where(and(eq(proposals.sessionId, row.id), not(personalRequestSql())))
    .groupBy(proposals.targetType);
  if (byKind.length) {
    parts.push(
      `Changes so far: ${byKind
        .map((k) => `${Number(k.n)} ${k.kind ?? "other"}`)
        .join(", ")}`
    );
  }
  const filed = await db
    .select({
      summary: drizzleSql<string | null>`${proposals.data}->>'summary'`,
    })
    .from(proposals)
    .where(and(eq(proposals.sessionId, row.id), not(personalRequestSql())))
    .orderBy(drizzleSql`${proposals.createdAt} DESC`)
    .limit(ROLL_CONTEXT_PROPOSALS);
  parts.push(...filed.map((p) => p.summary).filter((s): s is string => !!s));
  const labels = outputLabels(row.expectedOutputs);
  if (labels.length) parts.push(`Outputs: ${labels.join(", ")}`);
  return parts.join("\n").slice(0, CONTEXT_MAX);
}

/** The closing summary, or "" when the session closed without one. */
function closingSummary(row: CandidateRow): string {
  const summary = (row.verificationReport as { summary?: unknown } | null)
    ?.summary;
  return typeof summary === "string" ? summary.trim() : "";
}

function closeContext(row: CandidateRow): string {
  const summary = closingSummary(row);
  const labels = outputLabels(row.expectedOutputs);
  return [summary, labels.length ? `Outputs: ${labels.join(", ")}` : ""]
    .filter(Boolean)
    .join("\n")
    .slice(0, CONTEXT_MAX);
}

/**
 * What one pass DID — not only what it achieved.
 *
 * `named` alone is what the summary logged before, and on 2026-09-20 it made
 * the live failure unreadable: the titler ran every ten minutes, wrote nothing,
 * and logged nothing at all (the summary was gated on a non-zero count), so
 * "the IS is never asked" and "the IS is asked and every answer is rejected"
 * looked identical from outside. `asked` and `unusable` are the two numbers
 * that tell them apart.
 */
interface PhaseOutcome {
  /** Names actually written. */
  named: number;
  /** Sessions the IS was asked about. */
  asked: number;
  /** Answers the pod refused (`sanitizeGeneratedTitle` returned null). */
  unusable: number;
  /** Rows that just spent their LAST attempt — they will never be asked again. */
  exhausted: number;
}

/**
 * One generation phase. Stops at the first IS failure (the service is down for
 * the rest of the batch too) and stamps nothing for the sessions it could not
 * ask about.
 */
async function generatePhase(
  phase: "early" | "roll" | "close",
  requestTitle: TitleRequester
): Promise<PhaseOutcome> {
  const rows: CandidateRow[] = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      channelId: focusSessions.channelId,
      expectedOutputs: focusSessions.expectedOutputs,
      verificationReport: focusSessions.verificationReport,
      metadata: focusSessions.metadata,
      proposalCount: proposalCount(),
    })
    .from(focusSessions)
    .where(
      phase === "early"
        ? earlyTitleCandidate()
        : phase === "roll"
          ? rollTitleCandidate()
          : closeTitleCandidate()
    )
    .orderBy(
      phase === "close"
        ? drizzleSql`${focusSessions.closedAt} DESC`
        : drizzleSql`${focusSessions.createdAt} DESC`
    )
    .limit(TITLER_BATCH);

  const out: PhaseOutcome = { named: 0, asked: 0, unusable: 0, exhausted: 0 };
  const isEarly = phase === "early";
  const isRoll = phase === "roll";
  for (const row of rows) {
    const context =
      phase === "early"
        ? await earlyContext(row)
        : isRoll || !closingSummary(row)
          ? // A receipt closed with no summary (closeTitleCandidate admits
            // it only when it holds proposals) is named from what it holds.
            await rollingContext(row)
          : closeContext(row);
    let answer: SessionTitleResult;
    try {
      answer = await requestTitle({
        goal: row.goal,
        ...(context ? { context } : {}),
        // A rolling rename names an OPEN session, which is what the IS's
        // early phase does; it only gets fresher context.
        phase: isRoll ? "early" : phase,
      });
    } catch (err) {
      logger.warn(
        { err, sessionId: row.id, phase },
        "session-titler: IS unavailable — keeping derived names, retrying next tick"
      );
      break;
    }
    out.asked++;
    // The pod's own rules, whatever the IS already did.
    const title = sanitizeGeneratedTitle(answer.title);
    const now = new Date().toISOString();
    const stamp = isEarly
      ? "titleEarlyAttemptedAt"
      : isRoll
        ? "titleRolledAt"
        : "titleRetitledAtClose";
    // The thresholds this name's context covers. Stamped on an early name too,
    // so a session first named at 7 proposals rolls next at 25, not at 5. A
    // roll consumes its threshold even on an unusable answer: three asks at
    // most, never one per tick.
    const rollStage = isEarly || isRoll ? rollStageFor(row.proposalCount) : 0;
    // The counter is EARLY-ONLY. Close is a genuine one-shot, gated by
    // `titleRetitledAtClose`, and a shared counter would let a close attempt
    // silently spend an early budget (or the reverse) — one number standing
    // for two different bounds.
    const attempts = isEarly ? readEarlyAttempts(row) + 1 : 1;
    // WHY it produced nothing. `empty` = the IS answered with no text at all
    // (a down model, a truncated stream); `unusable` = it answered and the pod
    // REFUSED what it said (an id, a link, a reasoning block). They have
    // different fixes, so they must not both read as "no name".
    const reason: "empty" | "unusable" =
      typeof answer.title === "string" && answer.title.trim() !== ""
        ? "unusable"
        : "empty";
    if (!title) {
      out.unusable++;
      if (isEarly && attempts >= MAX_TITLE_ATTEMPTS) out.exhausted++;
      logger.warn(
        {
          sessionId: row.id,
          phase,
          attempts,
          reason,
          rawTitle: answer.title ?? null,
          decider: answer.decider,
        },
        isRoll
          ? "session-titler: unusable answer for a rolling rename — keeping the name it has"
          : !isEarly
            ? "session-titler: unusable answer at close — keeping the name it has"
            : attempts >= MAX_TITLE_ATTEMPTS
              ? "session-titler: unusable answer — giving up, keeping the derived name"
              : "session-titler: unusable answer — will retry after the cool-off"
      );
    }
    const wrote = await writeTitleIfUnchanged({
      sessionId: row.id,
      readTitle: row.title,
      readSource: readSource(row),
      title,
      metadata: {
        [stamp]: now,
        ...(isEarly ? { titleEarlyAttempts: attempts } : {}),
        ...((isEarly && title) || isRoll ? { titleRollStage: rollStage } : {}),
        ...(title
          ? {
              titleSource: "generated" satisfies SessionTitleSource,
              titleGeneratedAt: now,
              ...(answer.model ? { titleModel: answer.model } : {}),
            }
          : // Recorded on the ROW, not only in the log: at 3am the question is
            // "why is THIS session still unnamed", and a log line that has
            // rotated away cannot answer it.
            isRoll
            ? { titleRollLastReason: reason }
            : { titleEarlyLastReason: reason }),
      },
    });
    if (wrote && title) out.named++;
  }
  return out;
}

/** Phase 1: derived names for runs and captures written before creators set one. */
/**
 * EARLY attempts already spent on this row, tolerant of a legacy/absent value.
 * Absent reads as 0, which is what un-sticks the rows stamped by the version
 * that gave up after one unusable answer.
 */
function readEarlyAttempts(row: { metadata?: unknown }): number {
  const raw = (row.metadata as { titleEarlyAttempts?: unknown } | null)
    ?.titleEarlyAttempts;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

async function backfillDerivedTitles(): Promise<number> {
  const rows = await db
    .select({
      id: focusSessions.id,
      goal: focusSessions.goal,
      metadata: focusSessions.metadata,
      playbookName: playbooks.name,
      subjectTitle: entities.title,
    })
    .from(focusSessions)
    .leftJoin(playbooks, eq(playbooks.id, focusSessions.playbookId))
    .leftJoin(entities, eq(entities.id, focusSessions.subjectEntityId))
    .where(BACKFILL_CANDIDATE)
    .limit(TITLER_BACKFILL_BATCH);

  let named = 0;
  for (const row of rows) {
    // A playbook run's goal was once its whole rendered prompt, so the name
    // comes from the playbook; every other run's goal is already its label.
    const title = row.playbookName
      ? buildDerivedSessionTitle({
          kind: "run",
          name: row.playbookName,
          subject: row.subjectTitle,
        })
      : buildDerivedSessionTitle({ kind: "capture", label: row.goal });
    const wrote = await writeTitleIfUnchanged({
      sessionId: row.id,
      readTitle: null,
      readSource: null,
      title,
      metadata: { titleSource: "derived" satisfies SessionTitleSource },
    });
    if (wrote) named++;
  }
  return named;
}

/** The IS door, resolved per tick; null when no service is configured. */
async function defaultRequester(): Promise<TitleRequester | null> {
  const { endpoint, apiKey } = await getDefaultActiveService();
  if (!endpoint) return null;
  return (payload) => requestSessionTitle(endpoint, apiKey ?? "", payload);
}

/** Called by the cron scheduler every 10 minutes. */
export async function handleSessionTitler(
  deps: { requestTitle?: TitleRequester | null } = {}
): Promise<{
  backfilled: number;
  early: number;
  roll: number;
  close: number;
}> {
  const backfilled = await backfillDerivedTitles();
  const requestTitle =
    deps.requestTitle !== undefined
      ? deps.requestTitle
      : await defaultRequester();
  if (!requestTitle) {
    logger.debug(
      "session-titler: no intelligence service — derived names only"
    );
    return { backfilled, early: 0, roll: 0, close: 0 };
  }
  const early = await generatePhase("early", requestTitle);
  const roll = await generatePhase("roll", requestTitle);
  const close = await generatePhase("close", requestTitle);
  // Logged whenever the pass DID something — asking and being refused counts.
  // Gating this on names written is what made a pod-wide zero silent.
  if (backfilled || early.asked || roll.asked || close.asked) {
    logger.info(
      {
        backfilled,
        early: early.named,
        close: close.named,
        earlyAsked: early.asked,
        earlyUnusable: early.unusable,
        earlyExhausted: early.exhausted,
        roll: roll.named,
        rollAsked: roll.asked,
        rollUnusable: roll.unusable,
        closeAsked: close.asked,
        closeUnusable: close.unusable,
      },
      "session-titler pass"
    );
  }
  return {
    backfilled,
    early: early.named,
    roll: roll.named,
    close: close.named,
  };
}
