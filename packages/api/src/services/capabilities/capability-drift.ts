/**
 * Capability drift detection — shared by `ensureSynapCoreCapability` (the
 * first-party synap-core convergence guard) and the general
 * `reconcileCapabilitiesToTemplates` boot-time reconcile (apps/api/src/startup).
 *
 * A capability's canonical state lives in its `CapabilityDefinition.skills[]`
 * (code-owned / template-owned). "Drift" = a seeded skill whose live row no
 * longer matches the definition on any of the fields the applier actually
 * projects — enumerated ONCE in `PROJECTED_SKILL_FIELDS` below. Comparing only
 * `parameters` (the old ensure-synap-core guard) missed a definition change to
 * e.g. a declarative skill's `providerSpec.baseUrlOverride` — exactly the class
 * of fix (the `calendar_list` baseUrlOverride correction) this generalization
 * exists to catch.
 *
 * A definition skill also projects onto a SECOND surface: the requiring tool's
 * `tools.capabilities` verb catalog (`deriveToolVerbs`), which is where
 * `ToolVerbCatalogEntry.intent` — the routing axis — was ORIGINALLY the only
 * place it landed. A field that lives only there is invisible to a `skills`-row
 * diff, so a template change touching only it reported NO drift while the
 * reconcile went on to stamp the new `contentHash` — recording convergence it
 * never performed and permanently fast-pathing past the miss. That is why
 * `intent` is now a real `skills.intent` COLUMN (`PROJECTED_SKILL_FIELDS`,
 * migration 0292) rather than a `metadata` key: the catalog mirror is derived,
 * the column is the authority, and the column is visible to this diff.
 * `capabilityVerbCatalogDrift` closes the remaining half; see
 * `PROJECTED_SKILL_FIELDS`' note on why both halves are pinned by a tripwire.
 */

import { z } from "zod";
import type {
  SkillInputMap,
  ToolVerbCatalogEntry,
} from "@synap/database/schema";
import { readInputMap } from "./intent-input.js";
import {
  parseBoxDeclaration,
  type BoxDeclaration,
} from "../box-runs/box-spec.js";
import { paramPlaceholderTokens } from "../_shared/interpolate.js";
import {
  pickComputerSpec,
  toolAuthMethods,
  type CapabilityAuthToolSource,
} from "@synap-core/types/capability-manifest";
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import {
  isBroadUrlPattern,
  isValidUrlPattern,
} from "@synap-core/types/url-read";
import {
  readVerbOffer,
  type StoredVerbOffer,
} from "@synap-core/types/verb-offer";
import {
  SKILL_METADATA_PROPOSE_ONLY,
  declaredProposeOnly,
} from "@synap-core/types/proposals";
import {
  SKILL_METADATA_MEDIA,
  parseDeclaredMediaOutput,
  type DeclaredMediaOutput,
} from "@synap-core/types/capability-media";

/** Canonical (key-sorted) JSON — jsonb does not preserve key insertion order, so a
 * plain JSON.stringify would report false drift on key order alone. Normalizes
 * `undefined`/absent to `null` so both sides compare the same "nothing here". */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.keys(v as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = sort((v as Record<string, unknown>)[k]);
          return acc;
        }, {});
    }
    return v;
  };
  return JSON.stringify(sort(value ?? null));
}

