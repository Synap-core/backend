/**
 * `move_named` — move the records a text names on its `<lineKey>:` lines
 * (founder decision a74280cf, "Auto-close and refuse twins").
 *
 * GENERIC ON PURPOSE (rule agnostic-backend): the step knows a text, a line
 * key, kinds, statuses and a property; it names no domain. "A merged pull
 * request's `Fixes-finding:` line closes those findings" is a STORED
 * automation (trigger `dev.pr_merged`, a guard, then this step), which the
 * person sees in their automations and can pause.
 *
 * What one run does, in order:
 *  1. reads the config through THE reader the author gate uses
 *     (`readMoveNamedConfig`) and the ids through THE grammar
 *     (`parseKeyedIdLines`);
 *  2. resolves each named id (a full uuid or a hex prefix, read as a uuid
 *     RANGE, never `::text`) among the records of `kinds` the run may see
 *     (`runReadWhere` + the polymorphic kind read + the listing
 *     rule); none or several matches are skipped, with why;
 *  3. CAP: more records to move than `max` moves NONE and answers
 *     `too_many`, so one text can never mass-move;
 *  4. moves each record in one of `from` to `to` through THE automation
 *     status door (`moveStatusFromAutomation`: governed as the owner with the
 *     producer ladder, compare-and-set on the status read). A record in any
 *     other status is skipped (a won't-fix stays won't-fix);
 *  5. appends `appendLine` to `appendProperty` of each moved (or already
 *     `to`) record, once: skipped when the property already holds the line,
 *     written through THE governed field write (`writeEntityFieldsGoverned`).
 *
 * Retry-safe: a re-run finds the records already moved (skipped, not in
 * `from`) and the line already there.
 */

import {
  and,
  db,
  drizzleSql,
  entities,
  isNull,
  listableEntityWhere,
  or,
  profileSlugRows,
  profileSlugScopeConditionFromRows,
} from "@synap/database";
import type { SQL } from "@synap/database";
import {
  idHasPrefix,
  parseKeyedIdLines,
  readMoveNamedConfig,
  uuidPrefixRange,
} from "@synap-core/types/automations";
import { moveStatusFromAutomation } from "../../utils/lifecycle-move.js";
import { runReadWhere } from "../entity-query-scope.js";
import type { AutomationReadScope } from "@synap-core/types/automations";
import type { RunChainContext } from "../automation-executor-types.js";
import { logger } from "../automation-executor-logger.js";

export interface MoveNamedOutcome {
  /** The id as the text names it (a full id or a prefix). */
  named: string;
  entityId?: string;
  from?: string | null;
  result:
    | "moved"
    | "proposed"
    | "not_in_from"
    | "not_found"
    | "ambiguous"
    | "conflict"
    | "refused"
    | "unverified";
  proposalId?: string;
  /** The line was appended by this run (absent: no append configured). */
  appended?: boolean | "proposed";
  reason?: string;
}

export interface MoveNamedDeps {
  ownerId: string;
  actingUserId: string;
  workspaceId: string | null;
  /** What the run reads (`runReadWhere`): it moves only a record it reads. */
  readScope?: AutomationReadScope;
  automationContext: RunChainContext;
  attribution?: { nodeId?: string; stepRunId?: string };
  producerAgentUserId?: string | null;
  openRunSession?: () => Promise<string | undefined>;
  /** THE governed field write (`output.ts`), injected to keep one write path. */
  writeFields: (p: {
    entityId: string;
    properties: Record<string, unknown>;
  }) => Promise<
    { status: "proposed"; proposalId: string } | { status: "updated" }
  >;
}

/** Why an unverified run moved nothing: what the person sees on the run. */
export const UNVERIFIED_REASON =
  "The text came from a source the pod cannot verify. Nothing moves until you accept the fact; then this runs again.";

interface Row {
  id: string;
  status: string | null;
  appendValue: string | null;
}

/** The records of `kinds` each named id resolves to, in ONE read. */
async function resolveNamed(
  named: string[],
  kinds: string[],
  appendProperty: string | undefined,
  deps: MoveNamedDeps
): Promise<Map<string, Row[]>> {
  const byNamed = new Map<string, Row[]>(named.map((n) => [n, []]));
  const ranges = named
    .map((n) => ({ n, r: uuidPrefixRange(n) }))
    .filter((x): x is { n: string; r: { low: string; high: string } } =>
      Boolean(x.r)
    );
  if (ranges.length === 0) return byNamed;
  const facetScope = { userId: deps.ownerId, workspaceId: deps.workspaceId };
  const kindScopes: SQL[] = [];
  for (const kind of kinds) {
    kindScopes.push(
      profileSlugScopeConditionFromRows(
        db,
        kind,
        await profileSlugRows(db, kind),
        facetScope
      )
    );
  }
  const rows = await db
    .select({
      id: entities.id,
      status: entities.status,
      appendValue: appendProperty
        ? drizzleSql<string | null>`${entities.properties}->>${appendProperty}`
        : drizzleSql<null>`NULL`,
    })
    .from(entities)
    .where(
      and(
        or(...kindScopes),
        isNull(entities.deletedAt),
        await runReadWhere({
          workspaceId: deps.workspaceId,
          ownerId: deps.ownerId,
          readScope: deps.readScope,
        }),
        listableEntityWhere(),
        or(
          ...ranges.map(
            ({ r }) =>
              drizzleSql`${entities.id} BETWEEN ${r.low}::uuid AND ${r.high}::uuid`
          )
        )
      )
    )
    // Two per name tell "one" from "more than one"; a bound, never a page.
    .limit(ranges.length * 2 + 2);
  for (const row of rows) {
    for (const { n } of ranges) {
      if (idHasPrefix(row.id, n)) {
        byNamed.get(n)!.push({
          id: row.id,
          status: row.status ?? null,
          appendValue:
            typeof row.appendValue === "string" ? row.appendValue : null,
        });
      }
    }
  }
  return byNamed;
}

