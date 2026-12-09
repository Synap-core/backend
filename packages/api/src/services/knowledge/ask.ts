/**
 * `ask` — the unified knowledge router (one read door).
 *
 * Classifies the query's substrate intent, then queries the right store(s) in
 * parallel and returns ONE provenance-tagged answer: SEMANTIC via the Synap
 * Retrieval Engine (entities), PROCEDURAL via knowledge_keys (how-to docs),
 * EPISODIC via knowledge_facts (raw captures), LIBRARY via the person's
 * Personal library — the links/files/pages they kept (found by title, URL,
 * note, summary and the words of what was read — `services/library/ask-lane.ts`).
 * The other libraries (entities wearing the `library` role) are POINTED TO,
 * never searched here (`libraries`, below). Semantic always runs (the
 * backbone); procedural and library are cheap and always queried; the others
 * only when cued.
 *
 * Glass-box, like the SRE: the result says WHICH substrates were queried, which
 * is primary, which DEGRADED (errored vs genuinely-empty — we never present a
 * store outage as "found nothing"), and carries the SRE's understanding + CRAG
 * verdict — so a caller (and the agent) can see the routing, never a black box.
 *
 * Scoping note (glass-box honesty): with no space, every lane reads the
 * caller's whole floor (procedural, which has no user-owner column, through the
 * user's namespace in the workspaceId slot, as `GET /knowledge/search` does).
 * An EXPLICIT `workspaceId` is a FILTER on every lane that can return a source
 * (report fd03bd6d: a Demo-scoped ask cited pod-wide private records): only
 * what is IN that space answers — see `SPACE LENS` below for each lane, and
 * `services/retrieval/space-lens.ts` for what "in the space" means.
 *
 * See team/platform/unified-knowledge-access.mdx.
 */
import {
  db,
  knowledgeRepository,
  knowledgeKeysRepository,
  playbooks as playbooksTable,
  inArray,
} from "@synap/database";
import {
  findPendingTextMatches,
  type PendingTextMatch,
} from "../../utils/pending-capture-dedup.js";
import {
  retrieve,
  type RetrieveResult,
  type RankComparison,
} from "../retrieval/retrieve.js";
import {
  understandQuery,
  type ProfileCatalogEntry,
  type QueryUnderstanding,
} from "../retrieval/understand-query.js";
import type { RetrievalVerdict } from "../retrieval/grade.js";
import type { RecallWindow } from "../retrieval/recall-window.js";
import { projectIdsForAsk, readProjectsForAsk } from "./project-lane.js";
import { entityIdsInSpace } from "../retrieval/space-lens.js";
import { classifySubstrates, type SubstrateKind } from "./classify.js";
import {
  COMMON_STOPWORDS,
  CONVERSATIONAL_WORDS,
  QUESTION_WORDS,
} from "../retrieval/stopwords.js";

/** Words that never count toward the procedural lane's matched-term floor. */
const PROCEDURAL_IGNORED_TERMS: ReadonlySet<string> = new Set([
  ...COMMON_STOPWORDS,
  ...QUESTION_WORDS,
  ...CONVERSATIONAL_WORDS,
]);
import { structuredLookup } from "./structured.js";
import type { AskDetail } from "./synthesize.js";
import { searchLibraryForAsk } from "../library/ask-lane.js";
import type { AskSpacesHint } from "../discover/space-catalog.js";
import type { AskLibrariesHint } from "../libraries/discover.js";
import { isQueueQuestion, type AskQueueBlock } from "./queue-question.js";
import { withoutEpisodicNoise } from "./episodic-noise.js";
import {
  describeAppliedLens,
  type AppliedLens,
  type KnowledgeFocus,
} from "./applied-lens.js";

/**
 * A degradation tag on the response. Substrate outages use the substrate name;
 * the semantic backbone additionally reports `"semantic:vector-down"` when its
 * vector leg was EXPECTED but ran keyword-only (the embedding provider failed) —
 * a partial degradation distinct from a whole-substrate error. The Library lane
 * likewise reports `"library:text-down"` when its SQL matches answered but the
 * read-text index could not be asked (items findable only by what was read may
 * be missing).
 */
