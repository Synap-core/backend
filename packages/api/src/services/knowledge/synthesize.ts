/**
 * synthesizeAnswer — shared retrieve→synthesize pipeline used by BOTH:
 *   - POST /knowledge/answer  (hub-protocol REST handler)
 *   - synap_ask MCP tool      (MCP adapter)
 *
 * Takes the raw `AskResult.answers` blocks, builds a compact context string,
 * calls the IS `/api/knowledge/answer` synthesis endpoint, and returns a
 * uniform result object. Falls back gracefully when the IS is unavailable.
 *
 * Callers own the HTTP response layer (c.json / return ok) — this function
 * returns a plain object so behaviour at both call sites stays byte-identical.
 */

import { maskAnswer } from "../../access/hidden-fields.js";
import type { AskAnswer } from "./ask.js";
import { describeQueue, type AskQueueBlock } from "./queue-question.js";
import { supersededByOf } from "./superseded.js";
import { whatIsThere, type WhatIsThereInput } from "./what-is-there.js";
import { createLogger } from "@synap-core/core";
import { getDefaultActiveService } from "../../utils/intelligence-routing.js";
import { isCallBudgetMs } from "@synap/intelligence-client";
import {
  segmentPassages,
  type Passage,
} from "@synap-core/markdown-core/sections";
import {
  CpuTaskError,
  segmentPassagesInWorker,
} from "@synap/jobs/utils/cpu-pool.js";
import { excerptByQuery } from "../../utils/section-excerpt.js";
import {
  classifyAiFailure,
  extractFailureEnvelope,
  type AiFailureClass,
} from "../../utils/ai-failure.js";
import type { IsFailureEnvelope } from "@synap-core/types";

const logger = createLogger({ module: "knowledge-synthesize" });

export interface SynthesisSource {
  substrate: string;
  id: string;
  title: string;
  /**
   * The attached document's id, when this is an entity row whose body lives in
   * a document (the semantic substrate is made of such rows). ABSENT (never
   * null) when the row has none, as library and procedural items never do, so a
   * caller can `synap_get_document` it without first fetching the entity to
   * learn the id.
   */
  documentId?: string;
}

/**
 * A short passage of a runbook the answer would have been composed from,
 * returned when synthesis did not run ({@link SynthesisResult.excerpts}).
 */
export interface SynthesisExcerpt extends SynthesisSource {
  /** The runbook's opening, at most {@link DEGRADED_EXCERPT_CHARS} chars. */
  text: string;
}

/** How many runbooks a failed synthesis quotes, best match first. */
export const DEGRADED_EXCERPTS_MAX = 3;
/** The longest passage quoted from each. */
export const DEGRADED_EXCERPT_CHARS = 600;

/**
 * A retrieved record that was REPLACED (`properties.supersededBy` set, read by
 * the one predicate `supersededByOf`). It is not fed to the answer and not
 * listed in `sources`: a replaced fact presented as current is how an agent
 * reported a stale cause as today's diagnosis. It does not vanish either: it
 * is listed here with the id of its replacement, the door to the current
 * record (`synap_get_entity` on `supersededBy`), and the context tells the
 * model it was left out and by what it was replaced.
 */
export interface SupersededSource extends SynthesisSource {
  /** The id of the record that replaced this one. */
  supersededBy: string;
}

/**
 * What the context budget left OUT — and, crucially, WHICH items.
 *
 * `omitted`/`total` alone told a caller only that its answer was partial, with
 * no door to complete it: the agent read "16 of 20 items are not shown" and had
 * no cursor, no id and no follow-up call. `omittedSources` closes that — every
 * dropped item's `{substrate, id, title}` (plus `documentId` when the row has
 * one), the SAME shape `sources` already carries, so the agent completes the
 * answer with a tool it already has
 * (`synap_get_entity` / `synap_get_entities` on those ids). No cursor and no
 * server-side paging state: the ids were already computed before the budget
 * check ran, so naming them costs nothing new.
 *
 * `omittedSources.length` can be SHORTER than `omitted`: an item with no `id`
 * is counted as dropped but cannot be offered as a fetchable source — the same
 * rule `sources` already follows (it admits only id-bearing rows).
 */
export interface SynthesisTruncation {
  omitted: number;
  total: number;
  omittedSources: SynthesisSource[];
}

/**
 * How much answer a caller wants from the knowledge answer door (decision B9a).
 * - `full` (default): the provenance-rich synthesis every human surface reads.
 * - `brief`: a short lookup answer (a few sentences, no capture suggestions) —
 *   for agents, which paid up to ~2,000 tokens per `synap_ask`.
 * - `sources`: no synthesis at all — the ranked `{substrate, id, title}` list,
 *   no model call, no spend. `answer` is `null` and there is no `error`.
 * ONE list; every door (MCP, Hub REST, tRPC) validates against it.
 */
export const ASK_DETAILS = ["sources", "brief", "full"] as const;
export type AskDetail = (typeof ASK_DETAILS)[number];

export interface SynthesisResult {
  answer: string | null;
  /**
   * Which answer this IS — present whenever the door did not fail. Read from
   * what HAPPENED, never echoed from the request: an IS that predates `brief`
   * ignores it and answers in full, and this then says `full`. Absent with
   * `error` (no answer was produced at all).
   */
  detail?: AskDetail;
  sources: SynthesisSource[];
  /** Which substrates were queried (forwarded from AskResult). */
  routedTo: string[];
  /** Present only on IS unavailability — callers surface sources instead. */
  error?: "synthesis_unavailable";
  /**
   * WHY synthesis was unavailable, classified from the real error by the one
   * failure door (utils/ai-failure.ts). Present only alongside `error`, so a
   * caller can tell the user "the provider is out of credit, retrying will not
   * help" instead of inventing a temporary outage.
   */
  failureClass?: AiFailureClass;
  /**
   * The IS failure envelope behind `failureClass`, when the IS sent one.
   * Kept beside the class because it carries what the class cannot: the
   * payer action the IS resolved for THIS caller (`top_up`, `ask_admin`, …).
   * A door hands it to `describeAiFailure` (its `envelope` option) so the
   * words end with that action; no door publishes it as a field.
   */
  failure?: IsFailureEnvelope;
  /**
   * Present only alongside `error`, and only when runbooks matched: short
   * excerpts of the `procedural` sources (`knowledge_keys` runbooks) the
   * answer would have been composed from, best match first, at most
   * {@link DEGRADED_EXCERPTS_MAX} of {@link DEGRADED_EXCERPT_CHARS} chars. An
   * agent keeps its guidance exactly when AI is down.
   *
   * Reach: each excerpt is an item of `sources`, quoted from the same
   * retrieved row whose title `sources` already lists and whose body this
   * call would have sent to the IS to answer THIS caller. It is drawn from
   * the `answers` the door's `ask()` read under the caller's lens and key
   * grant, never re-read: no row reaches an excerpt that the caller's answer
   * could not already have been built from.
   */
  excerpts?: SynthesisExcerpt[];
  /**
   * Present ONLY when the context budget dropped retrieved items — mirrors the
   * `error`/`failureClass` "present only when it happened" convention above.
   * Machine-detectable, unlike the prose `[NOTICE]` line inside `context`:
   * that notice only reaches the reader if the model chooses to repeat it, and
   * is lost entirely when the IS call fails (the catch branch below still
   * populates this field, since `buildSynthesisContext` runs before any
   * network call — the omission is real whether or not synthesis succeeded).
   */
  truncated?: SynthesisTruncation;
  /**
   * Present ONLY when retrieval matched replaced records — see
   * {@link SupersededSource}. Like `truncated`, it is computed before any
   * network call, so it rides on every path, `detail: "sources"` included.
   */
  superseded?: SupersededSource[];
}

