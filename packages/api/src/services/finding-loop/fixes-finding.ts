/**
 * FIXES-FINDING — a merged pull request closes the findings it names (founder
 * decision a74280cf, finding c79d7be2: 461 of 489 findings were still open,
 * fixed or not).
 *
 * A PR body carries `Fixes-finding: <id>[, <id>…]` (a full id or a hex prefix
 * of 6+ characters; THE grammar is `parseFixesLine` in `@synap-core/types`,
 * shared with the control plane's `Fixes-report:`). When the pod records the
 * PR's `dev.pr_merged` fact (the dev-loop job, `dev-loop/run-observation.ts`)
 * INTO THE DEFAULT BRANCH (`intoDefault`, founder F3), each named finding the
 * fact's owner can see, in one of the kind's `fixesLine.from` statuses
 * (`policy.ts`: open, fixing), is moved to `fixesLine.to` (fixed) through THE
 * status door (`moveStatus`, compare-and-set on the status read), and a line
 * naming the PR is appended to its `evidence`.
 *
 * APPLIED, NOT PROPOSED: the founder's answer on session 095fd53a (slot
 * `finding-loop`, decision a74280cf) is "Auto-close and refuse twins". It is
 * THE POD'S OWN ACT, as the PR sweeper's step 0 (plan d679e92c C11(a)), not
 * a governed write, because no governed path fits: the key that posts the
 * fact holds `event.create` only (founder F1), so `checkPermissionOrPropose`
 * would deny it, and the Rules engine (`@synap/jobs` `utils/reactions.ts`)
 * reacts to lifecycle transitions, while a merge is a fact. Making this act a
 * rule the person can see and pause is finding a2574930's follow-up (filed by
 * this lane). The merged body is the proof; this runs outside the key's
 * grant. A person can move the finding back (a reopen): the move is an
 * ordinary status move, and `verified` is never written here. Its reach is narrow on purpose: only
 * the kinds in the policy, only rows visible to the fact's owner, only the
 * `from` statuses (a won't-fix, superseded or verified finding is never
 * moved), only a merge into the default branch. A fork's PR body never
 * reaches the pod (`scripts/pod-observation.mjs` drops it).
 *
 * Idempotent: a replayed fact finds the finding already moved
 * (`already_settled`) and its evidence already naming the PR url. A prefix
 * that matches no visible finding, or more than one, moves nothing and is
 * reported. `verified` is not this module's: it is reached once the fix runs
 * on the pod (finding 54095e11 tracks that path).
 */

import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  drizzleSql,
  entities,
  eq,
  inArray,
  isNull,
  or,
} from "@synap/database";
import {
  parseFixesLine,
  pullRequestUrl,
  type PullRequestEvent,
} from "@synap-core/types";
import { moveStatus } from "../lifecycle/move-status.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import {
  EVIDENCE_MAX_CHARS,
  FINDING_LOOP_POLICY,
  FIXES_LINE_KINDS,
} from "./policy.js";

const logger = createLogger({ module: "finding-loop/fixes-finding" });


export type FixesFindingResult =
  /** Moved to the policy's `to` status. */
  | "fixed"
  /** The pod filed the move as a proposal (a governed move). */
  | "proposed"
  /**
   * Not in a `from` status: already fixed or verified (the PR line is still
   * added to its evidence), or won't fix / superseded (left untouched).
   */
  | "already_settled"
  /** Merged into a branch that is not the default one: nothing moves. */
  | "not_default_base"
  /** The id matches no finding the fact's owner can see. */
  | "not_found"
  /** The prefix matches more than one finding. */
  | "ambiguous"
  /** The status moved between the read and the write. */
  | "conflict"
  /** The status door refused (the kind declares no such option). */
  | "refused"
  | "failed";

export interface FixesFindingOutcome {
  /** The id as the PR body names it (a full id or a prefix). */
  named: string;
  findingId?: string;
  title?: string | null;
  /** The status read before the move, and its lifecycle category. */
  from?: string | null;
  fromCategory?: string | null;
  result: FixesFindingResult;
  /** The PR line was appended to the finding's evidence by this run. */
  evidenceAppended?: boolean;
  reason?: string;
}

/** The two ends of the uuid range a hex prefix covers (index-friendly, no `::text`). */
export function uuidPrefixRange(
  prefix: string
): { low: string; high: string } | null {
  const hex = prefix.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{1,32}$/.test(hex)) return null;
  const fmt = (h: string) =>
    `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  return {
    low: fmt(hex.padEnd(32, "0")),
    high: fmt(hex.padEnd(32, "f")),
  };
}

/** True when `id` (a uuid) starts with the hex prefix, hyphens ignored. */
function idHasPrefix(id: string, prefix: string): boolean {
  return id
    .replace(/-/g, "")
    .toLowerCase()
    .startsWith(prefix.replace(/-/g, "").toLowerCase());
}

/** The line appended to a finding's evidence: names the PR by its url (the idempotency key). */
export function fixesFindingEvidenceLine(
  event: PullRequestEvent,
  mergedOn: string
): string {
  const url = pullRequestUrl({ repo: event.repo, number: event.number });
  const title = event.title ? ` "${event.title.slice(0, 120)}"` : "";
  return `Fixed by ${event.repo}#${event.number}${title} (${url}), merged ${mergedOn} (Fixes-finding line).`;
}

interface FindingRow {
  id: string;
  title: string | null;
  type: string;
  status: string | null;
  statusCategory: string | null;
  workspaceId: string | null;
}