/**
 * COVERAGE VERSION of this comparator — bump it whenever the set of fields the
 * comparator reads changes (`PROJECTED_SKILL_FIELDS`, or the verb-catalog half).
 *
 * WHY A VERSION EXISTS. `reconcileCapabilitiesToTemplates` stamps a converged
 * container with the template's `contentHash` and then fast-paths past any
 * container whose stored hash still matches. That stamp is only as trustworthy
 * as the comparator that cleared it: when `intent` was added to the template
 * shape, the four-field comparator saw no drift, the reconcile stamped the new
 * hash anyway, and the fast path then skipped the container forever — a miss
 * that was both permanent and self-certifying. Pairing the hash with the
 * comparator version makes the stamp mean "diff-clean under comparator vN", so
 * teaching the comparator a new field invalidates every stamp it ever wrote and
 * every pod re-diffs exactly once. Absent (legacy) = pre-versioned = re-diff.
 *
 * v22 = v21 + the skill-row `url_patterns_source` COLUMN (migration 0619): the
 *      catalog a link reader came from (`projectUrlPatternsSource`). Without
 *      it every official reader installed before the column would read as
 *      nobody's, and the palette would ask before each link; retiring v21
 *      stamps makes each container re-diff once and its readers are marked.
 * v21 = v20 + the skill-row `offer` COLUMN (migration 0610): what a verb offers
 *      for something typed (`projectVerbOffer`). A v20 stamp certified a
 *      container under a comparator that never read it, so an `offer` its
 *      template already declares would reach no pod already stamped; retiring
 *      v20 stamps makes each container re-diff once.
 * v20 = v19 + the tool row's `description` and its ways to connect (each
 *      method's `credentialRef` and label, on the way rows) via
 *      `capabilityToolDeclarationDrift`. Before it, a template that only moved
 *      a way to another credential (github's `nango://github` to
 *      `code-host://github`) diffed clean, got stamped, and the pod kept the
 *      old credential.
 * v19 = v18 + `metadata.media` (the outside media a verb DECLARES it hands
 *      back — see `declaredMediaOutput`; the run seam in
 *      `execute-capability.ts` holds those bytes as pod files through the one
 *      door for outside media). Before it the applier dropped the key, so a
 *      catalog verb could declare its media and no pod would hold them; a
 *      v18 stamp certified a container under a comparator that never read
 *      it, so retiring v18 stamps makes each container re-diff once and the
 *      declaration lands.
 * v18 = v17 + three more COMPUTER BLOCKS in `metadata.computer`
 *      (`loginItem`, `postInstall`, `settings`; decision 8023c577), read by
 *      `capabilityComputerDrift` through `pickComputerSpec`. A v17 stamp
 *      certified a container under a comparator that never picked them, so
 *      a template that starts declaring them would reach no pod already
 *      stamped; retiring v17 stamps makes each container re-diff once.
 * v17 = v16 + `metadata.compute` (a compute verb's DECLARED lifecycle: the
 *      release verb a `provision_compute` verb names, the modes a
 *      `release_compute` verb serves — see `declaredCompute`). The run door
 *      refuses a start whose verb declares no release verb, so a v16 stamp
 *      over a container whose declaration never landed would leave its starts
 *      refused forever; retiring v16 stamps makes each container re-diff once.
 * v16 = v15 + `metadata.proposeOnly` (the verb's DECLARED propose-only posture,
 *      `declaredProposeOnly` in @synap-core/types: no auto grant and no auto
 *      rule ever runs it). Before it the applier dropped the key, so a pack
 *      could not mark a destructive verb review-only. Retiring v15 stamps
 *      makes each container re-diff once and the flag lands (an update adding
 *      it only tightens: no re-approval).
 * v15 = v14 + the container's COMPUTER BLOCKS (`metadata.computer`: placement,
 *      install, verify, uninstall, permissions, licence, services, recipes —
 *      see `capabilityComputerDrift`). Before it a catalog edit that only
 *      changed them (media-ffmpeg gaining the `range-cut` recipe, 0.38.0)
 *      diffed clean, and the stamp wrote the new hash over the OLD blocks: the
 *      pod said "up to date", an installation update compared its snapshot
 *      with that stale definition and found nothing to ask for, and a run of
 *      the new recipe was refused (dogfood 2026-11-10). Retiring v14 stamps
 *      makes each container re-diff once and its blocks land.
 * v14 = v13 + `metadata.box` (a box skill's DECLARED language, packages, hosts
 *      and limits, normalised — see `declaredBox`). Before it the applier
 *      dropped the key, so a catalog box skill could be installed with no
 *      declaration to run from. A v13 stamp certified a container under a
 *      comparator that never read it; retiring v13 stamps makes each
 *      container re-diff once.
 * v13 = v12 + the skill-row `input_map` COLUMN (migration 0368): how a pod
 *      app's intent input becomes the verb's parameters (`projectInputMap`).
 *      A v12 stamp certified a container under a comparator that never read
 *      it, so a template's new map would reach no pod already stamped;
 *      retiring v12 stamps makes each container re-diff once.
 * v12 = v11 + `metadata.metering` (the verb's DECLARED meter — see
 *      `declaredMetering`) + a DECLARED-none `intent: null`, which the applier
 *      now writes (clearing a stored intent). A v11 stamp certified a container
 *      under a comparator that read neither, so a meter or a dropped intent
 *      would never reach a pod already stamped; retiring v11 stamps makes each
 *      container re-diff once.
 * v11 = v10 + `metadata.writeBack` (the verb's DECLARED write-back — see
 *      `declaredWriteBack`). Before it the applier dropped the key on install
 *      AND on update (`projectSkillMetadata` wrote only `allowedHosts` /
 *      `readOnly`), so `postiz_schedule_post` installed with no write-back and
 *      a v10 stamp would have certified that container converged. Retiring v10
 *      stamps makes each container re-diff once and the declaration lands.
 * v10 = v9 with the `url_patterns` projection GATED (`projectUrlPatterns`):
 *      kept only for a `read_webpage` verb declared `readOnly: true`, and a
 *      pattern broader than one registrable domain only from the official
 *      vendor. A v9 stamp asserted convergence to the ungated projection; a
 *      container it covered may hold patterns this comparator now expects to
 *      be gone, so each re-diffs once.
 * v9 = v8 + the skill-row `url_patterns` COLUMN (migration 0330): the URLs a
 *      READER verb declares (`urls` in the catalog, projected by
 *      `projectUrlPatterns`). A v8 stamp says "clean under a comparator that
 *      never read this column", so honouring it would leave a reader's declared
 *      URLs unrouted on every pod that converged before it; retiring v8 stamps
 *      makes each container re-diff once.
 * v8 = v7 + the reconcile's install-time-param gate reads EVERY projected field
 *      (`installTimePlaceholders`: skill code/description/parameters/…, tool
 *      config/metadata/description), not skill names alone. The comparator's
 *      field set is unchanged; what changed is what a v7 stamp could rest on: a
 *      template whose code (or tool config) baked a `{{param}}` behind plain
 *      skill names was re-applied with `{}` — the code blanked — and then
 *      STAMPED converged. That stamp asserted a convergence the comparator
 *      never agreed with (raw `{{x}}` ≠ blank). Retiring v7 stamps makes each
 *      container re-diff once, and such a container now surfaces as a manual
 *      re-apply instead of hiding behind its stamp.
 * v7 = v6 + the skill-row `intent` COLUMN as its own `PROJECTED_SKILL_FIELDS`
 *      entry (migration 0292). v6 compared intent as a `skills.metadata` KEY;
 *      that was a second writer beside `deriveToolVerbs` and it is gone, so the
 *      comparator now reads a real column. The bump is load-bearing for the same
 *      reason every bump here is: a v6 stamp says "clean under a comparator that
 *      looked somewhere this one does not", so honouring it would assert
 *      convergence about the new column that was never checked. Retiring every
 *      v6 stamp makes each container re-diff exactly once under v7.
 * v6 = v5 + the skill-row `intent` as a `skills.metadata` KEY. Superseded by v7
 *      — retained in this history because a v6 stamp on disk is exactly what
 *      makes the bump necessary, not noise to be edited away.
 * v5 = v4 + `metadata.readOnly` (the AUTHORED read-only declaration the
 *      capability gate honours — see `SKILL_METADATA_READ_ONLY`). Adding it
 *      retires every v4 stamp so each container re-diffs once and a declared
 *      read verb actually stops proposing on every call.
 * v4 = v3 + the tool row's merged JSONB (`PROJECTED_TOOL_MERGE_FIELDS`: config,
 *      metadata) via `capabilityToolMergeDrift`. Before it, a template change
 *      touching only `tools[].metadata` (nango-google's `metadata.sync`
 *      defaults) diffed clean, got stamped, and reached no installed pod.
 * v3 = v2 + `metadata.allowedHosts` (the sandbox egress declaration — see
 *      `declaredAllowedHosts`). Adding it retires every v2 stamp so each
 *      container re-diffs once and a declared allowlist actually lands.
 * v2 = the ten `PROJECTED_SKILL_FIELDS` + the projected verb catalog (intent).
 * v1 (never written) = the original providerSpec/parameters/code/description.
 */
export const DRIFT_COMPARATOR_VERSION = 22;

/**
 * Do the computer blocks a definition declares differ from the ones stored on
 * the container (`metadata.computer`, as `declaredContainerMetadata` writes
 * them)? A definition that declares none is never drift: the applier leaves a
 * stored block alone then, so the comparator does too.
 */
export function capabilityComputerDrift(
  storedMetadata: Record<string, unknown>,
  def: object
): boolean {
  const declared = pickComputerSpec(def as Record<string, unknown>);
  if (!declared) return false;
  return canonicalJson(declared) !== canonicalJson(storedMetadata.computer);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype
  );
}

/**
 * Deep-merge a template's default `metadata`/`config` UNDER the tool's existing
 * runtime values — existing wins at every leaf, the template only supplies keys the
 * tool does not already have. Preserves operator runtime state (e.g. the Discord
 * bot's `metadata.discord` channel links) across a boot-time template reconcile that
 * would otherwise reset it to the template's empty defaults. Arrays are treated as
 * leaves (existing replaces, never concatenated).
 *
 * Lives HERE (not in the applier) so the drift comparator computes tool-row
 * drift with the applier's exact merge — `create-from-definition.ts` imports it.
 */
export function mergePreservingExisting(
  template: Record<string, unknown>,
  existing: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...template };
  for (const key of Object.keys(existing)) {
    const ev = existing[key];
    out[key] =
      key in template && isPlainObject(template[key]) && isPlainObject(ev)
        ? mergePreservingExisting(
            template[key] as Record<string, unknown>,
            ev as Record<string, unknown>
          )
        : ev; // existing leaf (incl. arrays / empty-string) wins
  }
  return out;
}

/** The subset of a live `skills` row the drift check reads. */
export interface InstalledSkillRow {
  name: string;
  providerSpec?: unknown;
  parameters?: unknown;
  code?: string | null;
  description?: string | null;
  kind?: string | null;
  scope?: string | null;
  category?: string | null;
  agentTypes?: string[] | null;
  executionMode?: string | null;
  timeoutSeconds?: number | null;
  /** The live row's `skills.intent` column — see the entry in
   *  `PROJECTED_SKILL_FIELDS`. */
  intent?: string | null;
  /** The live row's `skills.url_patterns` column (0330) — see the entry in
   *  `PROJECTED_SKILL_FIELDS`. */
  urlPatterns?: string[] | null;
  /** The live row's `skills.url_patterns_source` column (0619). */
  urlPatternsSource?: string | null;
  /** The live row's `skills.input_map` column (0368) — see the entry in
   *  `PROJECTED_SKILL_FIELDS`. */
  inputMap?: unknown;
  /** The live row's `skills.offer` column (0610) — see the entry in
   *  `PROJECTED_SKILL_FIELDS`. */
  offer?: unknown;
  /** The live row's `skills.metadata` bag. Only its `allowedHosts` and `readOnly`
   *  keys are definition-owned; every other key is DB state (see
   *  the `SKILL_METADATA_*` constants). */
  metadata?: Record<string, unknown> | null;
}

