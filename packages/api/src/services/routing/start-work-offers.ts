/**
 * START-WORK OFFERS (plan 1fb5ec9a §3.3, decision D6 "both, the match first"):
 * once a capture (or any request) has LANDED, what work can start from it.
 *
 * The thing it landed on is the SUBJECT: the first entity it created, else the
 * first it updated (`proposalLanded`, the one answer to "what did it land").
 * Its offers, in order:
 *   1. `process` — the best-matching playbook for the subject, ranked by the
 *      existing route suggestions (`loadRouteSuggestions` → the canonical
 *      playbook matcher, its rarity-weighted ranker). Absent when none fits.
 *   2. `blank`   — start a job about it, with no process.
 * `offers[0]` is the MAIN offer a host draws as its one exit.
 *
 * READ FLOOR. The subject is read under the viewer's canonical entity
 * predicate (a deleted or unreadable one is no subject), and the matched
 * playbook is re-read through `resolveObjectRefs`, the floor every name on a
 * request rides: an offer never names a playbook or an object the viewer
 * cannot read, whatever a matcher returned.
 *
 * BOUNDED. One subject; one entity read, one route match (the matcher's own
 * bounded reads), one playbook read by id. No events-table read.
 *
 * HONEST STATES, never folded into one another:
 *   ok     — offers (at least `blank`); the match may have found nothing
 *   none   — nothing to start from: the request is not applied, or it landed
 *            no entity this viewer can read
 *   failed — a read threw; the error is named (the request itself stands)
 *
 * SUGGEST ONLY: nothing here starts anything. `start` names the door an agent
 * calls (`synap_start_session` with these args plus its own `goal`).
 */

import {
  and,
  db,
  entities,
  eq,
  inArray,
  isNull,
  proposals,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  isProposalApplied,
  proposalLanded,
  type ProposalLandedRow,
} from "@synap-core/types/proposals/landed";
import { AccessContext, scopedDb } from "../../access/index.js";
import { resolveObjectRefs } from "../../routers/proposals/object-refs.js";
import {
  loadRouteSuggestions,
  type RouteMatchers,
} from "./load-route-suggestions.js";

const logger = createLogger({ module: "routing/start-work-offers" });

/** The thing work would be about: an entity the viewer can read. */
export interface StartWorkSubject {
  kind: "entity";
  id: string;
  /** Its kind (profile slug). */
  profileSlug: string;
  /** Its own name; null when it has none. */
  name: string | null;
}

/** The door an agent calls to take an offer (it adds its own `goal`). */
export interface StartWorkDoor {
  tool: "synap_start_session";
  args: { subjectEntityId: string; templateId?: string };
}

export type StartWorkOffer =
  | {
      kind: "process";
      playbookId: string;
      /** The playbook's name, as the viewer may read it. */
      name: string;
      /** Why it is offered (the ranker's one line). */
      reason: string;
      subject: StartWorkSubject;
      start: StartWorkDoor;
    }
  | { kind: "blank"; subject: StartWorkSubject; start: StartWorkDoor };

export type StartWorkOffers =
  | { status: "ok"; offers: StartWorkOffer[] }
  | { status: "none"; reason: "not_applied" | "nothing_landed" }
  | { status: "failed"; error: string };

/** A landed ref, as `proposalLanded` or a capture receipt names it. */
export interface LandedRef {
  kind: string;
  id: string;
  role?: "created" | "updated" | "linked";
}

/** The subject's candidates, in order: created first, then updated. */
function subjectCandidates(landed: ReadonlyArray<LandedRef>): string[] {
  const entityRefs = landed.filter((r) => r.kind === "entity");
  const ordered = [
    ...entityRefs.filter((r) => (r.role ?? "created") === "created"),
    ...entityRefs.filter((r) => r.role === "updated"),
  ];
  return [...new Set(ordered.map((r) => r.id))];
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The offers for what landed. `ctx` is the caller's own request context (the
 * matcher runs under it, as the capture follow-up does); `workspaceId` is the
 * lens used when the subject is pod-wide.
 */
