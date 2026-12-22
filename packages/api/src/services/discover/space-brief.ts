/**
 * THE space brief — what an agent needs to WORK inside one workspace (space):
 * what it is for, the voice to adopt, the domain expertise it declares, what
 * to collect, the kinds that live here, and the playbooks it runs.
 *
 * WHY (2026-09-28). An agent asked to store brand assets on the pod filed
 * generic `file` entities, because nothing it read told it that Brand Library
 * has `brand-asset` / `brand-color` / `brand-font` kinds. `set_workspace_focus`
 * answered "Focused on Brand Library" and nothing else; light orient carried
 * only `onboarding.goal`; and pinned `startHere.topKinds` ranked pod-wide
 * counts, so the space's own kinds were crowded out.
 *
 * ONE assembly, served by every door that pins a space (`set_workspace_focus`,
 * `orient` with a workspaceId). It reuses the doors orient already reads
 * through: the workspace row's authored purpose (`resolveSpacePurpose`, the same
 * rule orient's workspace DTO and diagnose apply), the stored brief read
 * through THE reader (`readSpaceBrief`, `@synap-core/types/space-brief`), the
 * lens-ranked profile listing (`readRankedLensProfiles`, shared with
 * `startHere.topKinds`), and the ONE playbook list door.
 *
 * Compact by construction: empty sections are OMITTED (no nulls, no `[]`),
 * lists are capped with a total. A section that could not be READ is
 * `{ status: "unavailable" }` — never folded into "this space has none".
 */

import {
  db,
  workspaces,
  propertyDefs,
  eq,
  and,
  isNotNull,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  readSpaceBrief,
  resolveAuthoredDescription,
  resolveSpacePurpose as resolveSpacePurposeLeaf,
  type SpaceBriefSkillRef,
} from "@synap-core/types/space-brief";
import type { HubProtocolCaller } from "../../routers/hub-protocol/rest/_shared.js";
import { resolveProfileDescription } from "../../utils/profile-presentation.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { profileDisplayName, type RankedProfile } from "./profile-ranking.js";
import { readRankedLensProfiles, type LensProfile } from "./start-here.js";

/** One-line cap for a kind / playbook description in the brief. */
export const BRIEF_LINE_CAP = 120;
/** Authored prose cap (purpose, persona, an expertise item, the bar). */
export const BRIEF_PROSE_CAP = 240;
/** Kinds listed before `keyKindsTotal` says how many more exist. */
export const BRIEF_KIND_CAP = 12;
/** Playbooks listed before `total` says how many more exist. */
export const BRIEF_PLAYBOOK_CAP = 8;
/**
 * HARD cap on the serialized brief (UTF-8 bytes). It rides on `orient` and on
 * every `set_workspace_focus` reply, so it must stay a briefing, not the
 * template. Over budget, sections are shed in `TRIM_LADDER` order and NAMED in
 * `trimmed` — the full onboarding spec stays one call away (orient
 * detail:'full').
 *
 * 2 KB (founder decision, 2026-09-28; was 1536). Re-measured with W3's
 * steady-state fields (purpose, anchors, rule refs) through this assembly
 * from the REAL templates (worst case: every template kind owned, every
 * template playbook active, root anchor resolved, every rule installed) —
 * `space-brief.templates.test.ts` asserts all 26 briefed templates fit:
 * Brand Library 2024 B (sheds starters, blind spots, collect prose; keeps
 * purpose, persona, anchors, rule keys, every kind's prose), CRM 1789 B,
 * largest content-studio 2030 B. Since 2026-12-01 the PROTECTED BLOCK below
 * (purpose, persona, `always` skill refs, rule keys) is never shed, so the
 * same test also prints each protected element's bytes for Content OS, CRM
 * and Brand Library (`[space-brief parts]`): the budget stays visible.
 */
export const BRIEF_BUDGET_BYTES = 2048;