/** The subset of a `CapabilitySkillDef` the drift check reads. */
export interface DefinitionSkillRow {
  name: string;
  providerSpec?: unknown;
  parameters?: unknown;
  // Nullable-symmetric with InstalledSkillRow — the drift check compares the two
  // and normalizes null/undefined (canonicalJson), so both rows accept null.
  code?: string | null;
  description?: string | null;
  kind?: string | null;
  scope?: string | null;
  category?: string | null;
  agentTypes?: string[] | null;
  executionMode?: string | null;
  timeoutSeconds?: number | null;
  /** The definition's `metadata` bag — see `declaredAllowedHosts` and
   *  `declaredReadOnly`. */
  metadata?: Record<string, unknown> | null;
  /**
   * The definition skill's TOP-LEVEL routing intent, projected onto the REAL
   * `skills.intent` column (migration 0292) — not into the `metadata` bag,
   * which never carried it. Templates declare it beside `metadata` (`gmail_send`
   * has no `metadata` key at all), so reading it out of the bag would find
   * nothing on every real template.
   */
  intent?: string | null;
  /**
   * The URLs a READER verb reads (`urls` in the catalog skill), projected onto
   * `skills.url_patterns` by {@link projectUrlPatterns}.
   */
  urls?: readonly string[] | null;
  /**
   * How the verb's parameters are read from its intent's one input, projected
   * onto `skills.input_map` by {@link projectInputMap}.
   */
  inputMap?: unknown;
  /**
   * What the verb offers for something typed, projected onto `skills.offer`
   * by {@link projectVerbOffer}.
   */
  offer?: unknown;
}

/**
 * THE applier's `skills.url_patterns` projection — and the comparator's
 * `expected`, so the two cannot disagree. Keeps only patterns the url-read
 * grammar accepts (`isValidUrlPattern`), trimmed and de-duplicated in declared
 * order; nothing left (or nothing declared) → `null`, "not a reader". Always a
 * value, never `undefined`: a template that drops `urls` must clear the column,
 * because a stale pattern keeps routing URLs to a reader that no longer
 * declares them.
 *
 * GATED AT THE POD, whatever the catalog validator said (a third-party
 * source never ran it): a skill is a reader only when it declares intent
 * `read_webpage` AND `metadata.readOnly: true` — a verb that writes is never
 * handed people's links — and a pattern broader than one registrable domain
 * (`isBroadUrlPattern`: `*`, `*.co.uk`) is kept only from the official
 * vendor (`officialSource`).
 */
export function projectUrlPatterns(
  skill: Pick<DefinitionSkillRow, "urls" | "intent" | "metadata">,
  opts: { officialSource: boolean }
): string[] | null {
  const urls: unknown = skill.urls;
  if (!Array.isArray(urls)) return null;
  if (skill.intent !== READER_INTENT) return null;
  if (declaredReadOnly(skill.metadata) !== true) return null;
  const out: string[] = [];
  for (const u of urls) {
    if (typeof u !== "string") continue;
    const p = u.trim();
    if (!p || !isValidUrlPattern(p) || out.includes(p)) continue;
    if (!opts.officialSource && isBroadUrlPattern(p)) continue;
    out.push(p);
  }
  return out.length > 0 ? out : null;
}

/**
 * THE applier's `skills.url_patterns_source` projection (0619): the catalog a
 * READER's definition came from, as the applier knows it (null = applied by
 * hand). Null for a verb that stores no patterns. What a package says about
 * itself is never read, and every apply writes it again.
 */
export function projectUrlPatternsSource(
  skill: Pick<DefinitionSkillRow, "urls" | "intent" | "metadata">,
  opts: { officialSource: boolean },
  source: string | null
): string | null {
  return projectUrlPatterns(skill, opts) ? source : null;
}

/**
 * THE applier's `skills.input_map` projection (0368, intent actions decision
 * 5B) — and the comparator's `expected`, so the two cannot disagree. Kept only
 * when the skill declares an intent, the map reads as the mapping language
 * (`readInputMap`), and the definition comes from the OFFICIAL vendor: a map
 * is what lets a pod app's input reach a verb, so a third-party package cannot
 * route apps to its verbs by declaring one (routing is not authorization).
 * Always a value, never `undefined`: a template that drops its map clears the
 * column, and the verb stops being offered to apps.
 */
export function projectInputMap(
  skill: Pick<DefinitionSkillRow, "inputMap" | "intent">,
  opts: { officialSource: boolean }
): SkillInputMap | null {
  if (!opts.officialSource) return null;
  if (typeof skill.intent !== "string" || !skill.intent) return null;
  return readInputMap(skill.inputMap);
}

/**
 * THE applier's `skills.offer` projection (0610, design 0d156604). `source` is
 * the catalog the definition came from, as the applier knows it (null = applied
 * by hand): what a package writes there itself is ignored, and every apply
 * writes it again, so a definition applied by hand over an official package
 * does not keep the official mark. The comparator reads the declared part
 * alone (`PROJECTED_SKILL_FIELDS.offer`). Any package may offer
 * (unlike a broad `urls` or an `inputMap`): an offer only suggests a verb the
 * person already turned on, and nothing typed reaches a tool before they
 * choose its row. One that cannot work is `null`, never a refused install
 * (`readVerbOffer`); so is one on an `instruction` skill, which runs nothing.
 * Always a value: a template that drops its offer clears the column.
 */
export function projectVerbOffer(
  skill: Pick<DefinitionSkillRow, "offer" | "parameters" | "kind">,
  source: string | null
): StoredVerbOffer | null {
  if (skill.kind === "instruction") return null;
  const offer = readVerbOffer(skill.offer, skill.parameters);
  return offer && { ...offer, source };
}

/** The part of an offer its package declares: everything but its source. */
function declaredOffer(offer: unknown): unknown {
  if (!offer || typeof offer !== "object") return null;
  const { source: _source, ...declared } = offer as Record<string, unknown>;
  return declared;
}

/** The routing intent a reader verb declares (catalog `intent`, migration 0329). */
export const READER_INTENT = "read_webpage";

/**
 * The FIRST of the two keys of a `skills.metadata` bag that a capability
 * definition owns (the other is `SKILL_METADATA_READ_ONLY`, just below).
 *
 * `metadata` is otherwise DB state — `marketSource` (the standalone-config
 * reconcile's install baseline), `rule`, `skillType`, execution counters — and
 * the applier deliberately does not touch it. But ONE key inside it is the
 * thing the sandbox actually enforces: `run-skill-in-sandbox.ts` reads
 * `skill.metadata?.allowedHosts ?? []` and `host.fetch` refuses every host not
 * on that list (default-deny, SSRF-checked, redirects rejected).
 *
 * Until this existed the list had NO writer reachable from a package: the
 * applier passed no `metadata` at all, so a published third-party skill could
 * never grant itself egress to its own vendor's API — it installed cleanly and
 * died at run with `domain_not_approved`. Threading exactly this one key (and
 * nothing else) is what makes the existing gate usable without turning the
 * whole DB-owned bag into template-owned state.
 */
export const SKILL_METADATA_ALLOWED_HOSTS = "allowedHosts";