export async function loadStartWorkOffers(input: {
  ctx: Record<string, unknown>;
  viewer: { userId: string; roster: boolean };
  landed: ReadonlyArray<LandedRef>;
  workspaceId?: string | null;
  /** What the person said, to rank by (the capture's text). */
  intentText?: string | null;
  /** Injected for tests; defaults to the route-suggestion matchers. */
  matchers?: RouteMatchers;
}): Promise<StartWorkOffers> {
  const candidateIds = subjectCandidates(input.landed);
  if (candidateIds.length === 0) {
    return { status: "none", reason: "nothing_landed" };
  }
  try {
    const access = scopedDb(
      AccessContext.operator({ userId: input.viewer.userId })
    );
    const rows = await db
      .select({
        id: entities.id,
        type: entities.type,
        title: entities.title,
        workspaceId: entities.workspaceId,
      })
      .from(entities)
      .where(
        and(
          inArray(entities.id, candidateIds),
          isNull(entities.deletedAt),
          access.predicate(entities)
        )
      );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const row = candidateIds.map((id) => byId.get(id)).find(Boolean);
    if (!row) return { status: "none", reason: "nothing_landed" };

    const subject: StartWorkSubject = {
      kind: "entity",
      id: row.id,
      profileSlug: row.type,
      name: row.title ?? null,
    };
    const lens = row.workspaceId ?? input.workspaceId ?? null;
    const routes = await loadRouteSuggestions({
      ctx: input.ctx,
      workspaceId: lens,
      entities: [{ entityId: subject.id, profileSlug: subject.profileSlug }],
      intentText: input.intentText ?? null,
      ...(input.matchers ? { matchers: input.matchers } : {}),
    });
    if (routes.status === "failed") {
      return { status: "failed", error: routes.error };
    }
    // Ranked best first; only a playbook is a process to start.
    const best =
      routes.status === "ok"
        ? routes.entities[0]?.suggestions.find(
            (s) => s.candidate.kind === "playbook"
          )
        : undefined;

    const offers: StartWorkOffer[] = [];
    if (best) {
      const [named] = await resolveObjectRefs(
        [
          {
            workspaceId: lens,
            refs: [{ path: "0", id: best.candidate.id, table: "playbook" }],
          },
        ],
        input.viewer
      );
      const playbook = named?.["0"];
      if (playbook) {
        offers.push({
          kind: "process",
          playbookId: playbook.id,
          name: playbook.name ?? best.candidate.name,
          reason: best.reason,
          subject,
          start: {
            tool: "synap_start_session",
            args: { subjectEntityId: subject.id, templateId: playbook.id },
          },
        });
      }
    }
    offers.push({
      kind: "blank",
      subject,
      start: {
        tool: "synap_start_session",
        args: { subjectEntityId: subject.id },
      },
    });
    return { status: "ok", offers };
  } catch (err) {
    logger.warn(
      { err, userId: input.viewer.userId },
      "start-work offers NOT read — what landed stands; the answer says so"
    );
    return { status: "failed", error: errorText(err) };
  }
}

/** The offers of one request row: none until it is applied. */
export async function loadProposalStartWorkOffers(input: {
  ctx: Record<string, unknown>;
  viewer: { userId: string; roster: boolean };
  proposal: ProposalLandedRow & {
    status?: string | null;
    workspaceId: string | null;
  };
  matchers?: RouteMatchers;
}): Promise<StartWorkOffers> {
  if (!isProposalApplied(input.proposal)) {
    return { status: "none", reason: "not_applied" };
  }
  return loadStartWorkOffers({
    ctx: input.ctx,
    viewer: input.viewer,
    landed: proposalLanded(input.proposal),
    workspaceId: input.proposal.workspaceId,
    ...(input.matchers ? { matchers: input.matchers } : {}),
  });
}

/**
 * The offers right after an approval, read off the row it just stamped. Never
 * throws: a failed read is `failed`, and the approval stands.
 */
export async function loadApprovedStartWorkOffers(input: {
  ctx: Record<string, unknown>;
  viewer: { userId: string; roster: boolean };
  proposalId: string;
  matchers?: RouteMatchers;
}): Promise<StartWorkOffers> {
  let row: Awaited<ReturnType<typeof db.query.proposals.findFirst>>;
  try {
    row = await db.query.proposals.findFirst({
      where: eq(proposals.id, input.proposalId),
    });
  } catch (err) {
    logger.warn(
      { err, proposalId: input.proposalId },
      "start-work offers NOT read — the approval stands; the answer says so"
    );
    return { status: "failed", error: errorText(err) };
  }
  if (!row) return { status: "none", reason: "not_applied" };
  return loadProposalStartWorkOffers({
    ctx: input.ctx,
    viewer: input.viewer,
    proposal: row,
    ...(input.matchers ? { matchers: input.matchers } : {}),
  });
}