export type DegradedTag =
  | SubstrateKind
  | "semantic:vector-down"
  | "library:text-down"
  | "catalog:partial";

export interface AskParams {
  query: string;
  userId: string;
  workspaceId?: string | null;
  /**
   * Project focus lens (a `project` entity id). When set, the semantic
   * substrate narrows to that project (project + everything that belongs_to it).
   * Orthogonal to workspaceId, pure-narrowing. Forwarded to the retrieval engine.
   */
  projectId?: string | null;
  /**
   * The calling agent's declared focus (`resolveKnowledgeLens`). A BOOST only:
   * it re-orders the semantic substrate and never narrows any substrate.
   */
  focus?: KnowledgeFocus | null;
  /** Profile catalog for the semantic engine's type inference. */
  catalog: ProfileCatalogEntry[];
  limit?: number;
  /**
   * A/B diagnostic — forward to the semantic engine to run BOTH rankers on the
   * same pool and return the comparison. READ-ONLY: does not change the normal
   * answer. Defaults false.
   */
  compare?: boolean;
  /**
   * PARSE-ONLY fast path: return just the query understanding + glass-box routing
   * WITHOUT running any retrieval (no store queries). For a caller that needs to
   * turn "show all people" into a routed type BEFORE (or instead of) fetching
   * results — e.g. a command palette completing/highlighting the type word.
   * `answers` comes back empty and `verdict` is `"empty"` (nothing was
   * retrieved). Additive — existing callers are unaffected. Defaults false.
   */
  parseOnly?: boolean;
  /**
   * How long an answer the caller asked for (`synap_ask` detail). Under
   * `brief` the structured lane reads only `limit` rows: the brief answer is a
   * few sentences over at most `BRIEF_MAX_SOURCES` sources, so the complete
   * enumeration below would be read only to be dropped (B1-b). `full` and
   * `sources` keep the complete set.
   */
  detail?: AskDetail;
  /**
   * A time window on `updatedAt` (`synap_ask` `since` / `until`, ticket
   * a9888512): a FILTER on the entity lanes' candidate fetch (semantic and
   * structured), applied before ranking. The door that takes it echoes it.
   */
  window?: RecallWindow | null;
}

export interface AskAnswer {
  substrate: SubstrateKind;
  items: Record<string, unknown>[];
  /** `ok` = the store answered (possibly with 0 items); `error` = it failed and items is NOT authoritative. */
  status: "ok" | "error";
}

/**
 * The PENDING block (Wave 3, recall half of loop-closure) — kept RIGOROUSLY
 * apart from `answers`. The caller's own pending capture proposals are NOT in
 * any substrate yet: recall would report them missing, and an agent then
 * re-captures to "confirm", inflating the review queue. Surfacing them closes
 * that amnesia loop — but ONLY as a distinct, labeled block a model can never
 * read as fact. `notice` carries the label + the anti-re-capture instruction;
 * `matches` are advisory (each can still be rejected). Present only when the
 * scan found something; a scan hiccup omits the block, never fails `ask`.
 */
export interface AskPendingBlock {
  /** Human/agent-facing label: these are NOT facts; do not re-capture. */
  notice: string;
  /** The caller's OWN pending capture proposals that text-match the query. */
  matches: PendingTextMatch[];
}