/**
 * HARD CONTRACT WITH THE CALLEE — do NOT raise without raising the IS first.
 *
 * The IS synthesis route validates its body with
 * `context: z.string().max(20000)`
 * (`intelligence-hub/src/routes/knowledge-answer.ts`). This constant sat at
 * 40_000, so any context between 20k and 40k chars was built, sent, and
 * rejected by zod with HTTP 400 — which `classifyAiFailure` (correctly) reports
 * as `bad_request` / `retryable: false`. The user saw "synthesis_unavailable"
 * with a non-retryable failure and no answer at all.
 *
 * Measured on the team pod, `ask "list our clients"` (34 sources) built a
 * 29,670-char context → guaranteed 400. The same pod's `ask "what is PeerPesa"`
 * (8 sources) synthesized fine. Nothing but size differed.
 *
 * The two constants are a cross-repo pair with no shared source of truth, so
 * this one is pinned to the SMALLER of the two and the overflow is reported to
 * the model (see `TRUNCATION_NOTICE`) instead of dropped in silence.
 */
const MAX_CONTEXT_CHARS = 20_000;
/**
 * Chars reserved inside the budget so the truncation notice itself can always
 * be appended — a notice that got budget-dropped would defeat its own purpose.
 *
 * Raised from 200 → 300 to make room for `buildTruncationNotice`'s omitted-item
 * NAMES (previously just a count: "8 of 20 items were omitted", which tells the
 * model NOTHING was retrievable when in fact it was retrieved and only failed to
 * fit — the model then says "I couldn't find that" instead of "I found X but
 * could not read it"). `buildTruncationNotice` hard-slices to this reserve
 * regardless, so the 20k IS cap can never be exceeded even if this constant is
 * ever under-sized for its own template.
 */
const TRUNCATION_NOTICE_RESERVE = 300;
/** How many omitted item titles the truncation notice names before "+N more". */
const TRUNCATION_NOTICE_MAX_NAMES = 3;
/** Per-name slice inside the truncation notice — keeps the notice bounded even
 * when a source title is itself very long. */
const TRUNCATION_NOTICE_TITLE_CHARS = 30;
/**
 * Chars reserved for the SUPERSEDED notice, taken from the budget ONLY when a
 * replaced record was retrieved — so a result with none builds exactly the
 * context it built before. Room for 3 named pairs (two 30-char titles, or a
 * title and a 36-char id) plus the newline that joins it; `buildSupersededNotice`
 * hard-slices to it.
 */
const SUPERSEDED_NOTICE_RESERVE = 400;
/** How many replaced items the superseded notice names before "+N more". */
const SUPERSEDED_NOTICE_MAX_NAMES = 3;
/** Per-snippet-field slice — generous enough to carry a real body/verdict/
 * conclusion instead of the old 300-char stub, while MAX_CONTEXT_CHARS still
 * bounds the total context sent to the IS. */
const MAX_FIELD_CHARS = 1500;
/**
 * An attached document BODY (`content`) gets this much, chosen for the
 * question: a body that fits is sent whole; a longer one is cut into its
 * passages (markdown-core `segmentPassages`: sections, ~2,000 chars each) and
 * sends an OUTLINE plus the passages the question's words point at
 * (`excerptByQuery`, the judge's excerpt rule).
 *
 * It used to be `MAX_FIELD_CHARS` from the top: an answer past char ~1,500 of
 * a 2k-15k-word note never reached the model, which then said the note did
 * not hold it (evidence c453a66b). 4,000 holds one full passage (or two
 * typical ones) plus the outline; `MAX_CONTEXT_CHARS` still bounds the total,
 * and the loop below still drops whole items that do not fit.
 */
const MAX_BODY_EXCERPT_CHARS = 4_000;
/**
 * Procedural rows (`knowledge_keys`) get a LARGER slice than an entity field.
 *
 * Measured, not guessed: with `MAX_FIELD_CHARS`, asking the pod "why is the
 * cost chokepoint in buildClient and not callCascade?" returned the runbook's
 * opening (what was built) and then said "the context does not explicitly
 * explain WHY" — because the WHY section sits ~1,800 chars into a ~4,000-char
 * note. A curated runbook is a whole document written to be recalled, not one
 * field of a record, and the answer-bearing part is routinely NOT the opening.
 * Procedural hits are also few (single digits) where entity hits are many, so
 * the extra budget lands where it buys the most and costs the least.
 *
 * `MAX_CONTEXT_CHARS` still bounds the total; it was raised alongside this so
 * a couple of long runbooks cannot silently push every other source out of the
 * context window (the loop DROPS remaining items once the cap is hit — a
 * budget too large is its own failure mode, just a quieter one).
 */
const MAX_PROCEDURAL_CHARS = 6_000;
/**
 * Max procedural (`knowledge_keys`) rows ADMITTED into the context, independent
 * of the byte budget below. `MAX_PROCEDURAL_CHARS` alone doesn't bound how many
 * runbooks get in — three of them (3 × ~6,100 chars incl. title/prefix
 * overhead ≈ 18,300) consume 93% of the ~19,700-char budget (`MAX_CONTEXT_CHARS
 * - TRUNCATION_NOTICE_RESERVE`), leaving ~1,400 chars — less than ONE entity
 * entry (title + `content: `-slice ≈ 1,565 chars at `MAX_FIELD_CHARS`) — for
 * every semantic/structured/episodic hit combined. That is the same starvation
 * bug 1a fixes for a single long item, just caused by several medium ones.
 *
 * 2, not 3: capped at 2 rows (2 × ~6,100 ≈ 12,200), the remaining ~7,500 chars
 * (≈38% of budget) still fits ~4-5 entity entries — real room for the other
 * substrates, where 3 rows leaves essentially none. Procedural hits are also
 * few per query (single digits, usually 1-2 relevant runbooks) per the
 * measurement note above `MAX_PROCEDURAL_CHARS` — 2 covers the common case
 * without reintroducing the starvation the cap exists to prevent.
 *
 * Does NOT apply to the rank-1 protected item (see `admittedFirst` below): if
 * the single highest-ranked result happens to be procedural, excluding it via
 * this cap would reintroduce the exact "rank-1 dropped" bug 1a fixes.
 */
