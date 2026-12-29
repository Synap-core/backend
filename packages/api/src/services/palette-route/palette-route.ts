/**
 * `palette.route` (frame contract 67): WHERE a typed line could be sent. The
 * command bar shows "Send to <session>" rows; given the line and what the
 * page shows, this answers at most three of the caller's live work sessions,
 * each with a reason a person can read. Nothing fits: an empty list. It only
 * SUGGESTS; nothing here sends, writes or calls a model.
 *
 * ONE load (`defaultPaletteRouteDeps`, in `palette-route.deps.ts`: the only
 * file that touches the database), then a pure choice (this file):
 *  1. the caller's in-flight sessions, once, in the lens, through the same
 *     access rule `palette.search` uses for its session rows
 *     (`sessionReadableWhere`, owner floor + the key's grant, and the lens'
 *     spaces as `objectInScopeWhere`), newest first, at most
 *     `PALETTE_ROUTE_SESSION_CAP` (`truncated` when that cap is reached);
 *  2. up to three, in this order of evidence:
 *       name   the line names the session: `rowScore` (the palette's ONE
 *              scorer) on its title, from `PALETTE_NAME_MATCH_FLOOR`;
 *       page   the session IS the page's anchor, is about it (its subject, or
 *              its project) or is linked to it (one link query, only with an
 *              anchor);
 *       words  `rankRouteCandidates` (the ONE route ranker) admits it for the
 *              words of the line, and its reason is the ranker's;
 *       recent breaks ties (newest first); alone it admits ONE session, only
 *              when the lens is a project, the session is that project's and
 *              it was touched in the last 24 hours.
 *     A session is offered once, under the strongest evidence it has.
 *
 * No model, no classifier (`classify.ts`, `classify-intent.ts`), no scorer or
 * tokenizer of its own: the words are read by the search grammar
 * (`parseSearchQuery`) and scored by `score.ts`; the route words by
 * `suggest-routes.ts`. A failed read THROWS: it is never an empty list.
 * Finished, cancelled, failed and stale sessions are never read.
 */
import {
  PALETTE_NAME_MATCH_FLOOR,
  PALETTE_ROUTE_MAX_SUGGESTIONS,
  PALETTE_ROUTE_SESSION_CAP,
  type PaletteRouteAnswer,
  type PaletteRouteBecause,
  type PaletteRouteSuggestion,
} from "@synap-core/types/cell-bridge";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  parseSearchQuery,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import type { Principal } from "../../access/door.js";
import { rowScore, wantedWords } from "../palette-search/score.js";
import type { PaletteScope } from "../palette-search/palette-search.js";
import {
  rankRouteCandidates,
  type RouteCandidate,
} from "../routing/suggest-routes.js";

/** A session counts as "recent" when it was touched within this long. */
export const PALETTE_ROUTE_RECENT_MS = 24 * 60 * 60 * 1000;

/**
 * The source signal a session's title is scored with. A session is not ranked
 * by an index, so the palette's own neutral signal (an index hit with no best
 * to compare, `indexRows`) stands in: the name floor then falls on the WORDS
 * (title 0.8 weight), as a name match on any other row.
 */
const NAME_SIGNAL = 0.5;

/**
 * The slug every session candidate carries for the route ranker: a session
 * is built for no kind, and a null slug would add the ranker's "Runs for
 * anything new" to the reason, which is true of no session. With no entity
 * kind asked, a non-null slug is neither a kind nor a role signal, so only
 * the words speak.
 */
const SESSION_SLUG = "session";

export interface RouteSession {
  id: string;
  title: string | null;
  goal: string;
  status: string;
  workspaceId: string | null;
  projectId: string | null;
  subjectEntityId: string | null;
  updatedAt: Date;
}

export interface PaletteRouteAnchor {
  kind: string;
  id: string;
}

export interface PaletteRouteInput {
  /** The line typed. May be empty when the page gives an anchor. */
  query: string;
  scope: PaletteScope;
  anchor?: PaletteRouteAnchor | null;
}

/** The reads the door makes; tests stand these in. */
export interface PaletteRouteDeps {
  /** The caller's in-flight sessions in the lens, newest first, at most `cap`. */
  sessions(
    principal: Principal,
    scope: PaletteScope,
    cap: number
  ): Promise<RouteSession[]>;
  /** Which of `sessionIds` are linked, live, to the anchor (either way). */
  linked(
    sessionIds: readonly string[],
    anchor: PaletteRouteAnchor
  ): Promise<ReadonlySet<string>>;
}

interface Chosen {
  session: RouteSession;
  because: PaletteRouteBecause;
  reason: string;
}

const titleOf = (s: RouteSession) =>
  resolveSessionTitle({ title: s.title, goal: s.goal }) || "Session";