export interface AskResult {
  query: string;
  /** Substrates queried (semantic always present). */
  routedTo: SubstrateKind[];
  /** What the query's cues SUGGESTED (e.g. a "how to" → procedural). Glass-box intent. */
  intent: SubstrateKind;
  /**
   * The substrate that ACTUALLY answered — its block is listed first. Honest:
   * never points at a substrate that returned nothing. If the cued `intent`
   * substrate came back empty (e.g. "how to deploy" but the runbook lives as an
   * entity, not a procedural doc), `primary` falls back to whatever did answer.
   */
  primary: SubstrateKind;
  /** One answer block per queried substrate, primary first. */
  answers: AskAnswer[];
  /**
   * Degradation tags: substrates that ERRORED (their block carries
   * status:"error"; items unreliable), plus `"semantic:vector-down"` when the
   * semantic leg ran keyword-only because the embedding provider was down.
   */
  degraded: DegradedTag[];
  /** The semantic engine's query understanding (glass-box). */
  understanding: QueryUnderstanding;
  /**
   * What lens this answer ran under: `filter` (the scope the caller passed),
   * `boost` (the agent's declared focus, re-ordering only) and its `source`.
   * Always present, so an agent never has to guess whether its focus applied.
   */
  lens: AppliedLens;
  /** The semantic engine's CRAG verdict. */
  verdict: RetrievalVerdict;
  /** A/B ranker comparison — present only when `compare` was requested. */
  comparison?: RankComparison;
  /**
   * Pending-review block — the caller's OWN pending captures that text-match the
   * query. SEPARATE from `answers` by construction (never merged into a factual
   * substrate). Omitted when empty. See AskPendingBlock.
   */
  pending?: AskPendingBlock;
  /**
   * Where the kinds this question is about LIVE: the member spaces holding
   * entities of `understanding.profileTypes`, from the usage aggregate
   * (`services/discover/space-catalog.ts`). A routing HINT, never an answer.
   * ABSENT when no kind was understood; `{ status: "unavailable" }` when the
   * read failed — never dropped.
   */
  spaces?: AskSpacesHint;
  /**
   * The libraries this question is about (Libraries design b6ad886c, D5): a
   * POINTER, never a search inside them — which library to search, and with
   * which door (`synap_search_library`). Built from the hits (a hit that is a
   * library or one of its items), the understood kinds and the question's
   * words (`services/libraries/discover.ts`). ABSENT when no library the
   * caller can read relates to the question; `{ status: "unavailable" }` when
   * the read failed — never dropped.
   */
  libraries?: AskLibrariesHint;
  /**
   * What is waiting on the person — present ONLY for a queue-type question
   * ("what is waiting on me", "qu'est-ce qui m'attend"), read from the same
   * sections as orient's `startHere`. Retrieval cannot answer such a question.
   */
  queue?: AskQueueBlock;
}

/**
 * The pending block's label — states plainly that these are NOT facts and must
 * not be re-captured. Without the anti-re-capture wording, surfacing pending
 * could push an agent to re-file "to confirm" → MORE pending (the inverted
 * amnesia→duplicate loop this whole lane exists to break).
 */
const PENDING_NOTICE =
  "⚠ PENDING YOUR REVIEW — NOT yet in the graph. These items were already " +
  "captured and are awaiting your approval; they are NOT established facts and " +
  "must not be presented as such. Do NOT re-capture them (that only files " +
  "duplicates) — open each reviewUrl to approve or reject and make it real.";

type Settled = { status: "ok" | "error"; items: Record<string, unknown>[] };

/** Fallback understanding when the retrieval engine itself fails. */
const FALLBACK_UNDERSTANDING: QueryUnderstanding = {
  profileTypes: [],
  propertyHints: [],
  temporal: false,
  confidence: 0,
  // Total retrieval failure — nothing was understood, so there is no residual
  // free-text to hand a caller.
  cleanedQuery: "",
};

/**
 * Run an ancillary store and report whether it ACTUALLY answered. We degrade an
 * outage to an empty result (the answer must survive a how-to-doc store being
 * down) but NEVER conflate "errored" with "found nothing" — that would be a
 * confident lie. The status rides along so the caller can tell them apart.
 */
async function settle(p: Promise<unknown[]>): Promise<Settled> {
  try {
    const items = (await p) as Record<string, unknown>[];
    return { status: "ok", items };
  } catch {
    return { status: "error", items: [] };
  }
}