/**
 * The SECOND definition-owned key of a `skills.metadata` bag: the verb's
 * AUTHORED read-only declaration.
 *
 * WHY IT IS AUTHORED AND NOT DERIVED. `ToolVerbCatalogEntry.kind`
 * ("read" | "write" | "action") already exists, but it is a GUESS —
 * `deriveVerbKind()` classifies whole-word tokens of the verb's NAME and
 * DESCRIPTION and falls back to "action" for anything it cannot read. That is
 * fine for a DISPLAY axis (which is all it has ever been: the actions-door
 * projection and the intent index). It is NOT fine as an AUTHORIZATION axis:
 * honouring it at the gate would mean any future verb whose name happens to
 * contain "search" or "find" auto-runs ungoverned, and a mis-named mutating
 * verb would widen the auto path by accident. A naming convention must never
 * be a permission.
 *
 * So the gate honours ONLY this explicit declaration. `deriveVerbKind` stays
 * display-only and is deliberately NOT consulted by `execute-capability.ts`.
 *
 * WHAT IT BUYS. `exa_search` is a read with no side effects, but it is an HTTP
 * POST, and the provider path classified reads by HTTP METHOD
 * (`execute-provider-verb.ts`: `/^(GET|HEAD)$/`). So every search stalled on a
 * proposal and an unattended research loop could not proceed at all. A verb
 * that DECLARES `metadata.readOnly: true` is marked `readOnly` at the gate and
 * returns `run` before any grant rung — the same short-circuit builtin read
 * verbs already get via `READ_ONLY_BUILTIN_VERBS`.
 *
 * TRUST. Same boundary as `allowedHosts`: the declaration is disclosed on the
 * install/proposal card and WIDENING it (false/absent → true) on an
 * already-approved skill demotes that skill back to unapproved, exactly like
 * `allowedHostsChanged`. An approved verb can never become auto-running
 * without re-earning approval.
 */
export const SKILL_METADATA_READ_ONLY = "readOnly";

/*
 * THERE IS NO THIRD `skills.metadata` KEY. The routing intent used to be one —
 * `SKILL_METADATA_INTENT = "intent"` — and was removed in favour of a REAL
 * COLUMN, `skills.intent` (migration 0292). It is worth saying why, because the
 * reason is not "the column is nicer":
 *
 *   The metadata path was a WORKAROUND for the fact that `intent` lived only on
 *   the requiring TOOL's verb catalog, and a definition declaring `tools: []`
 *   (all of Synap Core's 47 builtins) had no such tool — so `messaging.send` was
 *   unroutable by intent while installed and runnable. Folding the value into
 *   the DB-owned `metadata` bag fixed reachability but created a SECOND WRITER
 *   beside `deriveToolVerbs`, i.e. the two-writers defect this codebase keeps
 *   paying for, with neither able to see the other.
 *
 *   A column has one writer by construction: the applier's `resolveVerbIntent`.
 *   `metadata` keeps only keys that are genuinely bag-shaped declarations with
 *   ONE writer (this applier): `allowedHosts`, `readOnly`, `writeBack` (a
 *   nested object the runner reads; nothing else writes it), `metering`
 *   (the same, read by the run recorder), `box` and `proposeOnly` (read by the
 *   capability gate; parsed in @synap-core/types, which the gate can import).
 */

/**
 * The write-back a verb DECLARES (`verb-write-back.ts` applies it), or
 * `undefined` when it declares none or the declaration is malformed. Same
 * `undefined`-is-load-bearing contract as `declaredAllowedHosts`.
 *
 * Parsed here, by the one schema both the applier and the runner use, so a
 * declaration the runner would ignore is never persisted as if it worked.
 *
 * No re-approval rule (unlike `allowedHosts` / `readOnly`): a write-back adds no
 * egress and no auto-run. It writes declared, non-lifecycle properties onto the
 * object the run's own parameters name, inside the runner's write floor.
 */
export const SKILL_METADATA_WRITE_BACK = "writeBack";

const writeBackSchema = z.object({
  /** The run parameter naming the Synap object. */
  entityParam: z.string().min(1),
  /** The only kind it may write. */
  kind: z.string().min(1),
  /** property ← dot-path into the run result. */
  properties: z
    .record(z.string().min(1), z.string().min(1))
    .refine((p) => Object.keys(p).length > 0),
});

export type DeclaredWriteBack = z.infer<typeof writeBackSchema>;

export function declaredWriteBack(
  metadata: Record<string, unknown> | null | undefined
): DeclaredWriteBack | undefined {
  const parsed = writeBackSchema.safeParse(
    (metadata ?? {})[SKILL_METADATA_WRITE_BACK]
  );
  return parsed.success ? parsed.data : undefined;
}

/**
 * The meter a verb DECLARES: who bills a run and how its price is known
 * (`capability-metering.ts` turns it into the run's meter). `undefined` when it
 * declares none or the declaration is malformed, the same contract as
 * `declaredWriteBack`.
 *
 * The price comes from the provider when `costPath` finds a number in the run
 * result (Exa's `costDollars.total`), else from the declared `costUsd` (a
 * price table, per call), else it is unknown: NULL, never 0.
 *
 * No re-approval rule: a meter adds no egress and no auto-run, it only says
 * what a run costs.
 */
export const SKILL_METADATA_METERING = "metering";

const meteringSchema = z.object({
  /** Who bills the run (`exa`, `synap`). */
  provider: z.string().min(1),
  /** What one run buys (`search`, `page`). */
  unit: z.string().min(1),
  /** Dot-path to the provider-reported USD price in the run result. */
  costPath: z.string().min(1).optional(),
  /** The declared price of one run in USD; `null` = known to be unpriced. */
  costUsd: z.number().nonnegative().nullable().optional(),
});

export type DeclaredMetering = z.infer<typeof meteringSchema>;

export function declaredMetering(
  metadata: Record<string, unknown> | null | undefined
): DeclaredMetering | undefined {
  const parsed = meteringSchema.safeParse(
    (metadata ?? {})[SKILL_METADATA_METERING]
  );
  return parsed.success ? parsed.data : undefined;
}

/**
 * The compute lifecycle a verb DECLARES (plan a640c5bb B3; read by the run
 * door, `services/compute/compute-contract.ts`), or `undefined` when it
 * declares none or the declaration is malformed, the same contract as
 * `declaredWriteBack`:
 *
 *   metadata.compute = { releaseVerb: "hetzner_delete_server" }   // provision_compute
 *   metadata.compute = { modes: ["destroy"] }                     // release_compute
 *
 * A start whose verb names no release verb is refused (nothing could release
 * it at its TTL); a release whose `mode` its verb does not serve is refused
 * (a destroy verb must never run for a stop).
 *
 * No re-approval rule: it adds no egress and no auto-run; it narrows what the
 * run door lets through.
 */
export const SKILL_METADATA_COMPUTE = "compute";

const computeSchema = z
  .object({
    /** provision_compute: the release_compute verb run at the TTL (destroy). */
    releaseVerb: z.string().min(1).optional(),
    /** release_compute: the modes this verb serves. */
    modes: z
      .array(z.enum(["stop", "destroy"]))
      .min(1)
      .optional(),
  })
  .refine((c) => c.releaseVerb !== undefined || c.modes !== undefined);

export type DeclaredCompute = z.infer<typeof computeSchema>;

export function declaredCompute(
  metadata: Record<string, unknown> | null | undefined
): DeclaredCompute | undefined {
  const parsed = computeSchema.safeParse(
    (metadata ?? {})[SKILL_METADATA_COMPUTE]
  );
  return parsed.success ? parsed.data : undefined;
}

/**
 * The egress allowlist a definition DECLARES, or `undefined` when it declares
 * none.
 *
 * `undefined` is load-bearing in both directions:
 * - to `projectSkillMetadata`: write nothing, leave the live bag alone;
 * - to `PROJECTED_SKILL_FIELDS.metadata.expected`: nothing to converge to, so
 *   the comparator skips the field (the same rule `category`/`agentTypes` use).
 *
 * So a template that omits the key does NOT revoke a list set through the
 * tRPC door — honest under-convergence, and nothing stamps otherwise. A
 * template that NARROWS or WIDENS the list does converge, and widening it under
 * an existing approval demotes the row (`allowedHostsChanged`).
 *
 * A non-array declaration is ignored rather than persisted: the sandbox calls
 * `.includes()` on it, and a string would silently allowlist by substring.
 */
export function declaredAllowedHosts(
  metadata: Record<string, unknown> | null | undefined
): string[] | undefined {
  const raw = (metadata ?? {})[SKILL_METADATA_ALLOWED_HOSTS];
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((h): h is string => typeof h === "string");
}