const MAX_PROCEDURAL_ROWS = 2;
/**
 * JSONB `properties` keys known to hold LONG-FORM prose, so they get the full
 * `MAX_FIELD_CHARS` budget first.
 *
 * THIS IS A PRIORITY ORDER, NOT AN ALLOWLIST — and the distinction is the
 * whole bug. It used to be the only way a `properties` value reached the
 * model, which made `ask()` blind to every key a USER-DEFINED kind actually
 * stores its substance under.
 *
 * MEASURED, live 2026-09-21: asked "what is Synap's branding — colors, logo,
 * voice, tagline?", `ask()` retrieved exactly the right rows (`Synap Brand
 * Identity`, `Synap Color Usage Rule`, `Spine & Flow Token Set`) and then
 * answered "the actual colour values are not included in the provided
 * context", "no brand voice guidelines are present", "no formal tagline".
 * Every one of those facts was in the retrieved rows — under `rule-content`,
 * `brand-tagline`, `voice-tone-descriptors`, `color-usage`. None of those six
 * literals matched, so the values were dropped before synthesis and the model
 * truthfully reported an absence that did not exist.
 *
 * The failure SCALES WITH SCHEMA QUALITY, which is why it matters: a kind
 * modelled with well-named domain fields is MORE invisible than a sloppy one
 * that happens to dump everything into `content`. That is the reverse of the
 * product's promise.
 *
 * Same defect class this codebase already names: a hand-maintained set
 * standing in for a derivable one. The derivable source is the kind's own
 * property defs — the pod knows these keys, it defined them.
 */
const PROPERTY_TEXT_KEYS = [
  "content",
  "conclusion",
  "description",
  "summary",
  "body",
  "notes",
];

/**
 * Per-field cap for properties OUTSIDE the long-form list above. Matches the
 * cap the top-level string fallback already uses, so a wide property bag
 * cannot crowd out the long-form body.
 */
const MAX_OTHER_PROPERTY_CHARS = 300;

/**
 * Ceiling on snippet fragments per record. Pre-existing behaviour (the
 * top-level fallback stopped at 8); applied to the property scan too so a
 * 40-key bag cannot blow the context budget.
 */
const MAX_SNIPPET_BITS = 8;

/**
 * Lead with an honest acknowledgment when the caller has matching pending
 * capture proposals — WITHOUT fabricating their content as fact. Guarded by a
 * substring check so we never double-prepend if the IS's own answer already
 * surfaced them.
 *
 * MUST come first, not last: `data.answer` is free-text generated by the IS
 * LLM (no hardcoded/flagged "nothing found" string exists to detect — see
 * `/api/knowledge/answer`'s system prompt), so a "no information found" style
 * opener is common and indistinguishable from real content by string-matching
 * alone. Appending the pending note AFTER such an opener meant the reader saw
 * "nothing" first and only self-corrected afterward. Leading with it instead
 * means a pending-only result never reads as a flat "no information found",
 * whether or not the IS's own text happened to be empty-shaped.
 */
/**
 * Prepend a DEGRADATION notice, for the same reason `prependPendingNotice`
 * exists one function below: the IS composes `answer` from `answers` alone and
 * never sees the retrieval envelope, so a half-dead substrate produced a
 * fluent, confident answer built on whatever happened to survive.
 *
 * Measured, live: with `degraded: ["semantic:vector-down"]` exactly ONE source
 * matched — an unrelated engineering note — and the synthesis answered a
 * question about twelve business bets from it, formatted and plausible, with
 * nothing in the prose indicating the retrieval layer was down. The signal was
 * present and CORRECT in the envelope the whole time; only the sentence the
 * agent actually reads was silent.
 *
 * This is the third variant of one class across four external test passes
 * (answered-when-absent, failed-honestly, half-failed-silently). The class is:
 * every degradation signal must reach the PROSE, not just the envelope.
 *
 * Leading, not trailing — same rationale as the pending notice: the reader
 * must see the caveat before the content it qualifies.
 */
/**
 * The degradation, as ONE plain sentence a person reads: never a raw tag
 * ("semantic:vector-down") or a "DEGRADED" shout (review 86f14e8d, K21).
 */
export function degradedSentence(degraded: string[]): string {
  const onlyMeaning = degraded.every((d) => d === "semantic:vector-down");
  return onlyMeaning
    ? "The search by meaning was unavailable, so this answer may miss related material."
    : "Part of the search was unavailable, so this answer may be incomplete.";
}

/**
 * The first line of a reply when part of the search did not run (`degraded`),
 * else undefined. For an agent: with no prose answer the tag alone was read as
 * "the pod has none". It names what can be read without search (`whatIsThere`),
 * or the kind the caller itself asked for; never a kind guessed from the
 * question, whose empty list read as "there is none".
 */
export async function partialSearchNotice(
  degraded: readonly string[] | undefined,
  /** Who asks what; `kind` only when the caller named one. */
  asked: WhatIsThereInput & { kind?: string },
  door: "mcp" | "hub"
): Promise<string | undefined> {
  if (!degraded?.length) return undefined;
  const what = degraded.every((d) => d === "semantic:vector-down")
    ? "Search by meaning is not available on this pod right now."
    : "Part of this search did not run.";
  const list = (kind: string) =>
    door === "mcp"
      ? `synap_get_entities({ profileSlug: "${kind}" })`
      : `GET /api/hub/entities?profileSlug=${encodeURIComponent(kind)}`;
  const nothing = `${what} An empty or short answer does not mean there is nothing`;
  if (asked.kind)
    return `${nothing}: before you say so, look with ${list(asked.kind)}.`;
  const there = await whatIsThere(asked, door);
  if (there) return `${nothing}: before you say so, read it. ${there}`;
  return `${nothing}: before you say so, look with ${list("<kind>")}, with a kind from ${door === "mcp" ? "synap_list_profiles" : "GET /api/hub/profiles"}.`;
}