export async function ask(params: AskParams): Promise<AskResult> {
  const {
    query,
    userId,
    workspaceId,
    projectId,
    focus,
    catalog,
    compare,
    parseOnly,
  } = params;
  const limit = params.limit ?? 10;
  const lens = describeAppliedLens({ workspaceId, projectId }, focus);
  const {
    substrates,
    primary: intent,
    structuredStatus,
    // Pass the pod's catalog so ROLE profiles (client, partner, lead …) can be
    // named by the enumerative gate. Without it `classifySubstrates` only knows
    // 9 hardcoded kinds, so "list our clients" never reached the structured lane
    // and answered "you have no clients" over a pod holding 20 client facets.
  } = classifySubstrates(query, catalog, { projectLens: Boolean(projectId) });

  // PARSE-ONLY: understanding + glass-box routing, NO retrieval. understandQuery
  // is pure + deterministic — the same call retrieve() makes internally — so
  // lifting it here gives a caller the full routing without touching any store.
  if (parseOnly) {
    return {
      query,
      routedTo: substrates,
      intent,
      // No retrieval ran, so the effective primary is the cued intent — there is
      // no "which substrate actually answered" to fall back to.
      primary: intent,
      answers: [],
      degraded: [],
      understanding: understandQuery(query, catalog),
      verdict: "empty",
      lens,
    };
  }

  // Semantic always runs (the backbone). Procedural / episodic run only when
  // cued and each reports its own ok/error status. projectId narrows the
  // semantic substrate to the active project focus.
  const semanticP = retrieve({
    query,
    userId,
    workspaceId,
    projectId,
    focus,
    catalog,
    limit,
    compare,
    window: params.window ?? null,
  });
  // knowledge_keys has no user column; scope to the user's namespace (workspaceId
  // slot), matching GET /knowledge/search — `undefined` would read UNFILTERED
  // across every user/workspace on the pod.
  //
  // Relevance floor (X1): content terms only, and ≥2 of them must match when
  // the query has ≥2 — see `searchFullText`'s `options` for the rule. A single
  // shared common word no longer surfaces an unrelated runbook.
  //
  // Project lens: `knowledge_keys` has no project column (pod-wide runbooks by
  // construction), so it cannot be narrowed — `classifySubstrates` therefore
  // keeps the lane only for an explicitly procedural ask under a project lens.
  //
  // SPACE LENS: the repository's workspace lens is "that space's overlay PLUS
  // the pod-wide base" (`wsCondition`). A pod-wide runbook is the caller's own
  // how-to, not a record of the space, so under a space only the space's own
  // keys answer (read wider, then kept, so the floor does not starve).
  const proceduralP = substrates.includes("procedural")
    ? settle(
        knowledgeKeysRepository
          .searchFullText(
            query,
            workspaceId ?? userId,
            workspaceId ? limit * SPACE_LENS_WIDEN : limit,
            {
              // Uncued runbooks join every question (no project lens), so they
              // need a stronger match than a cued how-to ask.
              minMatchedTerms: intent === "procedural" ? 2 : 3,
              ignoreTerms: PROCEDURAL_IGNORED_TERMS,
            }
          )
          .then((rows) =>
            workspaceId
              ? (rows as Array<{ workspaceId?: string | null }>)
                  .filter((r) => r.workspaceId === workspaceId)
                  .slice(0, limit)
              : rows
          )
      )
    : Promise.resolve(null);
  // SPACE LENS: `knowledge_facts` has no space — a remembered fact is the
  // person's, pod-wide. Under a space only a fact drawn FROM a record in that
  // space (`sourceEntityId`) answers; the rest (preferences, tool-run logs,
  // personal notes) stay out of a space-scoped answer.
  const episodicP = substrates.includes("episodic")
    ? settle(
        workspaceId
          ? searchFactsInSpace({
              userId,
              workspaceId,
              projectId,
              query,
              limit,
            })
          : knowledgeRepository.searchFacts({ userId, query, limit })
      )
    : Promise.resolve(null);
  // LIBRARY — what the person kept (owner-floored, same rows as the Library).
  // A failed read is `status:"error"` + `degraded:["library"]`, never an empty
  // block; an index-only failure is `library:text-down` (partial, see above).
  // SPACE LENS: the Library's own space lens (`libraryLensWhere`): only items
  // kept in that space; personal (pod-wide) items stay out.
  const libraryP: Promise<(Settled & { textDown?: boolean }) | null> =
    substrates.includes("library")
      ? searchLibraryForAsk({ userId, query, limit, projectId, workspaceId })
          .then((lane): Settled & { textDown?: boolean } => ({
            status: "ok",
            items: lane.items,
            ...(lane.readTextSearch === "down" ? { textDown: true } : {}),
          }))
          .catch((err): Settled => {
            console.error("[ask] library lane failed:", err);
            return { status: "error", items: [] };
          })
      : Promise.resolve(null);

  // CATALOG — the pod's own HOW (skills, rules, playbooks) through the find
  // door, for a how-to / which-tool question only (`classifySubstrates`). The
  // find door owns the floors and the ranking; this lane only flattens its two
  // blocks into answer items. Both blocks failing is `status:"error"`; one
  // failing keeps the other's items and tags `catalog:partial`.
  const catalogP: Promise<(Settled & { partial?: boolean }) | null> =
    substrates.includes("catalog")
      ? searchCatalogForAsk({
          query,
          userId,
          workspaceId: workspaceId ?? null,
          limit: Math.min(limit, CATALOG_LANE_LIMIT),
        }).catch((err): Settled => {
          console.error("[ask] catalog lane failed:", err);
          return { status: "error", items: [] };
        })
      : Promise.resolve(null);

  // PENDING lane — always runs (the review queue is invisible to every
  // substrate, so no substrate cue could route to it). Best-effort: a scan
  // hiccup degrades to "no pending block", NEVER fails recall — mirrors the
  // orient pending-nudge's try/catch in services/discover/discover.ts.
  // SPACE LENS: only proposals filed in that space (its count also reaches the
  // answer's prose, `prependPendingNotice`).
  const pendingP: Promise<PendingTextMatch[]> = findPendingTextMatches(db, {
    userId,
    query,
    limit: 5,
    ...(workspaceId ? { workspaceId } : {}),
  }).catch((err) => {
    console.error("[ask] pending scan failed (degrading to no block):", err);
    return [];
  });

  // Semantic is the backbone — a failure must surface cleanly (never HTTP 500).
  // We await it separately so the caller gets a degraded answer with status:error
  // instead of a crash. Procedural / episodic are already settle()-wrapped.
  let semantic: RetrieveResult;
  let semanticStatus: AskAnswer["status"] = "ok";
  try {
    semantic = await semanticP;
  } catch (err) {
    console.error("[ask] semantic retrieval failed:", err);
    semantic = {
      entities: [],
      understanding: FALLBACK_UNDERSTANDING,
      // The whole leg errored, so no vector leg ran — reporting "hybrid" would
      // falsely claim the vector half contributed. `degraded:["semantic"]` below
      // already flags the outage; vector-down is a subset of that, not added here.
      source: "typesense",
      vectorDown: false,
      verdict: "empty",
    };
    semanticStatus = "error";
  }

  // PROJECT source (ticket 8e2c7018): the `projects` row is the truth; a twin
  // entity (same id, left by migration 0151) is dropped. Read for the project
  // lens and for every semantic hit that IS a project.
  const askedProjects = projectIdsForAsk(projectId, semantic.entities);
  const project: Settled | null =
    askedProjects.length > 0
      ? await settle(readProjectsForAsk({ userId, projectIds: askedProjects }))
      : null;
  if (project && project.status === "ok" && project.items.length > 0) {
    const answered = new Set(project.items.map((p) => p.id));
    semantic = {
      ...semantic,
      entities: semantic.entities.filter(
        (e) => !answered.has((e as { id?: string }).id)
      ),
    };
  }

  // STRUCTURED substrate — an enumerative, typed listing dispatched through the
  // SAME scoped door entities.list uses. The catalog-resolved profile slug comes
  // from the semantic engine's own type inference (the top inferred profile), so
  // "list my tasks" targets the real `task` slug; no resolved type ⇒ honestly
  // empty (routed but nothing to enumerate).
  let structured: Settled | null = null;
  if (substrates.includes("structured")) {
    const slug = semantic.understanding.profileTypes?.[0];
    structured = slug
      ? await settle(
          structuredLookup({
            profileSlug: slug,
            userId,
            workspaceId,
            projectId,
            status: slug === "task" ? structuredStatus : undefined,
            // Enumeration promises the COMPLETE set, not the recall top-k —
            // "list all my companies" / "how many tasks" must not silently
            // truncate at the semantic limit (review finding S1). 200 is the
            // sanity ceiling, not a relevance cut. A `brief` ask promises a
            // short answer instead, so it reads the caller's limit (B1-b).
            limit: params.detail === "brief" ? limit : Math.max(limit, 200),
            window: params.window ?? null,
          })
        )
      : { status: "ok", items: [] };
  }

  // The structured block leads the answer, so rows the semantic pass also hit
  // come first (in semantic order); the rest keep their createdAt order.
  if (structured && structured.items.length > 1) {
    const rank = new Map(
      semantic.entities.map((e, i) => [(e as { id?: string }).id, i] as const)
    );
    const at = (r: Record<string, unknown>) =>
      rank.get(r.id as string) ?? Number.MAX_SAFE_INTEGER;
    structured = {
      ...structured,
      items: [...structured.items].sort((a, b) => at(a) - at(b)),
    };
  }

  // SPACES hint — where the understood kinds live. Reads the semantic
  // engine's OWN understanding (no second understandQuery call, and nothing
  // here routes capabilities: find-intent.ts forbids that). It marks its own
  // failure as unavailable, so it cannot fail recall.
  // Loaded lazily: space-catalog reads membership through the hub `_shared`
  // module, which pulls the whole hub router graph (and back into this file).
  const spacesP: Promise<AskSpacesHint | undefined> =
    import("../discover/space-catalog.js")
      .then(({ suggestSpacesForKinds }) =>
        suggestSpacesForKinds(userId, semantic.understanding.profileTypes ?? [])
      )
      .catch((): AskSpacesHint => ({ status: "unavailable" }));

  // LIBRARIES pointer — which library to search for this, never a search
  // inside one (D5). It marks its own failure as unavailable, so it cannot
  // fail recall. Loaded lazily, like the spaces hint.
  const librariesP: Promise<AskLibrariesHint | undefined> =
    import("../libraries/discover.js")
      .then(({ suggestLibrariesForAsk }) =>
        suggestLibrariesForAsk({
          userId,
          query,
          hits: semantic.entities as Array<{ id?: unknown }>,
          kinds: semantic.understanding.profileTypes ?? [],
        })
      )
      .catch((): AskLibrariesHint => ({ status: "unavailable" }));

  // QUEUE — a question about the review queue itself. Read from orient's own
  // `startHere` readers (never re-derived here); a failed section reads
  // `unavailable` inside the block, so this cannot fail recall.
  //
  // SPACE LENS: the queue reader has no space (it is the person's whole
  // queue), and a queue answer REPLACES synthesis with its counts. Under a
  // space it is not read: the question is answered from that space's records
  // like any other, never with the pod-wide queue.
  const queueP: Promise<AskQueueBlock | undefined> =
    isQueueQuestion(query) && !workspaceId
      ? import("../discover/start-here.js")
          .then(({ readWaitingOnPerson }) => readWaitingOnPerson(userId))
          .catch((err) => {
            console.error("[ask] queue read failed (no queue block):", err);
            return undefined;
          })
      : Promise.resolve(undefined);

  const [
    procedural,
    episodic,
    library,
    pendingMatches,
    spaces,
    queue,
    cat,
    libraries,
  ] = await Promise.all([
    proceduralP,
    episodicP,
    libraryP,
    pendingP,
    spacesP,
    queueP,
    catalogP,
    librariesP,
  ]);

  const answers: AskAnswer[] = [
    { substrate: "semantic", items: semantic.entities, status: semanticStatus },
  ];
  const degraded: DegradedTag[] = [];
  if (semanticStatus === "error") degraded.push("semantic");
  // Partial degradation: the semantic leg answered but its vector half was down
  // (embedding provider failed), so ranking ran keyword-only. Distinct from a
  // whole-substrate error — surfaced so a caller knows recall was weakened.
  if (semanticStatus === "ok" && semantic.vectorDown)
    degraded.push("semantic:vector-down");
  if (project) {
    answers.push({
      substrate: "project",
      items: project.items,
      status: project.status,
    });
    if (project.status === "error") degraded.push("project");
  }
  if (structured) {
    answers.push({
      substrate: "structured",
      items: structured.items,
      status: structured.status,
    });
    if (structured.status === "error") degraded.push("structured");
  }
  if (procedural) {
    answers.push({
      substrate: "procedural",
      items: procedural.items,
      status: procedural.status,
    });
    if (procedural.status === "error") degraded.push("procedural");
  }
  if (episodic) {
    answers.push({
      substrate: "episodic",
      // Repeated lines and empty tool runs are not sources (episodic-noise).
      items: withoutEpisodicNoise(episodic.items),
      status: episodic.status,
    });
    if (episodic.status === "error") degraded.push("episodic");
  }
  if (library) {
    answers.push({
      substrate: "library",
      items: library.items,
      status: library.status,
    });
    if (library.status === "error") degraded.push("library");
    else if (library.textDown) degraded.push("library:text-down");
  }
  if (cat) {
    answers.push({
      substrate: "catalog",
      items: cat.items,
      status: cat.status,
    });
    if (cat.status === "error") degraded.push("catalog");
    else if (cat.partial) degraded.push("catalog:partial");
  }
  // EFFECTIVE primary = the substrate that actually answered (never one that
  // came back empty). Prefer the cued `intent`; if it's empty, fall back to
  // whatever did answer (procedural → episodic → semantic). Caught by dogfood:
  // "how to deploy" cues procedural, but the deploy runbook is an entity, so
  // procedural was empty and semantic held the answer — primary must say so.
  // `catalog` comes right after `procedural`: a how-to whose runbooks came back
  // empty is answered by the skill or playbook before stale notes.
  const FALLBACK_ORDER = [
    "project",
    "structured",
    "procedural",
    "catalog",
    "episodic",
    "semantic",
    "library",
  ] as const;
  const answered = (s: SubstrateKind): boolean =>
    answers.some(
      (a) => a.substrate === s && a.status === "ok" && a.items.length > 0
    );
  const primary: SubstrateKind = answered(intent)
    ? intent
    : (FALLBACK_ORDER.find(answered) ?? intent);

  // Surface the most-relevant substrate first. Total-order comparator
  // (primary → 0, others → 1); stable sort preserves the natural
  // semantic→structured→procedural→episodic→library order among the rest.
  answers.sort(
    (a, b) =>
      (a.substrate === primary ? 0 : 1) - (b.substrate === primary ? 0 : 1)
  );

  return {
    query,
    // The project source ran (it is not routed by cues): say so.
    routedTo: project ? [...substrates, "project"] : substrates,
    intent,
    primary,
    answers,
    degraded,
    understanding: semantic.understanding,
    verdict: semantic.verdict,
    lens,
    ...(semantic.comparison ? { comparison: semantic.comparison } : {}),
    // Distinct, labeled block — NEVER folded into `answers`. Present only when
    // the caller has matching pending captures of their own.
    ...(pendingMatches.length
      ? { pending: { notice: PENDING_NOTICE, matches: pendingMatches } }
      : {}),
    ...(spaces ? { spaces } : {}),
    ...(libraries ? { libraries } : {}),
    ...(queue ? { queue } : {}),
  };
}