/**
 * The read-only posture a definition DECLARES, or `undefined` when it declares
 * none. Same `undefined`-is-load-bearing contract as `declaredAllowedHosts`:
 * absent → the applier writes nothing and the comparator skips the field, so a
 * template that omits the key does NOT revoke a posture set elsewhere.
 *
 * A NON-BOOLEAN declaration is ignored rather than coerced. `"false"`,
 * `0` and `"no"` are all truthy-or-falsy in ways that differ from what the
 * author meant, and this value gates an auto-execute path — the one place a
 * lenient parse is never worth it. Only a real `true`/`false` is honoured.
 */
export function declaredReadOnly(
  metadata: Record<string, unknown> | null | undefined
): boolean | undefined {
  const raw = (metadata ?? {})[SKILL_METADATA_READ_ONLY];
  return typeof raw === "boolean" ? raw : undefined;
}

/**
 * Does a run of this verb carry a CALLER-WRITTEN BODY to a third party? Read
 * from the verb's own wire shape (`skills.kind` + `provider_spec`), the facts
 * the at-most-once router already classifies on, never from its name.
 *   - builtin              → no: a local hub op;
 *   - declarative GET/HEAD → no: the request has no body;
 *   - declarative GraphQL  → yes: every GraphQL call POSTs its variables;
 *   - declarative, any other method, or its spec not at hand → yes;
 *   - code, external, anything else → yes: opaque, fail closed.
 *
 * WHY (H1 of the Simple/Careful research, founder 15 Dec 2026: "a read that
 * sends out a body it wrote counts as outward, in both modes"): `readOnly`
 * means "does not change the pod", never "sends nothing out". `exa_search`
 * (kind code) POSTs the query an agent wrote, so text injected into the pod
 * could leave through a "search" with no one asked.
 */
export function readCallSendsBody(skill: {
  kind: string | null | undefined;
  providerSpec?: unknown;
}): boolean {
  if (skill.kind === "builtin") return false;
  if (skill.kind === "declarative") {
    const spec = skill.providerSpec as
      { method?: unknown; transport?: unknown } | null | undefined;
    if (!spec) return true;
    if (spec.transport === "graphql") return true;
    return !/^(GET|HEAD)$/i.test(String(spec.method ?? ""));
  }
  return true;
}

/**
 * THE read short-circuit's question for a verb's authored declaration: does
 * it RUN WITHOUT ASKING as a read? Only a declared read whose call sends no
 * caller-written body ({@link readCallSendsBody}); a declared read that does
 * is outward and meets the full ladder (an approval row naming it still runs
 * it). `undefined` when the verb declares nothing, as {@link declaredReadOnly}.
 *
 * Every door that says how a verb runs (the run door, the inbound-source
 * filing gate, the capability listings through `runPosture`) asks THIS, so
 * none of them can call a body-carrying read "auto" while the gate asks.
 */
export function declaredReadRunsUnasked(skill: {
  kind: string | null | undefined;
  providerSpec?: unknown;
  /**
   * {@link readCallSendsBody} already answered for this row, by a door that
   * had its `provider_spec` and carries only the answer (a registry row,
   * `skillCallSendsBody`). Absent → answered here from `kind` + `providerSpec`.
   */
  sendsBody?: boolean;
  metadata: Record<string, unknown> | null | undefined;
}): boolean | undefined {
  const declared = declaredReadOnly(skill.metadata);
  if (declared === undefined) return undefined;
  return declared && !(skill.sendsBody ?? readCallSendsBody(skill));
}

/**
 * A box skill's DECLARATION (`skills.execution_mode = 'box'`): language, exact
 * package pins, hosts and limits, parsed by the ONE parser every skill door
 * uses (`parseBoxDeclaration`) and returned NORMALISED (entrypoint and limits
 * defaulted), because the live row stores the normalised shape and comparing a
 * raw template against it would read as drift on every boot. `undefined` when
 * the definition declares none or the declaration does not parse: the applier
 * refuses an invalid one before it projects (`boxSkillMetadata`), the same
 * "malformed reads as undeclared" contract as `declaredWriteBack`.
 *
 * Re-approval: a changed declaration demotes an approved skill, through
 * `boxDeclarationChanged` (`skill-exec-fields.ts`).
 */
export const SKILL_METADATA_BOX = "box";

export function declaredBox(
  metadata: Record<string, unknown> | null | undefined
): BoxDeclaration | undefined {
  const raw = (metadata ?? {})[SKILL_METADATA_BOX];
  if (raw === undefined) return undefined;
  const parsed = parseBoxDeclaration(raw);
  return parsed.ok ? parsed.box : undefined;
}

/**
 * The outside media a verb DECLARES it hands back (`metadata.media`: kinds,
 * types, hosts, how many, the role and the object each file is linked to).
 * Parsed by THE parser in `@synap-core/types/capability-media`, the one the
 * run seam and the catalog tooling read, so a declaration the seam would not
 * honour is never persisted as if it worked (`undefined`, the same contract
 * as `declaredWriteBack`). No re-approval rule: the pod fetches only what a
 * delivered run returned, through its own guarded door, never the skill code.
 */
export function declaredMediaOutput(
  metadata: Record<string, unknown> | null | undefined
): DeclaredMediaOutput | undefined {
  return parseDeclaredMediaOutput((metadata ?? {})[SKILL_METADATA_MEDIA]);
}

/**
 * THE applier's `skills.metadata` projection — the single expression the
 * template applier's `.set({ metadata: ... })` uses, and the one the drift
 * comparator is derived from.
 *
 * Contract, pinned by `capability-drift.projection-parity.tripwire.test.ts`:
 * every key of the live bag is preserved byte-identically and ONLY the
 * definition-owned keys (`allowedHosts`, `readOnly`, `writeBack`, `metering`,
 * `box`, `proposeOnly`, `compute`, `media`) are ever written. That is what lets `PROJECTED_SKILL_FIELDS` carry a `metadata` entry
 * that reads just those keys without the stamp overclaiming: the marker asserts
 * exactly what the comparator checked.
 *
 * Each key is INDEPENDENTLY skippable — a template declaring only `readOnly`
 * must not blank an `allowedHosts` list set through the tRPC door, and vice
 * versa. Returns `undefined` only when the definition declares NONE, so
 * Drizzle's `.set()` skips the key and the live bag is not rewritten at all.
 */
export function projectSkillMetadata(
  existing: Record<string, unknown> | null | undefined,
  definitionMetadata: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  const declared = declaredMetadataKeys(definitionMetadata);
  if (declared === undefined) return undefined;
  return { ...((existing ?? {}) as Record<string, unknown>), ...declared };
}

/**
 * The definition-owned keys a definition DECLARES, as the bag slice the
 * applier writes — `undefined` when it declares none. Shared by the applier
 * (`projectSkillMetadata`) and the comparator (`PROJECTED_SKILL_FIELDS.metadata`)
 * so a key added here reaches both or neither.
 */
