/**
 * `palette.route` (frame contract 69): WHERE a typed line could be sent. The
 * command bar shows "Send to <session or goal>" rows; given the line and what
 * the page shows, this answers at most three of the caller's live work
 * sessions and live GOALS (`project_tracks`; "goal" on screen, `track` in
 * code) together, each with a reason a person can read. Nothing fits: an empty
 * list. It only SUGGESTS; nothing here sends, writes or calls a model.
 *
 * ONE load (`defaultPaletteRouteDeps`, in `palette-route.deps.ts`: the only
 * file that touches the database), then a pure choice (this file):
 *  1. the caller's in-flight sessions, once, in the lens, through the same
 *     access rule `palette.search` uses for its session rows
 *     (`sessionReadableWhere`, owner floor + the key's grant, and the lens'
 *     spaces as `objectInScopeWhere`), newest first, at most
 *     `PALETTE_ROUTE_SESSION_CAP`; and the caller's live goals, once, through
 *     the goal read rule (a goal is exactly as visible as its project, and
 *     the key's grant), never a closed one, newest first, at most
 *     `PALETTE_ROUTE_TRACK_CAP`. `truncated` when either cap is reached;
 *  2. up to three, in this order of evidence:
 *       name   the line names it: `rowScore` (the palette's ONE scorer) on
 *              its title, from `PALETTE_NAME_MATCH_FLOOR`;
 *       page   it IS the page's anchor, is about it (a session's subject,
 *              a session's or a goal's project, the goal a session serves) or
 *              is linked to it (one link query, only with an anchor);
 *       words  `rankRouteCandidates` (the ONE route ranker) admits it for the
 *              words of the line, and its reason is the ranker's;
 *     Equal evidence: a goal before a session, then the newest first. Recency
 *     alone admits nothing: a line that names nothing shows no suggestion
 *     (founder's brief, 28 Dec 2026). One thing is offered once, under the
 *     strongest evidence it has. A goal and a session serving it are never
 *     both offered for the same evidence (the goal stays), except when the
 *     line names the session.
 *
 * No model, no classifier (`classify.ts`, `classify-intent.ts`), no scorer or
 * tokenizer of its own: the words are read by the search grammar
 * (`parseSearchQuery`) and scored by `score.ts`; the route words by
 * `suggest-routes.ts`. A failed read THROWS: it is never an empty list.
 * Finished, cancelled, failed and stale sessions and closed goals are never
 * read; a goal the caller cannot read is never read, so never learned of.
 */