/** Run one `move_named` step. Throws only for an unreadable config. */
export async function executeMoveNamedStep(
  config: Record<string, unknown>,
  deps: MoveNamedDeps
): Promise<Record<string, unknown>> {
  const reading = readMoveNamedConfig(config);
  if (!reading.ok) {
    throw new Error(`move_named: ${reading.problems.join("; ")}`);
  }
  const c = reading.value;
  const named = parseKeyedIdLines(c.text, c.lineKey);
  if (named.length === 0) {
    return { status: "nothing_named", moved: 0, outcomes: [] };
  }

  const resolved = await resolveNamed(named, c.kinds, c.appendProperty, deps);
  const outcomes: MoveNamedOutcome[] = [];
  const toMove: Array<{ named: string; row: Row }> = [];
  const toAppendOnly: Array<{ named: string; row: Row }> = [];
  const seen = new Set<string>();
  for (const n of named) {
    const rows = resolved.get(n) ?? [];
    if (rows.length === 0) {
      outcomes.push({ named: n, result: "not_found" });
      continue;
    }
    if (rows.length > 1) {
      outcomes.push({
        named: n,
        result: "ambiguous",
        reason: `${n} matches ${rows.length} records: name more of the id.`,
      });
      continue;
    }
    const row = rows[0]!;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.status && c.from.includes(row.status))
      toMove.push({ named: n, row });
    else if (row.status === c.to) toAppendOnly.push({ named: n, row });
    else
      outcomes.push({
        named: n,
        entityId: row.id,
        from: row.status,
        result: "not_in_from",
      });
  }

  // CAP: one text never mass-moves.
  if (toMove.length > c.max) {
    logger.warn(
      {
        automationRunId: deps.automationContext.automationRunId,
        lineKey: c.lineKey,
        count: toMove.length,
        max: c.max,
      },
      "move_named: more records named than max — nothing moved"
    );
    return {
      status: "too_many",
      moved: 0,
      count: toMove.length,
      max: c.max,
      outcomes,
    };
  }

  // UNVERIFIED: the text came from a source that holds only a shared secret
  // (a code-host delivery records its facts `asserted`), or a chain that
  // passed through one. Decision bc17d17f: nothing acts on such a fact. The
  // step moves and appends nothing; the person is asked once to accept the
  // fact (`propose-asserted-pr.ts`, which counts this automation), and the
  // verified copy fires this automation again, which then moves them
  // (security review 24 Dec, finding 56960c4a).
  if (deps.automationContext.unverified) {
    for (const { named: n, row } of [...toMove, ...toAppendOnly]) {
      outcomes.push({
        named: n,
        entityId: row.id,
        from: row.status,
        result: "unverified",
        reason: UNVERIFIED_REASON,
      });
    }
    logger.info(
      {
        automationRunId: deps.automationContext.automationRunId,
        lineKey: c.lineKey,
        held: toMove.length + toAppendOnly.length,
      },
      "move_named: unverified text, nothing moved"
    );
    return {
      status: "unverified",
      held: toMove.length + toAppendOnly.length > 0,
      moved: 0,
      outcomes,
    };
  }

  const append = async (row: Row): Promise<boolean | "proposed"> => {
    if (!c.appendProperty || !c.appendLine) return false;
    const before = row.appendValue ?? "";
    if (before.includes(c.appendLine)) return false;
    const value = before.trim()
      ? `${before.trimEnd()}\n${c.appendLine}`
      : c.appendLine;
    const w = await deps.writeFields({
      entityId: row.id,
      properties: { [c.appendProperty]: value },
    });
    return w.status === "proposed" ? "proposed" : true;
  };

  for (const { named: n, row } of toMove) {
    const move = await moveStatusFromAutomation({
      ownerId: deps.ownerId,
      workspaceId: deps.workspaceId,
      entityId: row.id,
      to: c.to,
      expectedFrom: row.status ?? undefined,
      reason: `Named on a "${c.lineKey}:" line.`,
      automationContext: deps.automationContext,
      stepRunId: deps.attribution?.stepRunId,
      nodeId: deps.attribution?.nodeId,
      producerAgentUserId: deps.producerAgentUserId,
      openSession: deps.openRunSession,
    });
    const base = { named: n, entityId: row.id, from: row.status };
    switch (move.status) {
      case "moved":
      case "unchanged":
        outcomes.push({
          ...base,
          result: "moved",
          appended: await append(row),
        });
        break;
      case "proposed":
        outcomes.push({
          ...base,
          result: "proposed",
          proposalId: move.proposalId,
          appended: await append(row),
        });
        break;
      case "conflict":
        outcomes.push({
          ...base,
          result: "conflict",
          reason: `Its status moved meanwhile (now "${move.actual ?? "none"}").`,
        });
        break;
      case "refused":
      case "denied":
        outcomes.push({ ...base, result: "refused", reason: move.reason });
    }
  }
  for (const { named: n, row } of toAppendOnly) {
    outcomes.push({
      named: n,
      entityId: row.id,
      from: row.status,
      result: "not_in_from",
      appended: await append(row),
    });
  }

  const moved = outcomes.filter((o) => o.result === "moved").length;
  logger.info(
    {
      automationRunId: deps.automationContext.automationRunId,
      lineKey: c.lineKey,
      outcomes: outcomes.map((o) => ({
        named: o.named,
        entityId: o.entityId,
        result: o.result,
      })),
    },
    "move_named applied"
  );
  return { status: "applied", moved, outcomes };
}