/** How many skill/rule and playbook rows the catalog lane carries, each. */
const CATALOG_LANE_LIMIT = 5;

/**
 * The catalog lane: `findByIntent` over `skills` + `playbooks`, flattened into
 * answer items (`{ id, kind, name, description, ref?, open }` — `name` is what
 * synthesis titles a source by). Skills first (their block is the find door's
 * own order), then playbooks.
 */
async function searchCatalogForAsk(args: {
  query: string;
  userId: string;
  workspaceId: string | null;
  limit: number;
}): Promise<Settled & { partial?: boolean }> {
  const { findByIntent } = await import("../capabilities/find-intent.js");
  const { openLink } = await import("../../utils/deep-links.js");
  // Each arm on its own: find lets a playbooks read throw, and that must not
  // take the skills block down with it.
  const [skills, playbooks] = await Promise.all([
    findByIntent({
      intent: args.query,
      userId: args.userId,
      workspaceId: args.workspaceId,
      catalogs: ["skills"],
      limit: args.limit,
    })
      .then((r) => r.skills ?? { error: "skills catalog not searched" })
      .catch((err: unknown) => ({ error: String(err) })),
    findByIntent({
      intent: args.query,
      userId: args.userId,
      workspaceId: args.workspaceId,
      catalogs: ["playbooks"],
      limit: args.limit,
    })
      .then((r) => r.playbooks ?? null)
      .catch(() => null),
  ]);

  const items: Record<string, unknown>[] = [];
  const skillsOk = "matches" in skills;
  if (skillsOk) {
    for (const m of skills.matches) {
      items.push({
        id: m.id,
        kind: m.kind,
        name: m.title,
        ...(m.why ? { description: m.why } : {}),
        ...(m.ref ? { ref: m.ref } : {}),
        open: m.open,
      });
    }
  }
  if (playbooks) {
    for (const c of playbooks.candidates) {
      items.push({
        id: c.id,
        kind: "playbook",
        name: c.name,
        description: c.reason,
        open: openLink(c.id),
      });
    }
  }
  if (!skillsOk && !playbooks) return { status: "error", items: [] };
  return {
    status: "ok",
    items: args.workspaceId
      ? await keepSpaceOwnCatalog(
          items,
          args.workspaceId,
          skillsOk ? skills : null
        )
      : items,
    ...(!skillsOk || !playbooks ? { partial: true } : {}),
  };
}