function declaredMetadataKeys(
  metadata: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  const hosts = declaredAllowedHosts(metadata);
  const readOnly = declaredReadOnly(metadata);
  const writeBack = declaredWriteBack(metadata);
  const metering = declaredMetering(metadata);
  const box = declaredBox(metadata);
  const proposeOnly = declaredProposeOnly(metadata);
  const compute = declaredCompute(metadata);
  const media = declaredMediaOutput(metadata);
  if (
    hosts === undefined &&
    readOnly === undefined &&
    writeBack === undefined &&
    metering === undefined &&
    box === undefined &&
    proposeOnly === undefined &&
    compute === undefined &&
    media === undefined
  ) {
    return undefined;
  }
  return {
    ...(hosts !== undefined ? { [SKILL_METADATA_ALLOWED_HOSTS]: hosts } : {}),
    ...(readOnly !== undefined ? { [SKILL_METADATA_READ_ONLY]: readOnly } : {}),
    ...(proposeOnly !== undefined
      ? { [SKILL_METADATA_PROPOSE_ONLY]: proposeOnly }
      : {}),
    ...(writeBack !== undefined
      ? { [SKILL_METADATA_WRITE_BACK]: writeBack }
      : {}),
    ...(metering !== undefined ? { [SKILL_METADATA_METERING]: metering } : {}),
    ...(box !== undefined ? { [SKILL_METADATA_BOX]: box } : {}),
    ...(compute !== undefined ? { [SKILL_METADATA_COMPUTE]: compute } : {}),
    ...(media !== undefined ? { [SKILL_METADATA_MEDIA]: media } : {}),
  };
}

/** Who reads a skill, narrowest first. */
const SKILL_SCOPES = ["user", "workspace", "pod"];

/**
 * The scope a re-apply leaves on a skill that EXISTS: the declared one when it
 * is narrower, else the live one. A package never widens who can use a skill;
 * a new skill takes the declared scope at its creation.
 */
export function skillScopeAfterApply(
  declared: string | null | undefined,
  live: string | null | undefined
): string {
  const kept = live ?? "pod";
  const at = SKILL_SCOPES.indexOf(declared ?? "");
  return at >= 0 && at < SKILL_SCOPES.indexOf(kept) ? declared! : kept;
}

/**
 * Does this patch give the skill to an agent type it did not reach? Null or an
 * empty list reaches every agent; dropping a type only narrows it.
 */
export function agentTypesWidened(
  patch: readonly string[] | null | undefined,
  existing: readonly string[] | null | undefined
): boolean {
  if (patch === undefined || !existing?.length) return false;
  return !patch?.length || patch.some((type) => !existing.includes(type));
}

/**
 * The agent types a re-apply writes on a skill that EXISTS: the declared ones,
 * or `undefined` (nothing written) when they would reach an agent the live
 * skill does not. The same rule as `skillScopeAfterApply`.
 */
export function skillAgentTypesToApply(
  declared: string[] | undefined,
  live: string[] | null | undefined
): string[] | undefined {
  return agentTypesWidened(declared, live) ? undefined : declared;
}

/**
 * ONE table naming every definition-owned field the applier writes onto a live
 * `skills` row, and how to read each side of the comparison.
 *
 * WHY A TABLE AND NOT AN INLINE `||` CHAIN: the chain compared four fields while
 * the applier projected ten, so `kind`/`scope`/`category`/`agentTypes`/
 * `executionMode`/`timeoutSeconds` could each change in a template and reach no
 * pod — silently, and (because reconcile then stamped the new `contentHash`)
 * permanently. A pinned table is greppable, countable, and tripwire-checkable
 * against the applier's own `.set({...})`; a chain is none of those.
 *
 * `expected` returns the value the applier WILL write. Returning `undefined`
 * means it writes nothing at all — Drizzle's `.set()` SKIPS an undefined key, so
 * the live value is left untouched. Comparing such a field would report drift a
 * re-apply can never converge, which is a re-apply on every single boot; those
 * fields are skipped instead.
 *
 * `description` and `parameters` keep their original normalize-to-`null`/`{}`
 * shape rather than the skip rule — that is the pre-existing behaviour of this
 * comparator and is deliberately left alone here.
 */
export const PROJECTED_SKILL_FIELDS: Record<
  string,
  {
    expected: (def: DefinitionSkillRow) => unknown;
    /**
     * `def` is passed so an entry NARROWED to a subset of keys can read the
     * SAME subset on both sides. Only `metadata` needs it: its keys are
     * INDEPENDENTLY declarable, and a key the definition omits is not written
     * by the applier — so including the live value for that key would report
     * drift a re-apply can never converge, i.e. a re-apply on every boot.
     * Every other entry ignores it.
     */
    actual: (installed: InstalledSkillRow, def: DefinitionSkillRow) => unknown;
  }
> = {
  providerSpec: {
    expected: (d) => d.providerSpec ?? null,
    actual: (i) => i.providerSpec ?? null,
  },
  parameters: {
    expected: (d) => d.parameters ?? {},
    actual: (i) => i.parameters ?? {},
  },
  code: { expected: (d) => d.code ?? null, actual: (i) => i.code ?? null },
  description: {
    expected: (d) => d.description ?? null,
    actual: (i) => i.description ?? null,
  },
  // Defaulted by the applier (`s.kind ?? "code"` etc.) — the default IS written,
  // so an absent template value compares against it, never skips.
  kind: { expected: (d) => d.kind ?? "code", actual: (i) => i.kind ?? "code" },
  // Written only when it narrows (`skillScopeAfterApply`): a live scope a
  // re-apply would keep is not drift, or it would re-apply on every boot.
  scope: {
    expected: (d) => d.scope ?? "pod",
    actual: (i, d) =>
      skillScopeAfterApply(d.scope, i.scope) === (i.scope ?? "pod")
        ? (d.scope ?? "pod")
        : (i.scope ?? "pod"),
  },
  executionMode: {
    expected: (d) => d.executionMode ?? "sync",
    actual: (i) => i.executionMode ?? "sync",
  },
  timeoutSeconds: {
    expected: (d) => d.timeoutSeconds ?? 30,
    actual: (i) => i.timeoutSeconds ?? 30,
  },
  // Written raw — an absent template value is a Drizzle no-op (see above).
  category: { expected: (d) => d.category, actual: (i) => i.category ?? null },
  agentTypes: {
    expected: (d) => d.agentTypes,
    // Not written when it would widen (`skillAgentTypesToApply`): no drift.
    actual: (i, d) =>
      agentTypesWidened(d.agentTypes, i.agentTypes)
        ? d.agentTypes
        : (i.agentTypes ?? null),
  },
  /**
   * THE ROUTING INTENT, as its own COLUMN entry rather than a metadata key.
   *
   * It used to ride inside the `metadata` bag (a second writer beside
   * `deriveToolVerbs`); it is now the real `skills.intent` column written by the
   * applier's `resolveVerbIntent`, and it therefore belongs in this table like
   * every other projected column — a table that skipped it would stamp the
   * template converged while a changed intent reached no pod, which is the exact
   * durable lie `DRIFT_COMPARATOR_VERSION` exists to retire.
   *
   * Same `undefined`-is-load-bearing rule as `category`/`agentTypes`: a
   * definition that declares NO intent makes the applier skip the column, so
   * there is nothing to converge to and comparing would report drift a re-apply
   * never fixes — a re-apply on every boot. A definition that DOES declare one
   * converges, and a row missing it reads `null`, which is the drift signal.
   */
  intent: {
    // `null` = the definition DECLARES none (the applier writes NULL), so a
    // live intent is drift and one apply clears it. Absent = skipped.
    expected: (d) =>
      typeof d.intent === "string" && d.intent.length > 0
        ? d.intent
        : d.intent === null
          ? null
          : undefined,
    // Declared-ness is decided on the DEFINITION side, exactly as `metadata`
    // does for its independently-declarable keys: a template that declares no
    // `intent` must not diff against (or blank) one set by another definition.
    // Missing on a DECLARED key reads `null`, which is the drift signal —
    // dropping this read would make the column invisible here and the stamp
    // would overclaim.
    actual: (i, d) =>
      (typeof d.intent === "string" && d.intent.length > 0) || d.intent === null
        ? (i.intent ?? null)
        : undefined,
  },
  /**
   * The URLs a READER verb reads (0330). Always written (`null` = not a
   * reader), so it never skips: a template that drops `urls` converges the
   * column to null.
   */
  urlPatterns: {
    // The reconcile converges installed containers to OFFICIAL templates
    // (`cp_catalog_cache`'s official source): their broad patterns are kept.
    expected: (d) => projectUrlPatterns(d, { officialSource: true }),
    actual: (i) => i.urlPatterns ?? null,
  },
  /**
   * The catalog a reader came from (0619). Only a reader with NONE recorded is
   * drift (one installed before the column), so the reconcile marks it once.
   * One that names a catalog is left alone: a template does not say it, and it
   * would read as a change on every package of another catalog.
   */
  urlPatternsSource: {
    expected: (d) =>
      projectUrlPatternsSource(d, { officialSource: true }, OFFICIAL_SOURCE_ID),
    actual: (i, d) =>
      i.urlPatternsSource &&
      projectUrlPatterns(d, { officialSource: true }) !== null
        ? OFFICIAL_SOURCE_ID
        : (i.urlPatternsSource ?? null),
  },
  /**
   * How an app's input becomes this verb's parameters (0368). Always written
   * (`null` = not offered to apps), so it never skips: a template that drops
   * its map converges the column to null. Official templates, as above.
   */
  inputMap: {
    expected: (d) => projectInputMap(d, { officialSource: true }),
    actual: (i) => i.inputMap ?? null,
  },
  /**
   * What the verb offers for something typed (0610). Always written (`null` =
   * nothing), so it never skips: a template that drops its offer converges the
   * column to null. Where it came from is not compared: a template does not
   * say it, and it would read as a change on every package of another catalog.
   */
  offer: {
    expected: (d) => declaredOffer(projectVerbOffer(d, null)),
    actual: (i) => declaredOffer(i.offer),
  },
  // NARROWED ON PURPOSE. The applier's `.set({ metadata })` writes exactly the
  // definition-owned keys of this bag (`projectSkillMetadata` above); every
  // other key is DB-owned and preserved. So this entry reads exactly those keys —
  // comparing the whole bag would report drift on `marketSource`/counters the
  // template never owns, i.e. a re-apply on every boot. Marker coverage ==
  // applier coverage.
  metadata: {
    // ALL absent → the applier writes nothing, so there is nothing to converge
    // to and the field is skipped (the shared rule above). Otherwise only the
    // DECLARED keys are present: a key the definition omits is not written by
    // the applier, so it must not appear on either side.
    expected: (d) => declaredMetadataKeys(d.metadata),
    // Mirrors `expected`'s key set EXACTLY — driven by what the DEFINITION
    // declares, never by what the live bag happens to hold. A template that
    // declares only `readOnly` must not blank (or diff against) an
    // `allowedHosts` list set through the tRPC door. A declared key the live
    // bag lacks (or holds malformed) reads `null`: the drift signal.
    actual: (i, d) => {
      const declared = declaredMetadataKeys(d.metadata);
      if (declared === undefined) return undefined;
      const live = declaredMetadataKeys(i.metadata) ?? {};
      return Object.fromEntries(
        Object.keys(declared).map((k) => [k, live[k] ?? null])
      );
    },
  },
};