import {
  PALETTE_NAME_MATCH_FLOOR,
  PALETTE_ROUTE_MAX_SUGGESTIONS,
  PALETTE_ROUTE_SESSION_CAP,
  PALETTE_ROUTE_TRACK_CAP,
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
/** Likewise for a goal: no kind asked, so only the words speak. */
const TRACK_SLUG = "track";

export interface RouteSession {
  id: string;
  title: string | null;
  goal: string;
  status: string;
  workspaceId: string | null;
  projectId: string | null;
  subjectEntityId: string | null;
  /** The goal (`project_tracks`) the session serves, if any. */
  trackId: string | null;
  updatedAt: Date;
}

/** A live goal the caller may read. */
export interface RouteTrack {
  id: string;
  name: string;
  /** Where it is heading, in one line, when said. */
  direction: string | null;
  status: string;
  projectId: string;
  /** Its project's home space. */
  workspaceId: string | null;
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
  /**
   * The caller's live goals in the lens that the caller may read, newest
   * first, at most `cap`. ONE read: a goal read per session is never made.
   */
  tracks(
    principal: Principal,
    scope: PaletteScope,
    cap: number
  ): Promise<RouteTrack[]>;
  /**
   * Which of these sessions and goals are linked, live, to the anchor (either
   * way): the ids of the ones that are. ONE query for both.
   */
  linked(
    ids: { sessionIds: readonly string[]; trackIds: readonly string[] },
    anchor: PaletteRouteAnchor
  ): Promise<ReadonlySet<string>>;
}

/** What is chosen from: a session or a goal. */
type Item =
  | { kind: "session"; session: RouteSession }
  | { kind: "track"; track: RouteTrack };

interface Chosen {
  item: Item;
  because: PaletteRouteBecause;
  reason: string;
}

const titleOf = (s: RouteSession) =>
  resolveSessionTitle({ title: s.title, goal: s.goal }) || "Session";

const idOf = (i: Item) => (i.kind === "session" ? i.session.id : i.track.id);
const keyOf = (i: Item) => `${i.kind}:${idOf(i)}`;
const nameOf = (i: Item) =>
  i.kind === "session" ? titleOf(i.session) : i.track.name;

/**
 * One list of ONE kind of evidence (already in its order): a session that
 * serves a goal ALSO in the list yields to the goal, for it would be the same
 * evidence twice. Not when the line names the session.
 */
function goalsOverTheirSessions<T extends { item: Item }>(
  list: T[],
  because: PaletteRouteBecause
): T[] {
  if (because === "name") return list;
  const goals = new Set(
    list.flatMap((t) => (t.item.kind === "track" ? [t.item.track.id] : []))
  );
  return list.filter(
    (t) =>
      !(
        t.item.kind === "session" &&
        t.item.session.trackId &&
        goals.has(t.item.session.trackId)
      )
  );
}

export async function paletteRoute(
  principal: Principal,
  input: PaletteRouteInput,
  deps: PaletteRouteDeps
): Promise<PaletteRouteAnswer> {
  const query = input.query.trim();
  const anchor = input.anchor ?? null;
  // Nothing typed and nothing on the page: nothing to fit, nothing read.
  if (query.length === 0 && !anchor) return { suggestions: [] };

  // 1. The sessions and the goals, once each, together. A failed read throws:
  // never an empty list. One more than the cap is asked of each, so "there
  // are older ones" is a fact.
  const [sessionRead, trackRead] = await Promise.all([
    deps.sessions(principal, input.scope, PALETTE_ROUTE_SESSION_CAP + 1),
    deps.tracks(principal, input.scope, PALETTE_ROUTE_TRACK_CAP + 1),
  ]);
  const truncated =
    sessionRead.length > PALETTE_ROUTE_SESSION_CAP ||
    trackRead.length > PALETTE_ROUTE_TRACK_CAP;
  const sessions = sessionRead.slice(0, PALETTE_ROUTE_SESSION_CAP);
  const tracks = trackRead.slice(0, PALETTE_ROUTE_TRACK_CAP);
  const answer = (picks: Chosen[]): PaletteRouteAnswer => ({
    suggestions: picks.map((p): PaletteRouteSuggestion => {
      const common = {
        because: p.because,
        reason: p.reason,
      };
      return p.item.kind === "session"
        ? {
            kind: "session",
            sessionId: p.item.session.id,
            title: titleOf(p.item.session),
            workspaceId: p.item.session.workspaceId,
            status: p.item.session.status,
            ...common,
          }
        : {
            kind: "track",
            trackId: p.item.track.id,
            projectId: p.item.track.projectId,
            title: p.item.track.name,
            workspaceId: p.item.track.workspaceId,
            status: p.item.track.status,
            ...common,
          };
    }),
    ...(truncated ? { truncated: true as const } : {}),
  });
  // Goals first, then sessions: a stable sort on the evidence alone keeps
  // this order, so at equal evidence a goal comes before a session, and
  // recency (the order each read came in) breaks the rest.
  const items: Item[] = [
    ...tracks.map((track): Item => ({ kind: "track", track })),
    ...sessions.map((session): Item => ({ kind: "session", session })),
  ];
  if (items.length === 0) return answer([]);

  const picks: Chosen[] = [];
  const taken = new Set<string>();
  const take = (item: Item, because: PaletteRouteBecause, reason: string) => {
    if (
      taken.has(keyOf(item)) ||
      picks.length >= PALETTE_ROUTE_MAX_SUGGESTIONS
    ) {
      return;
    }
    taken.add(keyOf(item));
    picks.push({ item, because, reason });
  };

  // (1) name: the palette's scorer on the title, from the name floor.
  // The words are read by the grammar (no kind catalog: a session or a goal
  // is named by its words, and a kind word is a word of the name here).
  const terms = wantedWords(parseSearchQuery(query, []));
  if (terms.length > 0) {
    items
      .map((item) => ({
        item,
        score: rowScore({
          terms,
          title: nameOf(item),
          signal: NAME_SIGNAL,
        }),
      }))
      .filter((m) => m.score >= PALETTE_NAME_MATCH_FLOOR)
      .sort((a, b) => b.score - a.score)
      .forEach((m) => take(m.item, "name", "Its name matches what you typed"));
  }

  // (2) page: the anchor itself, what is about it, what is linked to it.
  if (anchor && picks.length < PALETTE_ROUTE_MAX_SUGGESTIONS) {
    const noun = resolveObjectNoun(anchor.kind).toLowerCase() || "page";
    const goalNoun = resolveObjectNoun("track").toLowerCase() || "goal";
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
      {
        sessionIds: sessions.map((s) => s.id),
        trackIds: tracks.map((t) => t.id),
      },
      anchor
    );
    const tiers: Array<{ tier: number; item: Item; reason: string }> = [];
    for (const item of items) {
      if (item.kind === "track") {
        const t = item.track;
        if (anchor.kind === "track" && t.id === anchor.id) {
          tiers.push({
            tier: 0,
            item,
            reason: `This is the ${goalNoun} you are looking at`,
          });
        } else if (anchor.kind === "project" && t.projectId === anchor.id) {
          tiers.push({
            tier: 1,
            item,
            reason: `A ${goalNoun} of this ${noun}`,
          });
        } else if (linked.has(t.id)) {
          tiers.push({ tier: 2, item, reason: `Linked to this ${noun}` });
        }
        continue;
      }
      const session = item.session;
      if (anchor.kind === "session" && session.id === anchor.id) {
        tiers.push({
          tier: 0,
          item,
          reason: "This is the session you are looking at",
        });
      } else if (aboutRecord.has(session.id)) {
        tiers.push({ tier: 1, item, reason: aboutRecord.get(session.id)! });
      } else if (anchor.kind === "project" && session.projectId === anchor.id) {
        tiers.push({ tier: 1, item, reason: `Already open on this ${noun}` });
      } else if (anchor.kind === "track" && session.trackId === anchor.id) {
        tiers.push({ tier: 1, item, reason: `Serves this ${goalNoun}` });
      } else if (linked.has(session.id)) {
        tiers.push({ tier: 2, item, reason: `Linked to this ${noun}` });
      }
    }
    goalsOverTheirSessions(
      tiers.sort((a, b) => a.tier - b.tier),
      "page"
    ).forEach((t) => take(t.item, "page", t.reason));
  }

  // (3) words: the route ranker admits it for the words of the line.
  if (query.length > 0 && picks.length < PALETTE_ROUTE_MAX_SUGGESTIONS) {
    const byKey = new Map(items.map((i) => [keyOf(i), i]));
    const order = new Map(items.map((i, n) => [keyOf(i), n]));
    // The ranker keys a candidate by id (uuids: a goal's and a session's
    // never meet); the kind tells them apart again.
    const ranked = rankRouteCandidates({
      entity: {},
      intentText: query,
      candidates: items.map((i): RouteCandidate => {
        if (i.kind === "track") {
          return {
            kind: "track",
            id: i.track.id,
            name: i.track.name,
            text: [i.track.direction],
            subjectProfileSlug: TRACK_SLUG,
          };
        }
        return {
          kind: "session",
          id: i.session.id,
          name: titleOf(i.session),
          text: [i.session.goal],
          subjectProfileSlug: SESSION_SLUG,
        };
      }),
    });
    const keyOfCandidate = (c: RouteCandidate) => `${c.kind}:${c.id}`;
    const sorted = ranked
      .map((r) => ({
        item: byKey.get(keyOfCandidate(r.candidate))!,
        score: r.score,
        words: r.signals[0]?.type === "intent" ? r.signals[0].terms.length : 0,
        reason: r.reason,
      }))
      // Equal evidence: a goal first, then the newest (the ranker breaks it
      // by name).
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.words - a.words ||
          order.get(keyOf(a.item))! - order.get(keyOf(b.item))!
      );
    goalsOverTheirSessions(sorted, "words").forEach((r) =>
      take(r.item, "words", r.reason)
    );
  }

  return answer(picks);
}