/** The visible findings each named id resolves to, in ONE read. */
async function resolveNamedFindings(
  userId: string,
  named: string[]
): Promise<Map<string, FindingRow[]>> {
  const ranges = named
    .map((n) => ({ n, r: uuidPrefixRange(n) }))
    .filter((x): x is { n: string; r: { low: string; high: string } } =>
      Boolean(x.r)
    );
  const byNamed = new Map<string, FindingRow[]>(named.map((n) => [n, []]));
  if (ranges.length === 0) return byNamed;
  const rows = await db
    .select({
      id: entities.id,
      title: entities.title,
      type: entities.type,
      status: entities.status,
      statusCategory: entities.statusCategory,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(
      and(
        inArray(entities.type, [...FIXES_LINE_KINDS]),
        isNull(entities.deletedAt),
        ownerPrivateVisibleWhere(entities.workspaceId, entities.userId, userId),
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
      if (idHasPrefix(row.id, n)) byNamed.get(n)!.push(row as FindingRow);
    }
  }
  return byNamed;
}

/**
 * Append the PR line to the finding's evidence, once: skipped when the
 * evidence already names the PR url (a replay) or the line would pass the
 * catalog's cap. One statement, so two runs never both append.
 */
async function appendEvidenceOnce(
  findingId: string,
  line: string,
  url: string
): Promise<boolean> {
  const current = drizzleSql`COALESCE(${entities.properties}->>'evidence', '')`;
  const rows = await db
    .update(entities)
    .set({
      properties: drizzleSql`jsonb_set(COALESCE(${entities.properties}, '{}'::jsonb), '{evidence}', to_jsonb(CASE WHEN ${current} = '' THEN ${line}::text ELSE ${current} || E'\n' || ${line}::text END))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(entities.id, findingId),
        drizzleSql`position(${url}::text in ${current}) = 0`,
        drizzleSql`char_length(${current}) + char_length(${line}::text) + 1 <= ${EVIDENCE_MAX_CHARS}`
      )
    )
    .returning({ id: entities.id });
  return rows.length > 0;
}

/**
 * Apply a merged PR's `Fixes-finding:` lines. Never throws for one finding:
 * each named id gets its outcome; a `failed` one is for the caller to retry
 * (the dev-loop job throws, pg-boss retries, and what settled is skipped).
 */
export async function applyFixesFinding(input: {
  /** The person whose key posted the fact: the visibility floor and the move's owner. */
  userId: string;
  event: PullRequestEvent;
  /** When the merge happened (the fact's time); today when absent. */
  mergedAt?: Date;
}): Promise<FixesFindingOutcome[]> {
  const { userId, event } = input;
  const named = parseFixesLine(event.body, "finding");
  if (named.length === 0) return [];
  if (event.intoDefault !== true) {
    return named.map((n) => ({
      named: n,
      result: "not_default_base" as const,
      reason: event.base
        ? `Merged into ${event.base}, not the default branch.`
        : "The producer did not say the merge was into the default branch.",
    }));
  }

  const resolved = await resolveNamedFindings(userId, named);
  const url = pullRequestUrl({ repo: event.repo, number: event.number });
  const mergedOn = (input.mergedAt ?? new Date()).toISOString().slice(0, 10);
  const line = fixesFindingEvidenceLine(event, mergedOn);
  const outcomes: FixesFindingOutcome[] = [];
  const done = new Set<string>();

  for (const n of named) {
    const matches = resolved.get(n) ?? [];
    if (matches.length === 0) {
      outcomes.push({ named: n, result: "not_found" });
      continue;
    }
    if (matches.length > 1) {
      outcomes.push({
        named: n,
        result: "ambiguous",
        reason: `${n} matches ${matches.length} findings: name more of the id.`,
      });
      continue;
    }
    const f = matches[0]!;
    if (done.has(f.id)) continue; // the same finding named twice
    done.add(f.id);
    const policy = FINDING_LOOP_POLICY[f.type]!.fixesLine;
    const base = {
      named: n,
      findingId: f.id,
      title: f.title,
      from: f.status,
      fromCategory: f.statusCategory,
    };
    try {
      let result: FixesFindingResult = "already_settled";
      let reason: string | undefined;
      if (f.status && policy.from.includes(f.status)) {
        const moved = await moveStatus({
          entityId: f.id,
          to: policy.to,
          expectedFrom: f.status,
          actor: { kind: "system", userId },
          workspaceId: f.workspaceId,
          reason: `${event.repo}#${event.number} merged with a Fixes-finding line naming it (${url}).`,
        });
        switch (moved.status) {
          case "moved":
            result = "fixed";
            break;
          case "unchanged":
            result = "already_settled";
            break;
          case "proposed":
            result = "proposed";
            break;
          case "conflict":
            result = "conflict";
            reason = `Its status moved meanwhile (now "${moved.actual ?? "none"}").`;
            break;
          case "refused":
          case "denied":
            result = "refused";
            reason = moved.reason;
            break;
        }
      }
      // The PR is evidence of a fix only where a fix is the story: a move
      // made or proposed now, or a finding already fixed or verified (a
      // done status). A won't-fix or superseded finding is left untouched.
      const evidenceAppended =
        result === "fixed" ||
        result === "proposed" ||
        (result === "already_settled" && f.statusCategory === "done")
          ? await appendEvidenceOnce(f.id, line, url)
          : false;
      outcomes.push({
        ...base,
        result,
        evidenceAppended,
        ...(reason ? { reason } : {}),
      });
    } catch (err) {
      logger.error(
        { err, findingId: f.id, pr: `${event.repo}#${event.number}` },
        "Fixes-finding: moving the finding failed"
      );
      outcomes.push({
        ...base,
        result: "failed",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  logger.info(
    {
      pr: `${event.repo}#${event.number}`,
      outcomes: outcomes.map((o) => ({
        named: o.named,
        findingId: o.findingId,
        result: o.result,
      })),
    },
    "Fixes-finding applied"
  );
  return outcomes;
}