export async function paletteRoute(
  principal: Principal,
  input: PaletteRouteInput,
  deps: PaletteRouteDeps,
  now: Date = new Date()
): Promise<PaletteRouteAnswer> {
  const query = input.query.trim();
  const anchor = input.anchor ?? null;
  // Nothing typed and nothing on the page: nothing to fit, nothing read.
  if (query.length === 0 && !anchor) return { suggestions: [] };

  // 1. The sessions, once. A failed read throws: never an empty list.
  const sessions = await deps.sessions(
    principal,
    input.scope,
    PALETTE_ROUTE_SESSION_CAP
  );
  const truncated = sessions.length >= PALETTE_ROUTE_SESSION_CAP;
  const answer = (picks: Chosen[]): PaletteRouteAnswer => ({
    suggestions: picks.map((p): PaletteRouteSuggestion => ({
      sessionId: p.session.id,
      title: titleOf(p.session),
      workspaceId: p.session.workspaceId,
      status: p.session.status,
      because: p.because,
      reason: p.reason,
    })),
    ...(truncated ? { truncated: true as const } : {}),
  });
  if (sessions.length === 0) return answer([]);

  // Newest first is the order the sessions came in: a stable sort on the
  // evidence alone keeps it, so recency breaks every tie.
  const picks: Chosen[] = [];
  const taken = new Set<string>();
  const take = (
    session: RouteSession,
    because: PaletteRouteBecause,
    reason: string
  ) => {
    if (
      taken.has(session.id) ||
      picks.length >= PALETTE_ROUTE_MAX_SUGGESTIONS
    ) {
      return;
    }
    taken.add(session.id);
    picks.push({ session, because, reason });
  };

  // (1) name: the palette's scorer on the title, from the name floor.
  // The words are read by the grammar (no kind catalog: a session is named
  // by its words, and a kind word is a word of the name here).
  const terms = wantedWords(parseSearchQuery(query, []));
  if (terms.length > 0) {
    sessions
      .map((session) => ({
        session,
        score: rowScore({
          terms,
          title: titleOf(session),
          signal: NAME_SIGNAL,
        }),
      }))
      .filter((m) => m.score >= PALETTE_NAME_MATCH_FLOOR)
      .sort((a, b) => b.score - a.score)
      .forEach((m) =>
        take(m.session, "name", "Its name matches what you typed")
      );
  }

  // (2) page: the anchor's own session, a session about it, one linked to it.
  if (anchor && picks.length < PALETTE_ROUTE_MAX_SUGGESTIONS) {
    const noun = resolveObjectNoun(anchor.kind).toLowerCase() || "page";
    const candidates = sessions.map((s): RouteCandidate => ({
      kind: "session",
      id: s.id,
      name: titleOf(s),
      text: [s.goal],
      subjectProfileSlug: SESSION_SLUG,
      ...(s.subjectEntityId ? { subjectEntityId: s.subjectEntityId } : {}),
    }));
    // A session whose subject is the anchor record: the ranker's own words.
    const aboutRecord = new Map<string, string>(
      anchor.kind === "entity"
        ? rankRouteCandidates({
            entity: { entityId: anchor.id, profileSlug: "entity" },
            intentText: null,
            candidates,
          }).map((r) => [r.candidate.id, r.reason] as [string, string])
        : []
    );
    const linked = await deps.linked(
      sessions.map((s) => s.id),
      anchor
    );
    const tiers: Array<{
      tier: number;
      session: RouteSession;
      reason: string;
    }> = [];
    for (const session of sessions) {
      if (anchor.kind === "session" && session.id === anchor.id) {
        tiers.push({
          tier: 0,
          session,
          reason: "This is the session you are looking at",
        });
      } else if (aboutRecord.has(session.id)) {
        tiers.push({ tier: 1, session, reason: aboutRecord.get(session.id)! });
      } else if (anchor.kind === "project" && session.projectId === anchor.id) {
        tiers.push({
          tier: 1,
          session,
          reason: `Already open on this ${noun}`,
        });
      } else if (linked.has(session.id)) {
        tiers.push({ tier: 2, session, reason: `Linked to this ${noun}` });
      }
    }
    tiers
      .sort((a, b) => a.tier - b.tier)
      .forEach((t) => take(t.session, "page", t.reason));
  }

  // (3) words: the route ranker admits it for the words of the line.
  if (query.length > 0 && picks.length < PALETTE_ROUTE_MAX_SUGGESTIONS) {
    const bySession = new Map(sessions.map((s) => [s.id, s]));
    const ranked = rankRouteCandidates({
      entity: {},
      intentText: query,
      candidates: sessions.map((s): RouteCandidate => ({
        kind: "session",
        id: s.id,
        name: titleOf(s),
        text: [s.goal],
        subjectProfileSlug: SESSION_SLUG,
      })),
    });
    const order = new Map(sessions.map((s, i) => [s.id, i]));
    ranked
      // Equal evidence: the newest session first (the ranker breaks it by name).
      .sort(
        (a, b) =>
          b.score - a.score ||
          (b.signals[0]?.type === "intent" ? b.signals[0].terms.length : 0) -
            (a.signals[0]?.type === "intent" ? a.signals[0].terms.length : 0) ||
          order.get(a.candidate.id)! - order.get(b.candidate.id)!
      )
      .forEach((r) => take(bySession.get(r.candidate.id)!, "words", r.reason));
  }

  // (4) recent, alone: one session, only of the lens' project, touched today.
  const lensProject =
    input.scope.kind === "project" ? input.scope.projectId : null;
  if (lensProject && picks.length < PALETTE_ROUTE_MAX_SUGGESTIONS) {
    const since = now.getTime() - PALETTE_ROUTE_RECENT_MS;
    const recent = sessions.find(
      (s) =>
        !taken.has(s.id) &&
        s.projectId === lensProject &&
        s.updatedAt.getTime() >= since
    );
    if (recent) {
      take(recent, "recent", "Worked on in the last day in this project");
    }
  }

  return answer(picks);
}