/** How much wider a lane reads under a space lens before keeping its rows. */
const SPACE_LENS_WIDEN = 3;

/**
 * SPACE LENS for the catalog lane. The find door reads a space as "the
 * space's skills PLUS every pod- and user-tier skill and rule" (the skills
 * door's three tiers) and playbooks likewise: right for "which tool fits",
 * wrong for a space-scoped ANSWER, where the person's own rules would be cited
 * as sources about the space (report fd03bd6d). Under a space only what
 * belongs to it answers: a skill or rule stored in it, a playbook stored in
 * it. The rest stays reachable through `synap_find` / `synap_load_skill`.
 */
async function keepSpaceOwnCatalog(
  items: Record<string, unknown>[],
  workspaceId: string,
  skills: { matches: Array<{ id: string; workspaceId?: string | null }> } | null
): Promise<Record<string, unknown>[]> {
  const skillSpace = new Map(
    (skills?.matches ?? []).map((m) => [m.id, m.workspaceId ?? null] as const)
  );
  const playbookIds = items
    .filter((i) => i.kind === "playbook")
    .map((i) => i.id as string);
  const playbookSpace = new Map<string, string | null>();
  if (playbookIds.length > 0) {
    const rows = await db
      .select({
        id: playbooksTable.id,
        workspaceId: playbooksTable.workspaceId,
      })
      .from(playbooksTable)
      .where(inArray(playbooksTable.id, playbookIds));
    for (const r of rows) playbookSpace.set(r.id, r.workspaceId ?? null);
  }
  return items.filter((i) => {
    const id = i.id as string;
    const space =
      i.kind === "playbook" ? playbookSpace.get(id) : skillSpace.get(id);
    return space === workspaceId;
  });
}

/**
 * The episodic lane under a space lens: the caller's remembered facts whose
 * source record is in the space (`entityIdsInSpace`). Read wider than `limit`
 * so the space filter does not starve the lane.
 */
async function searchFactsInSpace(args: {
  userId: string;
  workspaceId: string;
  projectId?: string | null;
  query: string;
  limit: number;
}): Promise<unknown[]> {
  const facts = (await knowledgeRepository.searchFacts({
    userId: args.userId,
    query: args.query,
    limit: args.limit * SPACE_LENS_WIDEN,
  })) as Array<{ sourceEntityId?: string | null }>;
  const sources = facts
    .map((f) => f.sourceEntityId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  const inSpace = await entityIdsInSpace(
    sources,
    args.userId,
    args.workspaceId,
    args.projectId
  );
  return facts
    .filter((f) => f.sourceEntityId && inSpace.has(f.sourceEntityId))
    .slice(0, args.limit);
}