export interface CapabilityDriftResult {
  /** A definition skill with no matching installed row (by name) — needs seeding. */
  missing: string[];
  /** A definition skill present but whose projected fields differ — needs re-projection. */
  drifted: string[];
}

/**
 * Diff a definition's skills against the live installed rows (matched by
 * `name`). Read-only — callers decide whether/how to converge (re-apply via
 * the governed `createCapabilityFromDefinition`, never a raw update here).
 */
export function capabilityDefinitionDrift(
  installedSkillsRows: InstalledSkillRow[],
  definition: { skills: DefinitionSkillRow[] }
): CapabilityDriftResult {
  const installedByName = new Map(
    installedSkillsRows.map((row) => [row.name, row])
  );

  const missing: string[] = [];
  const drifted: string[] = [];

  for (const skill of definition.skills ?? []) {
    // A skill NAME carrying an unresolved `{{param}}` placeholder cannot be
    // matched by exact name against an installed row — the live row's name was
    // interpolated at install with params the reconcile doesn't have. Reporting
    // it as "missing" would make a boot reconcile re-project the template with
    // `{}` params and mint a junk skill named with a BLANK placeholder. Skip it;
    // parameterized-name templates are handled as "manual re-apply" upstream.
    // (Surfaced by dogfooding the team pod: generic-apikey's
    // `{{name}} fetch-and-propose`.)
    if (skill.name.includes("{{")) continue;
    const installed = installedByName.get(skill.name);
    if (!installed) {
      missing.push(skill.name);
      continue;
    }
    const differs = Object.values(PROJECTED_SKILL_FIELDS).some((field) => {
      const expected = field.expected(skill);
      // The applier writes nothing for this field — nothing to converge to.
      if (expected === undefined) return false;
      return (
        canonicalJson(expected) !==
        canonicalJson(field.actual(installed, skill))
      );
    });
    if (differs) drifted.push(skill.name);
  }

  return { missing, drifted };
}

/** The subset of a live `tools` row the tool drift checks read. */
export interface InstalledToolRow {
  name: string;
  /** `tools.capabilities` — the stored verb catalog. */
  capabilityCatalog?: ToolVerbCatalogEntry[] | null;
  /** `tools.config` / `tools.metadata` — see `PROJECTED_TOOL_MERGE_FIELDS`. */
  config?: unknown;
  metadata?: unknown;
}

/**
 * The JSONB fields the applier deep-merges template-UNDER-existing onto an
 * EXISTING tool row (`create-from-definition.ts`, existing-tool `.set({...})`,
 * each via `mergePreservingExisting`). Derived from that block and pinned by
 * `capability-drift.projection-parity.tripwire.test.ts` — a new merged field
 * there without an entry here fails the tripwire by name.
 */
export const PROJECTED_TOOL_MERGE_FIELDS = ["config", "metadata"] as const;

/** The subset of a definition tool the merge drift check reads. */
export interface DefinitionToolRow {
  name?: unknown;
  config?: unknown;
  metadata?: unknown;
}

/**
 * Tool-row drift on the merged JSONB fields: a tool DRIFTS exactly when a
 * re-apply would change it, i.e. the template declares a key path the live row
 * lacks. Computed with the applier's OWN merge, so the diff and the convergence
 * cannot disagree:
 *   - after one apply every declared path exists and the merge is the identity,
 *     so a converged row never re-applies on the next boot;
 *   - a user override (an existing leaf that differs from the template) is
 *     never drift, because the merge keeps it;
 *   - runtime keys the template never declares (sync run state, watermarks)
 *     are never drift.
 */
export function capabilityToolMergeDrift(
  installedToolRows: InstalledToolRow[],
  declaredTools: DefinitionToolRow[]
): { drifted: string[] } {
  const installedByName = new Map(
    installedToolRows.map((row) => [row.name, row])
  );
  const drifted: string[] = [];
  for (const tool of declaredTools) {
    // Same skip as the skill / verb-catalog diffs: an interpolated name cannot
    // be matched exactly, and an absent tool is missingToolMemberships' concern.
    if (typeof tool.name !== "string" || tool.name.includes("{{")) continue;
    const installed = installedByName.get(tool.name);
    if (!installed) continue;
    const differs = PROJECTED_TOOL_MERGE_FIELDS.some((field) => {
      const template = tool[field];
      if (!isPlainObject(template)) return false;
      const live = isPlainObject(installed[field]) ? installed[field] : {};
      return (
        canonicalJson(mergePreservingExisting(template, live)) !==
        canonicalJson(live)
      );
    });
    if (differs) drifted.push(tool.name);
  }
  return { drifted };
}

/** A way row of an installed tool (`tool-methods.ts`): `methodOf` = its anchor. */
export interface InstalledToolWayRow {
  methodOf: string | null;
  authMethod: string | null;
  credentialRef: string | null;
  metadata?: unknown;
}