function prependDegradedNotice(answer: string, degraded: string[]): string {
  if (degraded.length === 0) return answer;
  // Do not double-announce if the model already hedged about the outage.
  if (/degrad|unavailable|could not search|retrieval (is )?down/i.test(answer))
    return answer;
  return `${degradedSentence(degraded)}\n\n${answer}`;
}

/**
 * The answer without that leading sentence, for a surface that draws its own
 * notice from `degraded[]` (the command bar's answer panel): said once, not in
 * the prose and in the box. The exact inverse of the prepend above.
 */
export function withoutDegradedNotice<
  T extends { answer?: string | null; degraded?: string[] },
>(result: T): T {
  if (!result.answer || !result.degraded?.length) return result;
  const lead = `${degradedSentence(result.degraded)}\n\n`;
  return result.answer.startsWith(lead)
    ? { ...result, answer: result.answer.slice(lead.length) }
    : result;
}

/**
 * The IS answered 200 with no text (a length cut-off, a refusal that left no
 * content). That is a failed synthesis, not an answer: `prependPendingNotice`
 * would otherwise turn "" into a reply that is only the pending notice.
 */
class EmptySynthesisError extends Error {
  constructor() {
    super("IS answer was empty");
  }
}

function prependPendingNotice(answer: string, pendingCount: number): string {
  if (pendingCount <= 0 || /pending/i.test(answer)) return answer;
  const plural = pendingCount === 1 ? "" : "s";
  const verb = pendingCount === 1 ? "matches" : "match";
  return (
    `${pendingCount} pending proposal${plural} already ${verb} this — not yet ` +
    `in the graph; review them before treating this as unknown, and do NOT ` +
    `re-capture. ${answer}`
  );
}

/**
 * Build context + sources from retrieved answer blocks, then call the IS
 * synthesis endpoint. Returns a SynthesisResult regardless of IS availability.
 */
/**
 * Build the model-facing context block + the source list from raw substrate
 * answers. Extracted PURE (no network, no db) so the field-budget contract is
 * testable directly — the same reason `shapeAgentSpend` is pure in the event
 * repository. `synthesizeAnswer` is otherwise an IS round-trip and cannot be
 * asserted on cheaply.
 */
/**
 * How OLD a retrieved item is, who wrote it, and whether anyone re-verified it.
 *
 * Why this exists: on 2026-09-22 an agent asked the pod why an entity write was
 * failing, `ask` returned a `knowledge` gotcha authored by an AI agent on
 * 2026-06-08, and the synthesized answer opened *"yes — this is a confirmed
 * gotcha"*. The note described a DIFFERENT failure (a 500 from sending the
 * wrong userId; the live one was a 400 from sending none), and the agent
 * reported its stale cause to the founder as today's diagnosis — recommending
 * the OPPOSITE of the correct fix.
 *
 * The row carried its own age and author the whole time; the context string
 * just never showed them, so the model could not distinguish a fact measured
 * this morning from a guess recorded in June. Provenance goes in the entry
 * PREFIX — always visible, never crowded out by the snippet budget.
 *
 * `lastVerifiedAt` is read when present (a property a pod may add to its
 * `knowledge` kind via `synap_define_kind`); its ABSENCE is stated rather than
 * assumed to mean fresh.
 */