/**
 * THE PROTECTED BLOCK — what `fitBrief` never sheds, whatever the budget:
 *   - `purpose` and `persona` (what the space is for, and for whom / in which
 *     voice), each clipped to `BRIEF_PROSE_CAP` (240) characters with "…",
 *     never removed;
 *   - the `always` skill refs, as `{ slug, mode }` (their `when` and every
 *     `on-demand` ref are shed like any other section);
 *   - the rule KEYS (`rules`; `rulesTotal` says how many exist when capped).
 * WHY (audit 56cda355, 2026-12-01): the intelligence service prepends a
 * space's `always` skills from THIS fitted brief (`dynamic-skill-loader.ts`
 * reads `orient(...).brief.skills`), so a shed `skills` meant Content OS's
 * creative-director never reached an agent turn; and a pinned orient lost the
 * space's purpose and rules to keep kind names an agent can re-read with
 * `list_profiles`.
 *
 * A space whose brief fits keeps ALL of it. Only when the brief is still over
 * budget once everything else has gone does the block shrink, to a FLOOR it
 * can always keep: the first `BRIEF_ALWAYS_SKILL_CAP` (4) always refs and the
 * first `BRIEF_RULE_KEY_CAP` (6) rule keys that are at most
 * `BRIEF_REF_BYTE_CAP` (48) bytes; refs beyond that floor are shed last
 * first. A ref is never clipped (a clipped slug names no skill). Then
 * persona and purpose are clipped BY BYTES (whole code points, "…"), never
 * removed. The budget is UTF-8 bytes of the serialised JSON, so every bound
 * here is in bytes too: 240 characters of 'é', '"' or CJK are 480-720 B.
 *
 * Shed order (what goes, first to last), each step named in `trimmed`:
 *   1. the `TRIM_LADDER` rungs below (the playbook list goes before the
 *      `fetch` hints and anchors); anything shed that then fits again is
 *      restored from the input (`BACKFILL`);
 *   2. the tail of `fitBrief`: each kind's prose, `skills.when`,
 *      `skills.onDemand`, then kind names from the end (their total kept);
 *   3. the FINAL steps (`FINAL_STEPS`): rule keys and always refs beyond the
 *      floor; oversized identity strings (a kind's display name, a slug over
 *      128 B, a root anchor over 200 B, a space name over 120 B); then
 *      persona and last purpose, clipped by bytes.
 * After step 3 every field left is bounded, so the brief always fits: worst
 * case about 1.89 KB (sum in `FINAL_STEPS`; proved by the "floor" test).
 */
export const BRIEF_ALWAYS_SKILL_CAP = 4;
export const BRIEF_RULE_KEY_CAP = 6;
/** A ref's bytes as serialised, quotes excluded (`jsonBytes`). */
export const BRIEF_REF_BYTE_CAP = 48;
/** Last resort only: a kind slug over this many bytes is dropped. */
const BRIEF_SLUG_BYTE_CAP = 128;
/** Last resort only: a root anchor over this many bytes is dropped. */
const BRIEF_ANCHOR_BYTE_CAP = 200;
/** Context anchors with an entity id served in `anchors.contextRefs`. */
export const BRIEF_CONTEXT_REF_CAP = 8;
/** Stored `fetch` hints served in `fetch`. */
export const BRIEF_FETCH_HINT_CAP = 6;
/** Last resort only: the space name is clipped to this many bytes. */
const BRIEF_NAME_BYTE_CAP = 120;

const logger = createLogger({ module: "space-brief" });

interface Unavailable {
  status: "unavailable";
}
const UNAVAILABLE: Unavailable = { status: "unavailable" };

/** A stored `fetch` hint, as served (lines clipped to `BRIEF_LINE_CAP`). */
export interface BuiltFetchHint {
  kind?: string;
  query?: string;
  note?: string;
}

export interface SpaceBriefKind {
  slug: string;
  /** Omitted when it only restates the slug ("brand-asset" → "Brand Asset"). */
  name?: string;
  /** Entities of this kind IN THIS SPACE (never the pod-wide total). */
  entityCount: number;
  description?: string;
}

/**
 * The BUILT brief — the compact briefing an agent receives when it pins a
 * space (`set_workspace_focus`, pinned `orient`). Not the stored brief: that
 * is `SpaceBrief` in `@synap-core/types/space-brief`, read through
 * `readSpaceBrief`; this is assembled FROM it plus live reads (kinds,
 * playbooks), capped at `BRIEF_BUDGET_BYTES`.
 */