/**
 * Drift on what a re-apply OVERWRITES from a tool's declaration: the tool row's
 * `description`, and per declared method the way row's `credentialRef` and
 * label (matched by `methodOf` + the method key; a missing way row is drift).
 * A `credentialRef` naming one of the template's own `vault[].ref`s is not
 * compared: install stores the created `vault://<id>` in its place. A value
 * carrying a `{{param}}` is not compared either (interpolated at install).
 */
export function capabilityToolDeclarationDrift(
  installedToolRows: Array<{
    id: string;
    name: string;
    description?: string | null;
  }>,
  installedWayRows: InstalledToolWayRow[],
  definition: {
    tools?: ReadonlyArray<
      CapabilityAuthToolSource & { name?: unknown; description?: unknown }
    >;
    vault?: ReadonlyArray<{ ref: string }>;
  }
): { drifted: string[] } {
  const vaultRefs = new Set((definition.vault ?? []).map((v) => v.ref));
  const templated = (v: string | null) => !!v && v.includes("{{");
  const drifted: string[] = [];
  for (const tool of definition.tools ?? []) {
    if (typeof tool.name !== "string" || tool.name.includes("{{")) continue;
    const rows = installedToolRows.filter((r) => r.name === tool.name);
    if (rows.length === 0) continue;
    const description = tool.description;
    const descriptionDiffers =
      typeof description === "string" &&
      !templated(description) &&
      !rows.some((r) => r.description === description);
    const ids = new Set(rows.map((r) => r.id));
    const ways = installedWayRows.filter(
      (w) => w.methodOf && ids.has(w.methodOf)
    );
    const waysDiffer =
      tool.methods !== undefined &&
      toolAuthMethods(tool).some((m) => {
        if (!m.credentialRef) return false;
        const way = ways.find((w) => w.authMethod === m.key);
        if (!way) return true;
        const label =
          (way.metadata as { authMethod?: { label?: string | null } } | null)
            ?.authMethod?.label ?? null;
        if (!templated(m.label) && label !== m.label) return true;
        return (
          !vaultRefs.has(m.credentialRef) &&
          !templated(m.credentialRef) &&
          way.credentialRef !== m.credentialRef
        );
      });
    if (descriptionDiffers || waysDiffer) drifted.push(tool.name);
  }
  return { drifted };
}

/**
 * The ONE projected skill field whose `{{token}}`s are NOT install-time params:
 * a `providerSpec` holds RUNTIME verb arguments, and the applier restores it RAW
 * after interpolating the definition (`create-from-definition.ts`).
 * `PROJECTED_SKILL_FIELDS` is a `Record<string, …>`, so the type system cannot
 * tie this name to it — `capability-drift.test.ts` asserts it is a real key.
 */
export const RUNTIME_PLACEHOLDER_SKILL_FIELDS = ["providerSpec"] as const;

/**
 * Every tool field the applier writes from the INTERPOLATED definition: the
 * match-key `name`, the overwritten `description` (`applyTemplateToExistingTool`)
 * and the merged JSONB (`PROJECTED_TOOL_MERGE_FIELDS`, which a NEW tool row gets
 * whole). `credentialRef` is not here: its tokens are the credential guard's
 * (`requiredParamSecretsExist`), and `capabilities` is derived from the skills.
 */
export const PLACEHOLDER_CARRYING_TOOL_FIELDS = [
  "name",
  "description",
  ...PROJECTED_TOOL_MERGE_FIELDS,
] as const;

/**
 * WHERE a definition still carries an install-time `{{param}}` — on any field a
 * paramless (`{}`) re-apply would re-interpolate and write.
 *
 * The reconcile re-applies a drifted template with NO params, so every such
 * token becomes a blank (or a default) the installer never chose: an agent id
 * baked into code, a host in a tool's config. It used to look at skill NAMES
 * only, so a template whose names were plain but whose code baked a param
 * (unipile-linkedin's account id) was re-applied with `{}` — the code blanked,
 * an approved skill demoted, and the container stamped converged.
 *
 * The scanned set is DERIVED, never hand-listed: skill `name` + every
 * `PROJECTED_SKILL_FIELDS` key (pinned to the applier's own `.set({...})` by the
 * projection-parity tripwire) minus `RUNTIME_PLACEHOLDER_SKILL_FIELDS`; tools by
 * `PLACEHOLDER_CARRYING_TOOL_FIELDS`. Whole declared values are scanned (not the
 * update's narrowed projection), because a skill or tool MISSING from the pod is
 * CREATED with the whole value. `{{vault:<ref>}}` is not a param — it resolves
 * from the template's own vault on every apply.
 *
 * `vault[].value` / `credentialRef` tokens are deliberately out of scope: a
 * re-apply never needs them once the secret exists (`requiredParamSecretsExist`).
 */
export function installTimePlaceholders(definition: {
  skills?: ReadonlyArray<Record<string, unknown>>;
  tools?: ReadonlyArray<Record<string, unknown>>;
}): Array<{ where: string; tokens: string[] }> {
  const runtime = new Set<string>(RUNTIME_PLACEHOLDER_SKILL_FIELDS);
  const skillFields = [
    "name",
    ...Object.keys(PROJECTED_SKILL_FIELDS).filter((k) => !runtime.has(k)),
  ];
  const found: Array<{ where: string; tokens: string[] }> = [];
  const scan = (
    kind: "skill" | "tool",
    row: Record<string, unknown>,
    fields: readonly string[]
  ) => {
    for (const field of fields) {
      const tokens = paramPlaceholderTokens(row[field]);
      if (tokens.length > 0) {
        found.push({
          where: `${kind} "${String(row.name)}" ${field}`,
          tokens,
        });
      }
    }
  };
  for (const s of definition.skills ?? []) scan("skill", s, skillFields);
  for (const t of definition.tools ?? [])
    scan("tool", t, PLACEHOLDER_CARRYING_TOOL_FIELDS);
  return found;
}

/**
 * Diff a definition's PROJECTED verb catalog against what the live tool rows
 * carry (both matched by tool NAME, then by verb `id` inside).
 *
 * The projection is NOT recomputed here: the caller passes what
 * `deriveToolVerbs` — the one applier-side projection — produced, so the
 * comparator can never disagree with what a re-apply would write. Entries are
 * compared WHOLE (canonicalJson), so every field that projection emits, present
 * and future, is covered without editing this function; that is deliberately a
 * different shape from `PROJECTED_SKILL_FIELDS`, which cannot compare whole rows
 * because a live `skills` row also carries DB-owned state the template never
 * projects.
 *
 * SUBSET semantics, mirroring the applier's additive contract: a live verb the
 * template does not declare (e.g. one minted by `createDeclarativeVerb`) is NOT
 * drift. A tool the graph is missing entirely is `missingToolMemberships`'
 * concern, not this one — absent here means "nothing to compare", never drift.
 */
export function capabilityVerbCatalogDrift(
  installedToolRows: InstalledToolRow[],
  projectedVerbsByToolName: Map<string, ToolVerbCatalogEntry[]>
): { drifted: string[] } {
  const installedByName = new Map(
    installedToolRows.map((row) => [row.name, row])
  );
  const drifted: string[] = [];

  for (const [toolName, projected] of projectedVerbsByToolName) {
    // Same reason `capabilityDefinitionDrift` skips a templated skill name: the
    // live row's name was interpolated at install with params this diff has no
    // access to, so exact-name matching can never resolve it.
    if (toolName.includes("{{")) continue;
    const installed = installedByName.get(toolName);
    if (!installed) continue;
    const liveById = new Map(
      (installed.capabilityCatalog ?? []).map((v) => [v.id, v])
    );
    const differs = projected.some((verb) => {
      const live = liveById.get(verb.id);
      return !live || canonicalJson(live) !== canonicalJson(verb);
    });
    if (differs) drifted.push(toolName);
  }

  return { drifted };
}