export function describeItemProvenance(
  rec: Record<string, unknown>,
  now: Date = new Date()
): string | null {
  const asDate = (v: unknown): Date | null => {
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
    if (typeof v !== "string" || !v.trim()) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const ago = (d: Date): string => {
    const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
    if (days < 0) return "dated in the future";
    if (days === 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 30) return `${days}d ago`;
    if (days < 365) return `${Math.floor(days / 30)}mo ago`;
    return `${Math.floor(days / 365)}y ago`;
  };

  const created = asDate(rec.createdAt);
  // The row's LAST CHANGE, not just its birth: a record created in June and
  // rewritten today is today's content. Only a material gap counts — `updatedAt`
  // is stamped at insert too, a few ms after `createdAt`. Who made the update is
  // NOT stored (`entities` carries only the creator's `agentUserId`/
  // `createdByKind`, no updater column), so the label never names an updater.
  const updatedRaw = asDate(rec.updatedAt);
  const updated =
    created && updatedRaw && updatedRaw.getTime() - created.getTime() > 60_000
      ? updatedRaw
      : null;
  const props =
    rec.properties && typeof rec.properties === "object"
      ? (rec.properties as Record<string, unknown>)
      : {};
  // KEY-SHAPE TOLERANT on purpose. `slugifyPropertyKey` lowercases a camelCase
  // key WITHOUT inserting a separator, so declaring `lastVerifiedAt` through
  // `synap_define_kind` stores the DEF as `lastverifiedat` (measured
  // 2026-09-22) — while a writer may put the VALUE under the camelCase key it
  // authored, or a hyphenated variant. Reading one spelling would have made
  // this field look permanently unset, which is the exact defect class this
  // whole change exists to remove.
  const pick = (bag: Record<string, unknown>): unknown => {
    for (const [k, v] of Object.entries(bag)) {
      if (k.toLowerCase().replace(/[-_]/g, "") === "lastverifiedat") return v;
    }
    return undefined;
  };
  const verified = asDate(pick(props) ?? pick(rec));

  const bits: string[] = [];
  if (created) {
    bits.push(
      updated
        ? `created ${ago(created)}, last updated ${ago(updated)}`
        : `recorded ${ago(created)}`
    );
  }
  // `createdByKind` is the row's own attribution; an agent-authored claim is
  // an OPINION a model wrote down, not an observation the product made.
  // When the row was later updated this attribution is the CREATOR's, so it is
  // worded as such — the updater is unknown and must not inherit the label.
  const by = updated ? "created by" : "by";
  if (rec.createdByKind === "ai_agent" || rec.agentUserId) {
    bits.push(`${by} an AI agent`);
  } else if (rec.createdByKind === "human") {
    bits.push(`${by} the user`);
  }
  if (verified) {
    bits.push(`last verified ${ago(verified)}`);
  } else if (updated) {
    // An update is not a verification (nothing here records one), but "never
    // re-verified" would read as "untouched since creation" — which is false.
    bits.push("no verification date recorded");
  } else if (created) {
    // EMPTY and UNKNOWN are different facts — say which this is.
    bits.push("never re-verified");
  }
  return bits.length > 0 ? bits.join(", ") : null;
}

/** A long body's passages, cut ahead (`cutLongBodies`), or why the cut failed. */
type BodyCut = Passage[] | CpuTaskError;

/**
 * Cut every body too long to send whole, OFF the event loop (the CPU pool,
 * `@synap/jobs/utils/cpu-pool.js`): `segmentPassages` costs ~1-2 s per MB of
 * markdown and a context holds many 64 KB bodies, on the request thread of an
 * ask. Keyed by the body itself. A failed cut is kept as its error, so the
 * excerpt says what it left out.
 */
async function cutLongBodies(
  answers: AskAnswer[]
): Promise<Map<string, BodyCut>> {
  const bodies = new Set<string>();
  for (const block of answers) {
    if (block.status !== "ok") continue;
    for (const item of block.items) {
      const content = (item as Record<string, unknown>).content;
      if (
        typeof content === "string" &&
        content.length > MAX_BODY_EXCERPT_CHARS
      )
        bodies.add(content);
    }
  }
  const cuts = new Map<string, BodyCut>();
  await Promise.all(
    [...bodies].map(async (body) => {
      try {
        cuts.set(body, await segmentPassagesInWorker(body));
      } catch (err) {
        if (!(err instanceof CpuTaskError)) throw err;
        cuts.set(body, err);
      }
    })
  );
  return cuts;
}

/**
 * A document body for the context: whole when it fits, else the passages the
 * question ranks highest under an outline (see `MAX_BODY_EXCERPT_CHARS`).
 * Each section runs to the next passage's start, so concatenated they ARE the
 * body and every gap mark counts what it hides.
 */
function bodyExcerpt(body: string, question: string, cut?: BodyCut): string {
  if (body.length <= MAX_BODY_EXCERPT_CHARS) return body;
  if (cut instanceof Error) {
    // The cut did not finish: the opening, and the reason the rest is not
    // here — never the opening passed off as the whole body.
    return `${body.slice(0, MAX_BODY_EXCERPT_CHARS)}\n[the remaining ${body.length - MAX_BODY_EXCERPT_CHARS} characters of this body were left out: ${cut.message}]`;
  }
  const passages = cut ?? segmentPassages(body);
  const sections = passages.map((p, i) => ({
    label: p.heading,
    text: body.slice(
      i === 0 ? 0 : p.start,
      passages[i + 1]?.start ?? body.length
    ),
  }));
  return excerptByQuery(
    body,
    sections,
    MAX_BODY_EXCERPT_CHARS,
    question,
    "this question"
  );
}

/** A retrieved item's human name, from whichever field its substrate carries. */
function itemTitle(rec: Record<string, unknown>, id: string): string {
  return (
    (typeof rec.name === "string" && rec.name) ||
    (typeof rec.title === "string" && rec.title) ||
    (typeof rec.claim === "string" && rec.claim) ||
    (typeof rec.fact === "string" && rec.fact) ||
    (typeof rec.content === "string" && rec.content) ||
    // Procedural rows (knowledge_keys) carry NONE of the above — their
    // human name is `key` ("namespace:slug"). Without this they fell all
    // the way through to the raw UUID, so every runbook source rendered as
    // an opaque id the reader (and the model) could not identify.
    (typeof rec.key === "string" && rec.key) ||
    id ||
    "(item)"
  );
}

/**
 * Split the replaced records out of the answer blocks, BEFORE anything counts
 * or ranks them: a replaced record is not a source, does not take the rank-1
 * protection, and is not an "omitted" item of the truncation notice. Blocks
 * with no replaced record are returned as the same objects.
 */
function splitSuperseded(answers: AskAnswer[]): {
  current: AskAnswer[];
  superseded: SupersededSource[];
} {
  const superseded: SupersededSource[] = [];
  const current = answers.map((block) => {
    if (block.status !== "ok") return block;
    const items = block.items.filter((item) => {
      const rec = item as Record<string, unknown>;
      const supersededBy = supersededByOf(rec);
      if (!supersededBy) return true;
      const id = typeof rec.id === "string" ? rec.id : "";
      superseded.push({
        substrate: block.substrate,
        id,
        title: itemTitle(rec, id),
        supersededBy,
      });
      return false;
    });
    return items.length === block.items.length ? block : { ...block, items };
  });
  return { current, superseded };
}

export function buildSynthesisContext(
  answers: AskAnswer[],
  /** The question asked: what a long body's passages are chosen by. */
  question = "",
  /**
   * Long bodies already cut off the event loop (`cutLongBodies`). A body
   * missing from it is cut inline (a direct caller, a test).
   */
  cuts?: ReadonlyMap<string, BodyCut>
): {
  sources: SynthesisSource[];
  context: string;
  /** Present only when items were dropped — see `SynthesisResult.truncated`. */
  truncated?: SynthesisTruncation;
  /** Present only when replaced records matched — see `SupersededSource`. */
  superseded?: SupersededSource[];
} {
  const { current, superseded } = splitSuperseded(answers);
  const sources: SynthesisSource[] = [];
  const contextParts: string[] = [];
  let contextLen = 0;
  /**
   * Retrieved items that did NOT fit the budget. Counted, not ignored: the
   * structured lane deliberately over-fetches (`ask.ts` forces `limit >= 200`
   * because "enumeration promises the COMPLETE set"), so a budget cut can
   * silently turn a complete list into a partial one. Reporting the shortfall
   * lets the model say "showing N of M" instead of presenting a truncated list
   * as exhaustive — the same honesty rule the failure path already follows.
   */
  let omitted = 0;
  /** Titles of omitted items, in omission order — named in the notice below so
   * the model can say "I found X but could not read it" instead of "I couldn't
   * find that". */
  const omittedTitles: string[] = [];
  /**
   * The omitted items themselves, as FETCHABLE sources — the machine-readable
   * half of the prose notice. Built at the same three drop sites that increment
   * `omitted`, so the list and the count can never drift apart.
   */
  const omittedSources: SynthesisSource[] = [];
  const budget =
    MAX_CONTEXT_CHARS -
    TRUNCATION_NOTICE_RESERVE -
    (superseded.length > 0 ? SUPERSEDED_NOTICE_RESERVE : 0);
  let totalItems = 0;
  /**
   * Rank-1 protection: the loop below admits by FIT, not RANK, so without this
   * a short low-ranked item could be admitted ahead of a long high-ranked one —
   * the single most-relevant retrieved item could be the one item dropped.
   * `answers` is primary-substrate-first and each block's items are already
   * rank-ordered (`ask.ts`), so the very first item this loop sees is the
   * single highest-ranked retrieved item across the whole result — admit it
   * unconditionally, before any budget check.
   *
   * Provably safe against the 20k IS cap: the largest field slice is
   * MAX_PROCEDURAL_CHARS (6,000) plus a handful of MAX_FIELD_CHARS (1,500)
   * slices, well under the ~19.7k budget — EXCEPT `title` itself is NOT
   * capped by any of those slices (it can fall back to `rec.content`
   * unsliced when an entity's `title` column is null — see the fallback
   * chain below, and `content` can carry a 64k-char document preview per
   * `retrieve.ts`'s `fetchOrdered`). So the unconditional admit below still
   * hard-slices its entry to `budget` chars as a safety net — this is the
   * ONLY place that slice applies; every other item's entry is still
   * dropped whole (not truncated) when it doesn't fit, unchanged.
   */
  let admittedFirst = false;
  /** Procedural rows admitted so far — see `MAX_PROCEDURAL_ROWS`. */
  let proceduralAdmitted = 0;

  // ONE drop site, so the count and the id list CANNOT diverge.
  //
  // This was three identical blocks, each carrying a comment claiming that a
  // future drop site "cannot add to one and forget the other without the
  // count/list mismatch showing up immediately". Nothing made that true — it
  // asserted a guarantee the code did not provide, which is the one kind of
  // comment worse than no comment. A shared closure makes the claim STRUCTURAL.
  //
  // `omittedSources.length < omitted` remains a legal state, deliberately: a
  // dropped row with no id contributes to the count and cannot contribute an
  // id. That is precisely why "the mismatch would show up" was never true, and
  // why the list is a best-effort companion to the count, never a mirror of it.
  const dropItem = (
    substrate: SynthesisSource["substrate"],
    id: string | undefined,
    title: string,
    documentId?: string
  ): void => {
    omitted++;
    omittedTitles.push(title);
    if (id)
      omittedSources.push({
        substrate,
        id,
        title,
        ...(documentId ? { documentId } : {}),
      });
  };

  for (const block of current) {
    if (block.status !== "ok") continue;
    const isProcedural = block.substrate === "procedural";
    for (const item of block.items) {
      totalItems++;
      const isProtectedFirst = !admittedFirst;

      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      const title = itemTitle(rec, id);

      const documentId =
        typeof rec.documentId === "string" && rec.documentId
          ? rec.documentId
          : undefined;

      if (id)
        sources.push({
          substrate: block.substrate,
          id,
          title,
          ...(documentId ? { documentId } : {}),
        });

      // Procedural-row cap — independent of the byte budget check below (see
      // `MAX_PROCEDURAL_ROWS`). Skipped for the protected-first item: rank-1
      // is admitted unconditionally regardless of substrate.
      if (
        !isProtectedFirst &&
        isProcedural &&
        proceduralAdmitted >= MAX_PROCEDURAL_ROWS
      ) {
        dropItem(block.substrate, id, String(title), documentId);
        continue;
      }

      if (!isProtectedFirst && contextLen >= budget) {
        dropItem(block.substrate, id, String(title), documentId);
        continue;
      }

      // Snippet: title + the entity BODY + a few key string props. The body
      // is the fix — without it synthesis only ever saw title/metadata and
      // could never answer questions whose answer lives in the content.
      const snippetBits: string[] = [String(title)];

      // 1. The attached document body (retrieve.ts's `fetchOrdered`, the
      //    CURRENT stored body) — the actual long-form content, not a
      //    metadata field. A body that could not be read says so: the model
      //    must not read "no content" as "this note says nothing".
      if (typeof rec.content === "string" && rec.content.trim()) {
        snippetBits.push(
          `content: ${bodyExcerpt(rec.content, question, cuts?.get(rec.content))}`
        );
      } else if (typeof rec.contentReadError === "string") {
        snippetBits.push(
          `content: [the document body could not be read: ${rec.contentReadError.slice(0, MAX_OTHER_PROPERTY_CHARS)}]`
        );
      }

      // 1b. Procedural runbooks (knowledge_keys) keep their whole body in
      //     `value`. It is not `content` and not inside `properties`, so it
      //     used to fall through to the generic 300-char branch below — a
      //     runbook is routinely thousands of characters, so synthesis saw
      //     only its opening lines and would answer "I cannot find that"
      //     while holding the exact note that answered it. `value` IS the
      //     document here, so it gets the same budget `content` does.
      if (typeof rec.value === "string" && rec.value.trim()) {
        snippetBits.push(`value: ${rec.value.slice(0, MAX_PROCEDURAL_CHARS)}`);
      }

      // 2. Prose buried inside the JSONB `properties` object — previously
      //    dropped entirely because it's an object, not a top-level string.
      if (rec.properties && typeof rec.properties === "object") {
        const props = rec.properties as Record<string, unknown>;
        // 2a. Long-form keys first, at the full field budget.
        const seen = new Set<string>();
        for (const key of PROPERTY_TEXT_KEYS) {
          const v = props[key];
          if (typeof v === "string" && v.trim()) {
            seen.add(key);
            snippetBits.push(`${key}: ${v.slice(0, MAX_FIELD_CHARS)}`);
          }
        }
        // 2b. THEN EVERY OTHER STRING PROPERTY. This is the fix: a
        //     user-defined kind keeps its substance under its OWN keys
        //     (`rule-content`, `brand-tagline`, `color-usage`…), and dropping
        //     them made the pod answer "not documented" about data it held.
        //     Capped per field and bounded by `MAX_SNIPPET_BITS` so the
        //     long-form body above is never crowded out.
        //
        //     `title` is skipped because it is already the first bit, and
        //     objects/arrays are skipped because a JSON blob costs budget
        //     without reading as prose — that is a known, deliberate limit,
        //     not an oversight.
        for (const [k, v] of Object.entries(props)) {
          if (snippetBits.length >= MAX_SNIPPET_BITS) break;
          if (seen.has(k) || k === "title") continue;
          if (typeof v === "string" && v.trim()) {
            snippetBits.push(`${k}: ${v.slice(0, MAX_OTHER_PROPERTY_CHARS)}`);
          }
        }
      }

      // 3. Fall back to other short top-level string props (pre-existing
      //    behavior), skipping fields already handled above.
      for (const [k, v] of Object.entries(rec)) {
        if (
          [
            "id",
            "name",
            "title",
            "content",
            "contentReadError",
            "properties",
            "value",
          ].includes(k)
        )
          continue;
        if (typeof v === "string" && v.trim()) {
          snippetBits.push(`${k}: ${v.slice(0, 300)}`);
        }
        if (snippetBits.length >= MAX_SNIPPET_BITS) break;
      }
      // Provenance rides in the PREFIX so the snippet budget can never drop
      // it — see `describeItemProvenance`.
      const provenance = describeItemProvenance(rec);
      const entry = `- [${block.substrate}${
        provenance ? ` · ${provenance}` : ""
      }] ${snippetBits.join(" · ")}`;
      if (!isProtectedFirst && contextLen + entry.length > budget) {
        dropItem(block.substrate, id, String(title), documentId);
        continue;
      }
      // Safety net for the rank-1 unconditional admit ONLY (see the comment on
      // `admittedFirst` above): guarantee this single entry can never itself
      // exceed the budget, however large its unsliced `title` fallback turned
      // out to be. Every other entry is dropped whole, never truncated — this
      // hard slice cannot fire for them because they already passed the fit
      // check above.
      const admittedEntry =
        isProtectedFirst && entry.length > budget
          ? entry.slice(0, budget)
          : entry;
      contextParts.push(admittedEntry);
      contextLen += admittedEntry.length + 1;
      admittedFirst = true;
      if (isProcedural) proceduralAdmitted++;
    }
  }

  // NOTE the loops no longer `break` on the budget: they keep scanning so
  // `omitted` is a true count of what was left out, not "we stopped here".
  // `sources` is unaffected by the budget — the caller still lists every match.
  if (superseded.length > 0) {
    contextParts.push(buildSupersededNotice(superseded, sources));
  }
  if (omitted > 0) {
    contextParts.push(
      buildTruncationNotice(omitted, totalItems, omittedTitles)
    );
  }

  return {
    sources,
    context: contextParts.join("\n"),
    ...(superseded.length > 0 ? { superseded } : {}),
    // Present ONLY when something was actually dropped — same "present only
    // when it happened" convention as `error`/`failureClass`. This field was
    // DECLARED on this return type (and forwarded by all three doors) but never
    // populated: every caller received `undefined`, so the only signal that
    // reached anyone was the model re-narrating the prose [NOTICE].
    ...(omitted > 0
      ? { truncated: { omitted, total: totalItems, omittedSources } }
      : {}),
  };
}

/**
 * The truncation notice — named, not just counted. `omittedTitles` are already
 * in hand (every retrieved item's title is computed and pushed to `sources`
 * before the budget check runs, omitted or not), so instead of "8 of 20
 * retrieved items were omitted" the model gets "…omitted: "BET 12 — …",
 * "BET 7 — …"" and can say "I found BET 12 but could not read it" instead of
 * "I couldn't find that". Hard-slices to `TRUNCATION_NOTICE_RESERVE` as a
 * safety net regardless of how long the omitted titles happen to be, so the
 * notice can never itself push the total context past the 20k IS cap.
 */
function buildTruncationNotice(
  omitted: number,
  totalItems: number,
  omittedTitles: string[]
): string {
  const shown = omittedTitles
    .slice(0, TRUNCATION_NOTICE_MAX_NAMES)
    .map((t) => `"${t.slice(0, TRUNCATION_NOTICE_TITLE_CHARS)}"`);
  const remaining = omittedTitles.length - shown.length;
  const names =
    shown.length > 0
      ? ` (omitted: ${shown.join(", ")}${remaining > 0 ? ` +${remaining} more` : ""})`
      : "";
  const notice =
    `- [NOTICE] CONTEXT TRUNCATED: ${omitted} of ${totalItems} retrieved ` +
    `items did not fit and are NOT shown above${names}. Any list you produce ` +
    `from this context is PARTIAL — say so explicitly and give the counts.`;
  return notice.length > TRUNCATION_NOTICE_RESERVE
    ? notice.slice(0, TRUNCATION_NOTICE_RESERVE)
    : notice;
}

/**
 * The superseded notice: the model learns a replaced record matched and was
 * left out ON PURPOSE, so it neither presents it as current nor says "nothing
 * found" when the only match was the old record. Its replacement is named by
 * title when retrieval matched it too (it is then among `sources`), else by
 * id. Hard-sliced to `SUPERSEDED_NOTICE_RESERVE`, which the budget set aside.
 */
function buildSupersededNotice(
  superseded: SupersededSource[],
  sources: SynthesisSource[]
): string {
  const titleById = new Map(sources.map((s) => [s.id, s.title]));
  const cut = (t: string) => `"${t.slice(0, TRUNCATION_NOTICE_TITLE_CHARS)}"`;
  const shown = superseded.slice(0, SUPERSEDED_NOTICE_MAX_NAMES).map((s) => {
    const next = titleById.get(s.supersededBy);
    return `${cut(s.title)} → ${
      next !== undefined
        ? cut(next)
        : `entity ${s.supersededBy} (not retrieved)`
    }`;
  });
  const remaining = superseded.length - shown.length;
  const notice =
    `- [NOTICE] SUPERSEDED: ${superseded.length} retrieved item${
      superseded.length === 1 ? " was" : "s were"
    } replaced by a newer record and ${superseded.length === 1 ? "is" : "are"} ` +
    `NOT shown (${shown.join("; ")}${remaining > 0 ? `; +${remaining} more` : ""}). ` +
    `Never present a replaced item as current.`;
  // `- 1`: the reserve also pays for the newline that joins this line.
  return notice.length > SUPERSEDED_NOTICE_RESERVE - 1
    ? notice.slice(0, SUPERSEDED_NOTICE_RESERVE - 1)
    : notice;
}

/**
 * The runbooks a failed synthesis quotes ({@link SynthesisResult.excerpts}):
 * the `procedural` items of `answers` that `sources` lists (a replaced
 * runbook is not listed, so it is not quoted), in rank order.
 */
function runbookExcerpts(
  answers: AskAnswer[],
  sources: SynthesisSource[]
): SynthesisExcerpt[] {
  const listed = new Set(
    sources.filter((s) => s.substrate === "procedural").map((s) => s.id)
  );
  const out: SynthesisExcerpt[] = [];
  for (const block of answers) {
    if (block.status !== "ok" || block.substrate !== "procedural") continue;
    for (const item of block.items) {
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      const body = typeof rec.value === "string" ? rec.value.trim() : "";
      if (!listed.has(id) || !body) continue;
      out.push({
        substrate: block.substrate,
        id,
        title: itemTitle(rec, id),
        text:
          body.length > DEGRADED_EXCERPT_CHARS
            ? `${body.slice(0, DEGRADED_EXCERPT_CHARS - 1).trimEnd()}\u2026`
            : body,
      });
      if (out.length === DEGRADED_EXCERPTS_MAX) return out;
    }
  }
  return out;
}

export async function synthesizeAnswer(
  answers: AskAnswer[],
  question: string,
  routedTo: string[],
  workspaceId: string | null | undefined,
  /**
   * Count of the caller's OWN pending capture proposals that text-matched this
   * query (`AskResult.pending.matches.length`). The IS composes `answer` from
   * `answers` alone — it never sees the pending lane, so a query with matching
   * pending proposals but nothing in the graph yet came back "no information
   * found" sitting right next to a non-empty pending block: a self-contradiction.
   * When >0, we PREPEND one acknowledgment sentence to the synthesized answer
   * (unless it already mentions pending) — never fabricating pending CONTENT as
   * fact, just pointing at the block below. Leading (not trailing) matters: the
   * IS answer is free text with no detectable "nothing found" flag, so a
   * negative-sounding opener must never be the first thing the reader sees when
   * pending matches exist. Optional/defaults to 0 so other callers of
   * synthesizeAnswer are unaffected.
   */
  pendingCount = 0,
  /**
   * `AskResult.degraded` — which retrieval substrates failed or fell back for
   * THIS query. Threaded in for the same reason as `pendingCount`: the IS
   * cannot see it, and an answer synthesized over a half-empty candidate pool
   * is indistinguishable, in prose, from a healthy one.
   */
  degraded: string[] = [],
  /** See {@link AskDetail}. Default `full`, unchanged for every older caller. */
  detail: AskDetail = "full",
  /**
   * `AskResult.queue` — set only for a queue-type question. The IS composes
   * from retrieved items and never sees the queue, so its sentence is written
   * here and IS the answer (no IS call; ticket aac8143e).
   */
  queue?: AskQueueBlock
): Promise<SynthesisResult> {
  // Hidden fields (team roles, step 5): the model writes prose for the
  // asking person, which no exit can mask field by field, so it never reads
  // a field hidden from them (`access/hidden-fields.ts`).
  answers = await maskAnswer(answers);
  const { sources, context, truncated, superseded } = buildSynthesisContext(
    answers,
    question,
    await cutLongBodies(answers)
  );

  // `sources`: the caller asked for the matches, not prose — no IS call. Every
  // id-bearing match is already in `sources` (it is filled before the context
  // budget drops anything), so nothing is cut and `truncated` would describe a
  // context nobody reads: it is omitted on purpose.
  if (detail === "sources") {
    return {
      answer: null,
      detail: "sources",
      sources,
      routedTo,
      // Not budget-dependent like `truncated`: a replaced match is left out of
      // `sources` on this path too, so its replacement must be named here.
      ...(superseded ? { superseded } : {}),
    };
  }

  // A QUEUE question is answered from the live queue ALONE (ticket aac8143e).
  // The IS composes from retrieved items, and for "what is waiting on me"
  // those are past reports whose counts ("56 pending proposals, oldest 19
  // days") then followed the live sentence and contradicted it. The live
  // read is the answer; the retrieved items stay in `sources`. No model call.
  if (queue) {
    return {
      answer: prependDegradedNotice(
        prependPendingNotice(describeQueue(queue), pendingCount),
        degraded
      ),
      detail,
      sources,
      routedTo,
      ...(truncated ? { truncated } : {}),
      ...(superseded ? { superseded } : {}),
    };
  }

  // Call the IS "answer" door — one focused LLM call. Resolve the IS endpoint +
  // the pod's PER-CONNECTION key from the DB (registered IS), NEVER from env.
  let isUrl = "";
  try {
    const { endpoint, apiKey } = await getDefaultActiveService();
    isUrl = endpoint;
    const res = await fetch(`${isUrl}/api/knowledge/answer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify({
        question,
        context,
        workspaceId: workspaceId ?? undefined,
        // Sent only when it changes something, so a `full` request body is
        // byte-identical to the one every IS version already accepts.
        ...(detail === "brief" ? { detail } : {}),
      }),
      // `generation` budget, not a literal. This is a model call (the IS
      // synthesizes an answer over retrieved context), so it carries the same
      // reasoning-model exposure as the 2026-07-31 incident — and its `context`
      // grows with corpus size, exactly the variable that made 60s bite there.
      signal: AbortSignal.timeout(isCallBudgetMs("generation")),
    });
    if (!res.ok) {
      // Carry the IS's own classified `failure` envelope (a spend-guard
      // refusal is 429 `llm_budget_exceeded`, a provider outage 502 `…`) so
      // `classifyAiFailure` reads the IS's code instead of guessing from the
      // bare status — a budget refusal read as a 429 would say "try again
      // shortly" about an allowance that resets at month rollover.
      const failureBody = (await res.json().catch(() => null)) as {
        failure?: unknown;
      } | null;
      throw Object.assign(
        new Error(`IS answer HTTP ${res.status}`),
        failureBody?.failure ? { failure: failureBody.failure } : {}
      );
    }
    const data = (await res.json()) as { answer?: string; detail?: string };
    if (typeof data.answer === "string" && !data.answer.trim()) {
      // A brief run can be cut off by its short budget; the full answer has the
      // headroom, so redo it as that. An empty FULL answer is a failure.
      if (detail === "brief") {
        return synthesizeAnswer(
          answers,
          question,
          routedTo,
          workspaceId,
          pendingCount,
          degraded,
          "full",
          queue
        );
      }
      throw new EmptySynthesisError();
    }
    const answer =
      typeof data.answer === "string"
        ? prependDegradedNotice(
            prependPendingNotice(data.answer, pendingCount),
            degraded
          )
        : null;
    return {
      answer,
      // The IS echoes `detail` only when brief changed the answer; anything
      // else (an older IS, a full request) is a full answer.
      detail: data.detail === "brief" ? "brief" : "full",
      sources,
      routedTo,
      // The omission and its fetchable ids survive a SUCCESSFUL synthesis too —
      // the prose notice only reaches the reader if the model chooses to repeat
      // it, and it never carries ids at all.
      ...(truncated ? { truncated } : {}),
      ...(superseded ? { superseded } : {}),
    };
  } catch (err) {
    // Synthesis unavailable — return sources so callers can still show matches.
    // Log the real cause: this is a pod→IS transport/auth/route failure (the IS
    // returns 200 even on LLM errors), NOT an LLM failure — without this line the
    // cause (ECONNREFUSED / 401 key drift / 404 stale-route) is invisible.
    logger.error(
      { err, isUrl },
      "knowledge synthesis call to IS failed — returning sources without answer"
    );
    const failure = extractFailureEnvelope(err);
    const excerpts = runbookExcerpts(answers, sources);
    return {
      answer: null,
      sources,
      routedTo,
      // `buildSynthesisContext` ran BEFORE the network call, so the omission is
      // real whether or not synthesis succeeded — and this is the path where
      // the prose notice is lost entirely.
      ...(truncated ? { truncated } : {}),
      ...(superseded ? { superseded } : {}),
      error: "synthesis_unavailable",
      failureClass:
        err instanceof EmptySynthesisError
          ? "invalid_response"
          : classifyAiFailure(err),
      ...(failure ? { failure } : {}),
      ...(excerpts.length > 0 ? { excerpts } : {}),
    };
  }
}
