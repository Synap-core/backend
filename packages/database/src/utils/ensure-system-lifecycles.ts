/**
 * The LIFECYCLES of the core (system-seeded) kinds — work model L1, 0319.
 *
 * The seeder (`ensure-system-profiles.ts`) creates these kinds and their
 * status selects, their option keys read from this table
 * ({@link systemLifecycleKeys}); this pass gives each its ONE lifecycle:
 * option categories on the def (`constraints.enumOptions`, through the one
 * mapper) and the link flag (`declareLifecycle`, which also fills the columns
 * of existing rows from the read projection).
 *
 * It stays a second pass of the same boot call, not a merge into the seeder:
 * the seeder creates a def only when it is missing, so this pass is what
 * converges the defs pods already hold, and `declareLifecycle` needs the
 * profile links the seeder writes first.
 *
 * Only knowledge-work kinds a person or an agent MOVES through a life are
 * declared. Machine-run statuses (report generation, devplane deploy / run /
 * cron, tool requests) are runtime bookkeeping, not a lifecycle, and stay plain
 * selects. Template kinds (deal `commercialStage`, lead `leadStage`) are
 * declared by their catalog templates, never here.
 *
 * Categories are a principled default (2026-10-11), overridable by editing
 * this table: a closing that achieved its purpose is `done`, one that ended
 * without it is `lost`.
 *
 * CONVERGENCE (backend rule: a marker may only assert what the comparator
 * checked): there is no stored marker. Each pass compares the def's stored
 * `enumOptions` for exactly the keys this table declares and rewrites only
 * when they differ; option values the pod added stay (non-destructive union).
 */
import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import { profiles, ProfileScope } from "../schema/profiles.js";
import { profileProperties } from "../schema/profile-properties.js";
import { propertyDefs } from "../schema/property-defs.js";
import {
  buildStoredConstraints,
  normalizeEnumOptions,
  readStoredEnumOptions,
  type StoredEnumOption,
} from "./property-enum.js";
import type { LifecycleOption } from "./lifecycle-model.js";
import {
  mergeTemplateStates,
  statePartValue,
  statePartsOf,
} from "./merge-template-states.js";
import {
  SYSTEM_STATES_GIVEN_KEY,
  SYSTEM_STATES_LOGGED_KEY,
  neededSystemStateKeys,
} from "./system-needs.js";
import { declareLifecycle } from "../services/lifecycle/declare-lifecycle.js";

type Db = PostgresJsDatabase<typeof schema>;

export const SYSTEM_LIFECYCLES: ReadonlyArray<{
  profileSlug: string;
  propertySlug: string;
  options: LifecycleOption[];
}> = [
  {
    profileSlug: "task",
    propertySlug: "status",
    options: [
      { key: "todo", category: "open" },
      { key: "in-progress", category: "active" },
      { key: "done", category: "done" },
      { key: "cancelled", category: "lost" },
    ],
  },
  // Decision — accepting or rejecting one is the person's call (founder D1,
  // 21 Dec 2026, plan aad5dabc S5): an agent's move there is always a
  // proposal, and a proposed decision's next step is the person's, taken in
  // place on its own page. `superseded` stays open to agents (a newer
  // decision replaces an older one).
  {
    profileSlug: "decision",
    propertySlug: "decisionStatus",
    options: [
      { key: "proposed", category: "open" },
      { key: "accepted", category: "done", humanOnly: true },
      { key: "superseded", category: "lost" },
      { key: "rejected", category: "lost", humanOnly: true },
    ],
  },
  {
    profileSlug: "question",
    propertySlug: "questionStatus",
    options: [
      { key: "open", category: "open" },
      { key: "exploring", category: "active" },
      { key: "answered", category: "done" },
      { key: "abandoned", category: "lost" },
    ],
  },
  {
    profileSlug: "research",
    propertySlug: "researchStatus",
    options: [
      { key: "ongoing", category: "active" },
      { key: "concluded", category: "done" },
      { key: "abandoned", category: "lost" },
    ],
  },
  {
    profileSlug: "issue",
    propertySlug: "issueStatus",
    options: [
      { key: "open", category: "open" },
      { key: "investigating", category: "active" },
      { key: "fixed", category: "done" },
      { key: "wont_fix", category: "lost" },
    ],
  },
  // Snippet — stored text with variables. A draft is whatever an agent or a
  // person just wrote; `current` is a person's call (humanOnly, like the CRM
  // `outreach-angle` row): only `current` snippets reach a playbook's prompt.
  {
    profileSlug: "snippet",
    propertySlug: "snippetStatus",
    options: [
      { key: "draft", category: "open" },
      { key: "current", category: "done", humanOnly: true },
      { key: "retired", category: "lost", humanOnly: true },
    ],
  },
  // App — an app made ON the pod (a site, a private app, a landing page;
  // design 490b7334, Lane D1b). A draft is what the Website Factory or a
  // playbook just made; `live` is entered only by a person: the publish step's
  // move (after its check) reaches it as a proposal the person approves, and a
  // playbook app is born live in the bundle the person approves (founder,
  // 7 Dec 2026). `retired` ends it, also a person's call.
  {
    profileSlug: "app",
    propertySlug: "appStatus",
    options: [
      { key: "draft", category: "open" },
      { key: "live", category: "done", humanOnly: true },
      { key: "retired", category: "lost", humanOnly: true },
    ],
  },
];