export interface BuiltSpaceBrief {
  workspaceId: string;
  name: string;
  /** `resolveSpacePurpose` — the ONE ladder every door uses. */
  purpose?: string;
  /**
   * `onboarding.framing` — the voice/expertise to adopt here. Protected:
   * never shed to fit (clipped to `BRIEF_PROSE_CAP`).
   */
  persona?: string;
  /**
   * What to read first. `root` = THE entity this space is about (its id once
   * the pod resolved it, else the kind to read); `context` = kinds to read too.
   */
  anchors?: {
    root?: { kind: string; entityId?: string };
    context?: string[];
    /**
     * The `context` anchors the pod resolved to ONE entity: `{ kind,
     * entityId }`, at most `BRIEF_CONTEXT_REF_CAP`. `context` (kind slugs)
     * stays as it was: published readers join it as strings. Shed before
     * `context` and before `rules` (`anchors.contextRefs`).
     */
    contextRefs?: Array<{ kind: string; entityId: string }>;
  };
  /**
   * Where to look before acting (the stored `fetch` hints, at most
   * `BRIEF_FETCH_HINT_CAP`). Shed before the rule keys (`fetch`).
   */
  fetch?: BuiltFetchHint[];
  /**
   * Keys of the rules this space's template installed (the brief's refs).
   * Protected: never shed to fit (bounded by `BRIEF_RULE_KEY_CAP`).
   */
  rules?: string[];
  /** Present only when `rules` was capped: how many rule keys exist. */
  rulesTotal?: number;
  /**
   * Skills this space declares. An `always` one is already prepended to a
   * session started here; the list is how the agent knows the rest. The
   * `always` refs (`{ slug, mode }`) are protected: never shed to fit; `when`
   * and the on-demand refs may be (`trimmed`: `skills.when`, `skills.onDemand`).
   */
  skills?: SpaceBriefSkillRef[];
  expertise?: { starters?: string[]; blindSpots?: string[]; bar?: string };
  /** What this space wants filled: kind + what to capture. */
  collect?: Array<{ kind: string; what?: string; cardinality?: string }>;
  /** The kinds that live here — write THESE, not a generic kind. */
  keyKinds?: SpaceBriefKind[] | Unavailable;
  /** Present only when `keyKinds` was capped. */
  keyKindsTotal?: number;
  playbooks?:
    | {
        /**
         * Emptied (total kept) before purpose, persona, root anchor and kinds.
         * Emptied, never removed: published clients read `items.length`.
         */
        items: Array<{ id: string; name: string; description?: string }>;
        total: number;
      }
    | Unavailable;
  /** Sections shed to fit `BRIEF_BUDGET_BYTES`, in the order they were cut. */
  trimmed?: string[];
  more: string;
}

/**
 * `text` cut to at most `cap` UTF-16 units with "…", never splitting a
 * surrogate pair (a lone `\ud83d` serialises as an escape naming nothing).
 */
function clipChars(text: string, cap: number): string {
  if (text.length <= cap) return text;
  let head = text.slice(0, cap - 1);
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  return `${head}…`;
}

/** UTF-8 bytes of `s` serialised as a JSON string, quotes excluded. */
const jsonBytes = (s: string): number =>
  Buffer.byteLength(JSON.stringify(s), "utf8") - 2;

/**
 * `text` cut so it serialises in at most `maxBytes` bytes (`jsonBytes`):
 * whole code points, "…" (3 B) appended when cut. Never empty: its floor is
 * "…" alone, even when `maxBytes` is below 3.
 */
function clipBytes(text: string, maxBytes: number): string {
  if (jsonBytes(text) <= maxBytes) return text;
  let out = "";
  let used = 0;
  for (const cp of text) {
    const n = jsonBytes(cp);
    if (used + n + 3 > maxBytes) break;
    out += cp;
    used += n;
  }
  return `${out}…`;
}

/** Whitespace-collapsed, trimmed, capped — or undefined when empty. */
function line(value: unknown, cap: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const t = value.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return clipChars(t, cap);
}

function lines(value: unknown, cap: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.map((v) => line(v, cap)).filter((v): v is string => !!v);
  return out.length ? out : undefined;
}

/**
 * The authored-description check and THE purpose ladder live in the leaf
 * (`@synap-core/types/space-brief`) so the browser and relay apply the same
 * rule: authored description (never a `Domain: x` placeholder) >
 * brief.purpose > onboarding.goal. Re-exported here for the pod's callers.
 */
export { resolveAuthoredDescription };

/**
 * THE purpose ladder — a thin call into the leaf. Every pod door that says
 * what a space is for goes through this (tripwire:
 * `__tripwires__/space-purpose-one-ladder.test.ts`).
 */
export function resolveSpacePurpose(
  description: unknown,
  settings: unknown
): string | null {
  return resolveSpacePurposeLeaf({ description, settings });
}

/** One-line cap for a space's purpose in a LIST of spaces (orient light, find). */
export const SPACE_PURPOSE_LINE_CAP = 120;

/**
 * A space's purpose as ONE list line: `resolveSpacePurpose`, whitespace
 * collapsed, clipped to `SPACE_PURPOSE_LINE_CAP`. The full purpose rides in
 * the pinned space's brief; a list of 13 spaces at 220 chars each was ~2.9 KB.
 */
export function spacePurposeLine(
  description: unknown,
  settings: unknown
): string | undefined {
  return line(
    resolveSpacePurpose(description, settings),
    SPACE_PURPOSE_LINE_CAP
  );
}

export interface SpaceBriefWorkspaceRow {
  id: string;
  name: string;
  description: string | null;
  settings: unknown;
}

/** Profile ids this workspace extends with an overlay property def. */
async function readOverlayProfileIds(
  workspaceId: string
): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ profileId: propertyDefs.profileId })
    .from(propertyDefs)
    .where(
      and(
        eq(propertyDefs.workspaceId, workspaceId),
        isNotNull(propertyDefs.profileId)
      )
    );
  return new Set(rows.flatMap((r) => (r.profileId ? [r.profileId] : [])));
}