/**
 * The option keys of the core lifecycle on `propertySlug`, in declared order:
 * the `constraints.enum` the seeder gives that status select, so the keys are
 * written once, here.
 */
export function systemLifecycleKeys(propertySlug: string): string[] {
  const decl = SYSTEM_LIFECYCLES.find((d) => d.propertySlug === propertySlug);
  if (!decl) {
    throw new Error(`No system lifecycle declares "${propertySlug}"`);
  }
  return decl.options.map((o) => o.key);
}

/**
 * The first option key of the core lifecycle on `propertySlug` in one
 * category (e.g. the `done` option of `appStatus`), so a caller names a state
 * by its meaning, never by a word typed again.
 */
export function systemLifecycleKeyIn(
  propertySlug: string,
  category: LifecycleOption["category"]
): string {
  const decl = SYSTEM_LIFECYCLES.find((d) => d.propertySlug === propertySlug);
  const option = decl?.options.find((o) => o.category === category);
  if (!option) {
    throw new Error(
      `No system lifecycle option "${category}" on "${propertySlug}"`
    );
  }
  return option.key;
}

export interface EnsureSystemLifecyclesResult {
  declared: string[];
  optionsUpdated: string[];
  /**
   * States Synap declares that this pod's list does not hold. They wait: a
   * start does not add a state a person may have removed. Written in the start's log, never recorded as done.
   */
  waiting: Array<{
    profileSlug: string;
    propertySlug: string;
    keys: string[];
    /** Parts of a state (`key.part`) where the pod's value differs and stays. */
    parts?: string[];
  }>;
  refused: Array<{ profileSlug: string; reason: string }>;
}