/**
 * PURE: the kinds that live in this space, from the lens-ranked listing.
 * A kind belongs when this workspace OWNS it, OVERLAYS it, or HOLDS entities
 * of it. Order: the onboarding `collect` order first (templates list the root
 * kind first — Brand Library's `brand-identity`), then entity count, then the
 * shared usage rank.
 */
export function selectKeyKinds(
  ranked: ReadonlyArray<RankedProfile<LensProfile>>,
  workspaceId: string,
  overlayProfileIds: ReadonlySet<string>,
  collectOrder: readonly string[]
): { kinds: SpaceBriefKind[]; total: number } {
  const order = (slug: string) => {
    const i = collectOrder.indexOf(slug);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  const belongs = ranked.filter((r) => {
    if ((r.profile.profileKind ?? "kind") !== "kind") return false;
    return (
      r.profile.workspaceId === workspaceId ||
      (!!r.profile.id && overlayProfileIds.has(r.profile.id)) ||
      r.entityCount > 0
    );
  });
  belongs.sort(
    (a, b) =>
      order(a.profile.slug) - order(b.profile.slug) ||
      b.entityCount - a.entityCount ||
      a.rank - b.rank
  );
  return {
    total: belongs.length,
    kinds: belongs.slice(0, BRIEF_KIND_CAP).map((r) => {
      const description = line(
        resolveProfileDescription(r.profile),
        BRIEF_LINE_CAP
      );
      const name = profileDisplayName(r.profile);
      const restatesSlug =
        name.toLowerCase() === r.profile.slug.replace(/[-_]+/g, " ");
      return {
        slug: r.profile.slug,
        ...(restatesSlug ? {} : { name }),
        entityCount: r.entityCount,
        ...(description ? { description } : {}),
      };
    }),
  };
}

async function readSpacePlaybooks(p: {
  userId: string;
  scopes: string[];
  workspaceId: string;
}): Promise<BuiltSpaceBrief["playbooks"]> {
  try {
    const { listPlaybooksDoor } =
      await import("../../routers/hub-protocol/playbook-doors.js");
    // The ONE list door (visibility + lens). It narrows to this workspace
    // PLUS pod-wide rows; the brief keeps only this space's own.
    const { playbooks } = await listPlaybooksDoor(
      { userId: p.userId, scopes: p.scopes },
      { workspaceId: p.workspaceId, status: "active", limit: 100 }
    );
    const own = playbooks.filter((pb) => pb.workspaceId === p.workspaceId);
    if (own.length === 0) return undefined;
    return {
      total: own.length,
      items: own.slice(0, BRIEF_PLAYBOOK_CAP).map((pb) => {
        const description = line(pb.description, BRIEF_LINE_CAP);
        return {
          id: pb.id,
          name: pb.name,
          ...(description ? { description } : {}),
        };
      }),
    };
  } catch {
    return UNAVAILABLE;
  }
}

export const briefBytes = (b: unknown): number =>
  Buffer.byteLength(JSON.stringify(b), "utf8");

/**
 * What to shed, least load-bearing first. The kinds that live here are the
 * brief's reason to exist (the agent that filed brand assets as `file` lacked
 * exactly them), so they go LAST, and only their prose before their names.
 */
const shortenKindDescriptions = (b: BuiltSpaceBrief, cap: number): boolean => {
  const k = b.keyKinds;
  if (!Array.isArray(k)) return false;
  let changed = false;
  for (const kind of k) {
    if (kind.description && kind.description.length > cap) {
      kind.description = clipChars(kind.description, cap);
      changed = true;
    }
  }
  return changed;
};

/**
 * Rungs `fitBrief` restores from the INPUT brief when the ladder overshot and
 * room remains: each puts back exactly what its rung deleted. Only rungs that
 * delete a whole, independent section appear here.
 */
const BACKFILL: Record<
  string,
  (b: BuiltSpaceBrief, o: BuiltSpaceBrief) => boolean
> = {
  fetch: (b, o) => !!o.fetch && ((b.fetch = o.fetch), true),
  "anchors.context": (b, o) =>
    !!o.anchors?.context &&
    ((b.anchors = { ...b.anchors, context: o.anchors.context }), true),
  "anchors.contextRefs": (b, o) =>
    !!o.anchors?.contextRefs &&
    ((b.anchors = { ...b.anchors, contextRefs: o.anchors.contextRefs }), true),
};

const TRIM_LADDER: Array<[string, (b: BuiltSpaceBrief) => boolean]> = [
  [
    "expertise.starters",
    (b) => !!b.expertise?.starters && (delete b.expertise.starters, true),
  ],
  [
    "expertise.blindSpots",
    (b) => !!b.expertise?.blindSpots && (delete b.expertise.blindSpots, true),
  ],
  [
    "collect.what",
    (b) =>
      !!b.collect?.some((c) => c.what) &&
      (b.collect.forEach((c) => delete c.what), true),
  ],
  [
    "playbooks.description",
    (b) => {
      const pb = b.playbooks;
      if (!pb || "status" in pb || !pb.items.some((i) => i.description))
        return false;
      pb.items.forEach((i) => delete i.description);
      return true;
    },
  ],
  ["expertise", (b) => !!b.expertise && (delete b.expertise, true)],
  // keyKinds already follow collect's order; the list itself is the cheap half.
  ["collect", (b) => !!b.collect && (delete b.collect, true)],
  // The playbook LIST goes before the authored anchors and `fetch` hints, and
  // before purpose, persona, the root anchor and the kinds (founder order
  // 2026-09-28; moved above `fetch` 2026-12-21: the Builder space, 37
  // playbooks, shed its repo map and fetch hint while 630 B stayed free, yet
  // the list is one `list_playbooks` call away): its `total` stays, so the
  // agent knows to call list_playbooks. `items: []`, not deleted — synap-cli <= de24716
  // reads `playbooks.items.length` unguarded.
  [
    "playbooks.items",
    (b) => {
      const pb = b.playbooks;
      if (!pb || "status" in pb || pb.items.length === 0) return false;
      pb.items = [];
      return true;
    },
  ],
  // Below `rules` (protected, never on the ladder) and below the playbook
  // list: the served `fetch` hints and the context anchors' entity ids go
  // before the kind-slug list does.
  ["fetch", (b) => !!b.fetch && (delete b.fetch, true)],
  [
    "anchors.contextRefs",
    (b) => {
      if (!b.anchors?.contextRefs) return false;
      delete b.anchors.contextRefs;
      if (!Object.keys(b.anchors).length) delete b.anchors;
      return true;
    },
  ],
  [
    "anchors.context",
    (b) => {
      if (!b.anchors?.context) return false;
      delete b.anchors.context;
      if (!Object.keys(b.anchors).length) delete b.anchors;
      return true;
    },
  ],
  ["keyKinds.description:60", (b) => shortenKindDescriptions(b, 60)],
  // No rung touches the PROTECTED BLOCK (purpose, persona, rule keys, always
  // refs): it shrinks only in `FINAL_STEPS`. The shed-able half of `skills`
  // (`when`, the on-demand refs) goes in `fitBrief`'s tail.
];

/**
 * The indexes of the PROTECTED FLOOR of a ref list: the first `cap` refs of
 * at most `BRIEF_REF_BYTE_CAP` bytes. Every other ref is beyond the bound.
 */
function floorIndexes(refs: readonly string[], cap: number): Set<number> {
  const keep = new Set<number>();
  refs.forEach((ref, i) => {
    if (keep.size < cap && jsonBytes(ref) <= BRIEF_REF_BYTE_CAP) keep.add(i);
  });
  return keep;
}

/**
 * Drop, last first, the refs beyond the floor while the brief is over
 * budget. Returns how many went.
 */
function shedBeyondFloor<T>(
  items: T[],
  ref: (t: T) => string | undefined,
  cap: number,
  over: () => boolean,
  onDrop?: () => void
): number {
  const own = items.map((t) => ref(t));
  const keep = floorIndexes(
    own.filter((r): r is string => r !== undefined),
    cap
  );
  // Map floor positions (among own refs) back to item indexes.
  const keepItems = new Set<number>();
  let j = 0;
  own.forEach((r, i) => {
    if (r === undefined) keepItems.add(i);
    else if (keep.has(j++)) keepItems.add(i);
  });
  let dropped = 0;
  for (let i = items.length - 1; i >= 0 && over(); i--) {
    if (keepItems.has(i)) continue;
    onDrop?.();
    items.splice(i, 1);
    dropped += 1;
  }
  return dropped;
}

/** Clip `b[key]` by bytes just enough to remove `excess` bytes. */
function clipToFit(
  b: BuiltSpaceBrief,
  key: "persona" | "purpose",
  excess: number
): boolean {
  const v = b[key];
  if (!v) return false;
  const c = clipBytes(v, jsonBytes(v) - excess);
  if (c === v) return false;
  b[key] = c;
  return true;
}

/**
 * THE FINAL STEPS: they run, in order, only while the brief is still over
 * budget after the ladder and the tail (so every kind's prose, every `when`,
 * every on-demand ref and every kind name but one are already gone). Each
 * step sees the excess with its own name already counted in `trimmed`.
 *
 * Once they have all run, every field left is bounded, so the brief fits.
 * Worst case in UTF-8 bytes, keys and punctuation included: workspaceId 53,
 * name 130, purpose "…" 16, persona "…" 16, root anchor 220, rule keys 316 +
 * rulesTotal 30, always refs 315, one kind 184 + keyKindsTotal 33, playbooks
 * 50, `trimmed` with every step name 375, `more` ~147, braces 1: about
 * 1 890 B of 2 048. The "floor" test builds that worst case.
 */
const FINAL_STEPS: Array<
  [string, (b: BuiltSpaceBrief, excess: () => number) => boolean]
> = [
  [
    "rules.bounded",
    (b, excess) => {
      if (!b.rules) return false;
      const total = b.rules.length;
      // `rulesTotal` (the "+k more") lands before the first drop, so the
      // excess that decides each drop already counts its bytes.
      const dropped = shedBeyondFloor(
        b.rules,
        (r) => r,
        BRIEF_RULE_KEY_CAP,
        () => excess() > 0,
        () => {
          b.rulesTotal = total;
        }
      );
      if (!dropped) return false;
      if (!b.rules.length) delete b.rules;
      logger.warn(
        { workspaceId: b.workspaceId, droppedRules: dropped },
        "space brief: over budget — rule keys beyond the floor dropped"
      );
      return true;
    },
  ],
  [
    "skills.always.bounded",
    (b, excess) => {
      if (!b.skills) return false;
      const dropped = shedBeyondFloor(
        b.skills,
        (s) => (s.mode === "always" ? s.slug : undefined),
        BRIEF_ALWAYS_SKILL_CAP,
        () => excess() > 0
      );
      if (!dropped) return false;
      if (!b.skills.length) delete b.skills;
      logger.warn(
        { workspaceId: b.workspaceId, droppedSkills: dropped },
        "space brief: over budget — always refs beyond the floor dropped"
      );
      return true;
    },
  ],
  [
    "identity.oversized",
    (b) => {
      let changed = false;
      const k = b.keyKinds;
      if (Array.isArray(k)) {
        for (const kind of k)
          if (kind.name !== undefined) {
            delete kind.name;
            changed = true;
          }
        const kept = k.filter((x) => jsonBytes(x.slug) <= BRIEF_SLUG_BYTE_CAP);
        if (kept.length < k.length) {
          b.keyKindsTotal = b.keyKindsTotal ?? k.length;
          if (kept.length) b.keyKinds = kept;
          else delete b.keyKinds;
          changed = true;
        }
      }
      const root = b.anchors?.root;
      if (root && briefBytes(root) > BRIEF_ANCHOR_BYTE_CAP) {
        delete b.anchors!.root;
        if (!Object.keys(b.anchors!).length) delete b.anchors;
        changed = true;
      }
      const name = clipBytes(b.name, BRIEF_NAME_BYTE_CAP);
      if (name !== b.name) {
        b.name = name;
        changed = true;
      }
      return changed;
    },
  ],
  ["persona:bytes", (b, excess) => clipToFit(b, "persona", excess())],
  ["purpose:bytes", (b, excess) => clipToFit(b, "purpose", excess())],
];

/**
 * Shed sections until the brief fits, in the documented order (see THE
 * PROTECTED BLOCK): the ladder, the tail, then `FINAL_STEPS`. The protected
 * block is never removed: the final steps only shrink it to its floor.
 */
export function fitBrief(
  brief: BuiltSpaceBrief,
  budget = BRIEF_BUDGET_BYTES
): BuiltSpaceBrief {
  const b = structuredClone(brief);
  const trimmed: string[] = [];
  const size = () => briefBytes({ ...b, trimmed });
  for (const [name, shed] of TRIM_LADDER) {
    if (size() <= budget) break;
    if (shed(b)) trimmed.push(name);
  }
  // Back-fill: a rung can overshoot (it sheds a whole section), so the brief
  // may fit with room to spare. Put back, most valuable (latest shed) first,
  // what still fits, copied from the input. Only when the ladder alone made it
  // fit: past that, a tail step has already shortened other sections.
  if (size() <= budget) {
    for (const name of [...trimmed].reverse()) {
      const restore = BACKFILL[name];
      if (!restore) continue;
      const saved = { anchors: b.anchors, fetch: b.fetch };
      const rest = trimmed.filter((n) => n !== name);
      restore(b, brief);
      if (briefBytes({ ...b, trimmed: rest }) <= budget) {
        trimmed.splice(0, trimmed.length, ...rest);
      } else {
        b.anchors = saved.anchors;
        b.fetch = saved.fetch;
        if (b.anchors === undefined) delete b.anchors;
        if (b.fetch === undefined) delete b.fetch;
      }
    }
  }
  // Last resort, one item at a time from the tail: kind prose, then the
  // shed-able half of the declared skills, then list tails (keeping their
  // true totals).
  while (size() > budget) {
    const described = Array.isArray(b.keyKinds)
      ? b.keyKinds.filter((k) => k.description)
      : [];
    if (described.length) {
      delete described[described.length - 1]!.description;
      if (!trimmed.includes("keyKinds.description"))
        trimmed.push("keyKinds.description");
      continue;
    }
    // A space's DECLARED SKILLS are not a re-readable convenience like `rules`
    // (whose rows the pod applies anyway): they are what makes the space work,
    // and BOTH readers of this brief — the CLI's `orient` and the IS turn, which
    // prepends the `always` ones — read THIS object. Shedding them drops the
    // feature, not a reminder: the skill is linked and nothing shows it. So they
    // outlive every ladder rung AND the kind prose, and go only when keeping
    // them would cost a kind NAME (the brief's reason to exist).
    //
    // They used to be the LAST LADDER rung. That was not last: this tail runs
    // after the ladder, and the live Brand brief (2026-10-07, 15 kinds) reached
    // it — so the ladder shed the skill on the one space that declares it.
    //
    // And this tail was not last either (2026-12-01): shedding the WHOLE list
    // here dropped the `always` ref the IS prepends. Now only the shed-able
    // half goes: every `when`, then the on-demand refs. The `always` refs are
    // in the protected block: only `FINAL_STEPS` touches them, down to their
    // floor.
    if (b.skills?.some((s) => s.when)) {
      b.skills = b.skills.map((s) => ({ slug: s.slug, mode: s.mode }));
      trimmed.push("skills.when");
      continue;
    }
    if (b.skills?.some((s) => s.mode !== "always")) {
      const always = b.skills.filter((s) => s.mode === "always");
      if (always.length) b.skills = always;
      else delete b.skills;
      trimmed.push("skills.onDemand");
      continue;
    }
    const k = b.keyKinds;
    if (Array.isArray(k) && k.length > 1) {
      b.keyKindsTotal = b.keyKindsTotal ?? k.length;
      k.pop();
      if (!trimmed.includes("keyKinds.items")) trimmed.push("keyKinds.items");
      continue;
    }
    break;
  }
  // The FINAL steps: the protected block down to its floor, then identity
  // strings. Each sees the excess with its own name already in `trimmed`.
  for (const [name, step] of FINAL_STEPS) {
    if (size() <= budget) break;
    const withName = trimmed.includes(name) ? trimmed : [...trimmed, name];
    const excess = () => briefBytes({ ...b, trimmed: withName }) - budget;
    if (step(b, excess)) trimmed.push(name);
  }
  if (size() > budget) {
    // Unreachable: after FINAL_STEPS every field is bounded and the worst
    // case is about 1 890 B (the "floor" test). Kept as a loud guard should a
    // new unbounded field be added to the brief without a step for it.
    logger.error(
      { workspaceId: b.workspaceId, bytes: size(), budget },
      "space brief: over budget after every step — a field has no bound"
    );
  }
  if (trimmed.length) {
    // Keep `more` last on the wire.
    const { more, ...rest } = b;
    return { ...rest, trimmed, more };
  }
  return b;
}

const MORE =
  "More: list_playbooks, list_profiles (fields: get_entity), load_skill; " +
  "whole onboarding spec: orient detail:'full'. Tool names are stems.";

/**
 * Build the brief for ONE space the caller may already read. Access is the
 * CALLER's job (orient rejects an inaccessible pin; focus resolves among the
 * user's own workspaces), and the caller's includes the key's grant. This
 * never widens it: kinds come from the caller's own listing, counts from the
 * owner-floored aggregate, playbooks from the visibility-floored door. As a
 * last line it answers `unavailable` (never the brief) for a space the
 * request's key grant does not name.
 *
 * Returns `{ status: "unavailable" }` when the workspace row itself could not
 * be read — the whole brief rests on it.
 */
export async function buildSpaceBrief(p: {
  caller: HubProtocolCaller;
  userId: string;
  scopes: string[];
  workspaceId: string;
  /** The row, when the caller already loaded it (orient does). */
  workspace?: SpaceBriefWorkspaceRow;
  /** The lens listing, when the caller already started reading it. */
  ranked?: Promise<Array<RankedProfile<LensProfile>>>;
}): Promise<BuiltSpaceBrief | Unavailable> {
  // The row below is read with raw `db`, which the grant seam never reaches.
  if (spacesWithinRequestGrant([p.workspaceId]).length === 0)
    return UNAVAILABLE;
  let row = p.workspace;
  try {
    if (!row) {
      [row] = await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          description: workspaces.description,
          settings: workspaces.settings,
        })
        .from(workspaces)
        .where(eq(workspaces.id, p.workspaceId))
        .limit(1);
    }
  } catch {
    return UNAVAILABLE;
  }
  if (!row) return UNAVAILABLE;

  // THE reader: malformed parts read as absent, never half-trusted.
  const stored = readSpaceBrief(row.settings) ?? {};
  const collect = (stored.collect ?? []).map((c) => {
    const what = line(c.what, BRIEF_LINE_CAP);
    return {
      kind: c.profileSlug,
      ...(what ? { what } : {}),
      ...(c.cardinality ? { cardinality: c.cardinality } : {}),
    };
  });

  const starters = lines(stored.expertise?.starters, BRIEF_PROSE_CAP);
  const blindSpots = lines(stored.expertise?.blindSpots, BRIEF_PROSE_CAP);
  const bar = line(stored.expertise?.bar, BRIEF_PROSE_CAP);
  const expertise =
    starters || blindSpots || bar
      ? {
          ...(starters ? { starters } : {}),
          ...(blindSpots ? { blindSpots } : {}),
          ...(bar ? { bar } : {}),
        }
      : undefined;

  const rootAnchor = stored.anchors?.find((a) => a.role === "root");
  const contextKinds = [
    ...new Set(
      (stored.anchors ?? [])
        .filter((a) => a.role === "context")
        .map((a) => a.profileSlug)
    ),
  ];
  const contextRefs: Array<{ kind: string; entityId: string }> = [];
  for (const a of stored.anchors ?? []) {
    if (a.role !== "context" || !a.entityId) continue;
    if (contextRefs.some((r) => r.entityId === a.entityId)) continue;
    if (contextRefs.length < BRIEF_CONTEXT_REF_CAP)
      contextRefs.push({ kind: a.profileSlug, entityId: a.entityId });
  }
  const fetchHints: BuiltFetchHint[] = [];
  for (const f of stored.fetch ?? []) {
    const kind = line(f.profileSlug, BRIEF_LINE_CAP);
    const query = line(f.query, BRIEF_LINE_CAP);
    const note = line(f.note, BRIEF_LINE_CAP);
    if (!kind && !query) continue;
    if (fetchHints.length < BRIEF_FETCH_HINT_CAP)
      fetchHints.push({
        ...(kind ? { kind } : {}),
        ...(query ? { query } : {}),
        ...(note ? { note } : {}),
      });
  }
  const anchors =
    rootAnchor || contextKinds.length
      ? {
          ...(rootAnchor
            ? {
                root: {
                  kind: rootAnchor.profileSlug,
                  ...(rootAnchor.entityId
                    ? { entityId: rootAnchor.entityId }
                    : {}),
                },
              }
            : {}),
          ...(contextKinds.length ? { context: contextKinds } : {}),
          ...(contextRefs.length ? { contextRefs } : {}),
        }
      : undefined;
  const rules = stored.rules?.map((r) => r.key);
  const skills = stored.skills;

  const [keyKinds, playbooks] = await Promise.all([
    (async () => {
      try {
        const [ranked, overlays] = await Promise.all([
          p.ranked ??
            readRankedLensProfiles({
              caller: p.caller,
              userId: p.userId,
              workspaceId: p.workspaceId,
            }),
          readOverlayProfileIds(p.workspaceId),
        ]);
        return selectKeyKinds(
          ranked,
          p.workspaceId,
          overlays,
          collect.map((c) => c.kind)
        );
      } catch {
        return UNAVAILABLE;
      }
    })(),
    readSpacePlaybooks({
      userId: p.userId,
      scopes: p.scopes,
      workspaceId: p.workspaceId,
    }),
  ]);

  const purpose = line(
    resolveSpacePurpose(row.description, row.settings),
    BRIEF_PROSE_CAP
  );
  const persona = line(stored.framing, BRIEF_PROSE_CAP);

  return fitBrief({
    workspaceId: row.id,
    name: row.name,
    ...(purpose ? { purpose } : {}),
    ...(persona ? { persona } : {}),
    ...(anchors ? { anchors } : {}),
    ...(fetchHints.length ? { fetch: fetchHints } : {}),
    ...(rules?.length ? { rules } : {}),
    ...(skills?.length ? { skills } : {}),
    ...(expertise ? { expertise } : {}),
    ...(collect.length ? { collect } : {}),
    ...("status" in keyKinds
      ? { keyKinds }
      : keyKinds.kinds.length
        ? {
            keyKinds: keyKinds.kinds,
            ...(keyKinds.total > keyKinds.kinds.length
              ? { keyKindsTotal: keyKinds.total }
              : {}),
          }
        : {}),
    ...(playbooks ? { playbooks } : {}),
    more: MORE,
  });
}