export async function ensureSystemLifecycles(
  db: Db,
  opts: {
    /**
     * The lifecycle fields' defs that existed BEFORE this start. A def not in
     * it was created by this start: it gets the full shipped list and its
     * record. Absent: no def is taken for new.
     */
    existedBefore?: ReadonlySet<string>;
  } = {}
): Promise<EnsureSystemLifecyclesResult> {
  const out: EnsureSystemLifecyclesResult = {
    declared: [],
    optionsUpdated: [],
    waiting: [],
    refused: [],
  };
  for (const decl of SYSTEM_LIFECYCLES) {
    const [profile] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(
        and(
          eq(profiles.slug, decl.profileSlug),
          eq(profiles.scope, ProfileScope.SYSTEM),
          eq(profiles.isActive, true)
        )
      )
      .limit(1);
    if (!profile) {
      out.refused.push({
        profileSlug: decl.profileSlug,
        reason: "no system profile",
      });
      continue;
    }
    const [def] = await db
      .select({
        id: propertyDefs.id,
        constraints: propertyDefs.constraints,
        uiHints: propertyDefs.uiHints,
      })
      .from(profileProperties)
      .innerJoin(
        propertyDefs,
        eq(propertyDefs.id, profileProperties.propertyDefId)
      )
      .where(
        and(
          eq(profileProperties.profileId, profile.id),
          eq(propertyDefs.slug, decl.propertySlug)
        )
      )
      .limit(1);
    if (!def) {
      out.refused.push({
        profileSlug: decl.profileSlug,
        reason: `"${decl.propertySlug}" is not linked`,
      });
      continue;
    }

    // Nothing of a person's is lost at a start. Their list is the base and
    // the ONE merge rule is the template update's (`mergeTemplateStates`):
    // their order, labels, colours, own states and removals stay. What Synap
    // gave each state part is recorded on the field (`systemStatesGiven`): a
    // part still equal to it takes Synap's change; a part that differs stays
    // the person's; a field with no record (an older pod) is not known, so
    // every difference stays. The only state a start adds back is one Synap's
    // own code needs (`neededSystemStateKeys`); any other state Synap declares
    // and the list lacks waits.
    const stored = (def.constraints ?? {}) as Record<string, unknown>;
    const live =
      readStoredEnumOptions({
        constraints: stored,
        uiHints: def.uiHints as Record<string, unknown> | null,
      }) ?? [];
    const needed = new Set(
      neededSystemStateKeys(decl.profileSlug, decl.propertySlug)
    );
    const template = decl.options as unknown as StoredEnumOption[];
    const hints = (def.uiHints ?? {}) as Record<string, unknown>;
    const isNew = opts.existedBefore ? !opts.existedBefore.has(def.id) : false;
    const recordRaw = hints[SYSTEM_STATES_GIVEN_KEY];
    const record =
      recordRaw && typeof recordRaw === "object" && !Array.isArray(recordRaw)
        ? (recordRaw as Record<string, string>)
        : null;
    // A field this start created has nothing of a person's yet: it gets the
    // whole shipped list, and the record of what was given. A field that
    // existed before without a record is "not known" (""): every difference
    // stays as the person left it. With a record, a part still equal to what
    // Synap gave is untouched (Synap's change arrives); a different one is the
    // person's (it stays).
    const { states, kept } =
      isNew || live.length === 0
        ? { states: template as StoredEnumOption[], kept: [] }
        : mergeTemplateStates({
            live,
            template,
            given: (key, part) => (record ? record[`${key}.${part}`] : ""),
            mayAdd: (o) => needed.has(o.key),
          });
    const merged = states;
    const nextRecord =
      isNew || live.length === 0 || record ? { ...(record ?? {}) } : null;
    if (nextRecord)
      for (const t of template) {
        const now = merged.find((o) => o.key === t.key);
        if (!now) continue;
        for (const part of statePartsOf(t))
          if (statePartValue(now[part]) === statePartValue(t[part]))
            nextRecord[`${t.key}.${part}`] = statePartValue(t[part]);
      }
    const recordChanged =
      nextRecord !== null &&
      JSON.stringify(nextRecord) !== JSON.stringify(record);
    // What the log names: a state Synap declares that the list lacks, and the
    // parts where the pod differs and stays. It speaks again only when this
    // set changes (the set is kept on the def, only for that).
    const logged = Array.isArray(hints[SYSTEM_STATES_LOGGED_KEY])
      ? (hints[SYSTEM_STATES_LOGGED_KEY] as unknown[]).filter(
          (x): x is string => typeof x === "string"
        )
      : [];
    let differing: string[] = [];
    if (!isNew && live.length > 0) {
      const missing = template
        .filter(
          (d) => !states.some((o) => o.key === d.key) && !needed.has(d.key)
        )
        .map((d) => d.key);
      differing = [
        ...missing.map((k) => `+${k}`),
        ...kept.map((k) => `${k.key}.${k.part}`),
      ].sort();
      if (
        differing.length > 0 &&
        JSON.stringify(differing) !== JSON.stringify(logged)
      )
        out.waiting.push({
          profileSlug: decl.profileSlug,
          propertySlug: decl.propertySlug,
          keys: missing,
          ...(kept.length > 0
            ? { parts: kept.map((k) => `${k.key}.${k.part}`).sort() }
            : {}),
        });
    }
    const loggedChanged = JSON.stringify(differing) !== JSON.stringify(logged);
    const hintsChanged = loggedChanged || recordChanged;
    const current = normalizeEnumOptions(stored.enumOptions) ?? null;
    if (
      JSON.stringify(normalizeEnumOptions(merged)) !==
        JSON.stringify(current) ||
      hintsChanged
    ) {
      const nextHints = { ...hints };
      if (differing.length > 0) nextHints[SYSTEM_STATES_LOGGED_KEY] = differing;
      else delete nextHints[SYSTEM_STATES_LOGGED_KEY];
      if (nextRecord) nextHints[SYSTEM_STATES_GIVEN_KEY] = nextRecord;
      await db
        .update(propertyDefs)
        .set({
          constraints: buildStoredConstraints({
            constraints: stored,
            enumOptions: merged,
          }),
          ...(hintsChanged ? { uiHints: nextHints } : {}),
          updatedAt: new Date(),
        })
        .where(eq(propertyDefs.id, def.id));
      if (
        JSON.stringify(normalizeEnumOptions(merged)) !== JSON.stringify(current)
      )
        out.optionsUpdated.push(decl.profileSlug);
    }

    const r = await declareLifecycle(db, {
      profileId: profile.id,
      propertySlug: decl.propertySlug,
    });
    if (r.status === "refused") {
      out.refused.push({ profileSlug: decl.profileSlug, reason: r.reason });
    } else if (r.status === "declared") {
      out.declared.push(decl.profileSlug);
    }
  }
  return out;
}
