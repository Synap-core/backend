/**
 * Template health's LIFECYCLE axis: does each kind a space's template gives a
 * `lifecycle` actually run it on the pod?
 *
 * Why it exists (2026-12-07): `campaign`, a kind two templates reuse, had NO
 * lifecycle on a live pod (the board door answered 412) while template health
 * read the space "current": drift compared only the stored version stamp with
 * the catalog's, never the live schema. This axis compares the template's
 * declaration with what the pod's ONE lifecycle reader
 * (`ProfileResolutionService.getEffectiveLifecycles`, profile-wide) answers
 * for the kind the space sees (`ProfileRepository.getBySlugsForWorkspace`,
 * the slug lens). On a kind several spaces reuse, that lifecycle is declared
 * on the overlay of the space that made it first; every space reads it.
 *
 * The rule, per declared kind the space sees (a declared kind the space does
 * not see at all is a profile problem the apply reports as a kind conflict,
 * not a lifecycle one, and is not counted here):
 *  - `no-lifecycle`  — the kind declares no lifecycle;
 *  - `other-property`— the kind's lifecycle is another property (a reused kind
 *    that already ran its own: `declareLifecycle` answered `kept`). A kind
 *    holds ONE lifecycle designation pod-wide (per-space lifecycles are the
 *    deferred C9 lens), so health says it but does not count it as drift;
 *  - `options-differ`— a template option is absent from the live lifecycle or
 *    carries another category. Live options the template does not name are
 *    NOT a difference: the re-sync converges options as a non-destructive
 *    union (template options first, then the pod's own), so extra live
 *    options are the designed state.
 *
 * Reads: one template resolution per distinct slug (cache body or the frozen
 * bundle, never a Control Plane fetch: `fetchBody: false`), one profile read
 * per space that declares a lifecycle (`Promise.all`, bounded by the page),
 * and ONE grouped lifecycle read for every profile found. Scope: the space's
 * own (identity) template; overlay packs are not checked here.
 */
import {
  db as defaultDb,
  ProfileRepository,
  ProfileResolutionService,
  readTemplateState,
  type EffectiveLifecycle,
} from "@synap/database";
import { resolveWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";

type Database = typeof defaultDb;

export interface TemplateLifecycleOption {
  key: string;
  category: string;
}

/** One kind whose live lifecycle is not the one its space's template declares. */
export interface MissingLifecycle {
  /** The kind (profile slug). */
  kind: string;
  /** What the template declares. */
  expected: { property: string; options: TemplateLifecycleOption[] };
  /** What the pod runs for that kind; `null` = no lifecycle. */
  actual: { property: string; options: TemplateLifecycleOption[] } | null;
  reason: "no-lifecycle" | "other-property" | "options-differ";
}

export interface DeclaredLifecycle {
  kind: string;
  property: string;
  options: TemplateLifecycleOption[];
}

/** The lifecycles a template's profiles declare (`profiles[].lifecycle`). Pure. */
export function declaredTemplateLifecycles(
  profiles: unknown
): DeclaredLifecycle[] {
  if (!Array.isArray(profiles)) return [];
  return profiles.flatMap((p) => {
    const profile = p as {
      slug?: unknown;
      lifecycle?: { property?: unknown; options?: unknown } | null;
    };
    const lc = profile?.lifecycle;
    if (
      typeof profile?.slug !== "string" ||
      !lc ||
      typeof lc.property !== "string"
    )
      return [];
    const options = (Array.isArray(lc.options) ? lc.options : []).flatMap(
      (o) => {
        const opt = o as { key?: unknown; category?: unknown };
        return typeof opt?.key === "string" &&
          typeof opt.category === "string"
          ? [{ key: opt.key, category: opt.category }]
          : [];
      }
    );
    return [{ kind: profile.slug, property: lc.property, options }];
  });
}

/** Compare one declaration with what the pod runs. `null` = it runs it. Pure. */
export function lifecycleMismatch(
  expected: DeclaredLifecycle,
  live: Pick<EffectiveLifecycle, "propertySlug" | "options"> | null
): MissingLifecycle | null {
  const want = { property: expected.property, options: expected.options };
  if (!live)
    return {
      kind: expected.kind,
      expected: want,
      actual: null,
      reason: "no-lifecycle",
    };
  const actual = {
    property: live.propertySlug,
    options: live.options.map((o) => ({ key: o.key, category: o.category })),
  };
  if (live.propertySlug !== expected.property)
    return {
      kind: expected.kind,
      expected: want,
      actual,
      reason: "other-property",
    };
  const liveCategory = new Map(actual.options.map((o) => [o.key, o.category]));
  const differs = expected.options.some(
    (o) => liveCategory.get(o.key) !== o.category
  );
  return differs
    ? { kind: expected.kind, expected: want, actual, reason: "options-differ" }
    : null;
}

/** The sentence a person reads for one kind that does not run its lifecycle. */
export function missingLifecycleWarning(m: MissingLifecycle): string {
  const head = `The template gives "${m.kind}" the lifecycle "${m.expected.property}"`;
  switch (m.reason) {
    case "no-lifecycle":
      return `${head}, but "${m.kind}" has no lifecycle on this pod.`;
    case "other-property":
      return `${head}, but "${m.kind}" runs "${m.actual?.property}" as its lifecycle.`;
    case "options-differ":
      return `${head}, but its options or their categories differ on this pod.`;
  }
}

export const MISSING_LIFECYCLES_UNCHECKED_WARNING =
  "The kinds' lifecycles could not be checked against the template.";

/**
 * Per space: the kinds its template declares a lifecycle for that the pod
 * does not run as declared. Every row gets an entry: `[]` = all run as
 * declared (or the space has no template / declares none); `null` = its
 * template could not be resolved, so nothing was checked. Throws on a failed
 * read (health reports it as unchecked).
 */
export async function missingLifecyclesByWorkspace(
  rows: ReadonlyArray<{ id: string; settings: unknown }>,
  deps: {
    database?: Database;
    resolve?: (
      slug: string
    ) => Promise<{ workspaceDefinition: { profiles?: unknown } } | null>;
  } = {}
): Promise<Map<string, MissingLifecycle[] | null>> {
  const database = deps.database ?? defaultDb;
  const resolve =
    deps.resolve ??
    ((slug: string) => resolveWorkspaceTemplate(slug, { fetchBody: false }));
  const out = new Map<string, MissingLifecycle[] | null>();
  const slugOf = new Map(
    rows.map((r) => [r.id, readTemplateState(r.settings)?.slug ?? null])
  );
  const slugs = [
    ...new Set([...slugOf.values()].filter((s): s is string => !!s)),
  ];
  const declaredBySlug = new Map<string, DeclaredLifecycle[] | null>(
    await Promise.all(
      slugs.map(async (slug) => {
        const resolved = await resolve(slug);
        return [
          slug,
          resolved
            ? declaredTemplateLifecycles(resolved.workspaceDefinition.profiles)
            : null,
        ] as const;
      })
    )
  );

  const checked: Array<{ id: string; declared: DeclaredLifecycle[] }> = [];
  for (const r of rows) {
    const slug = slugOf.get(r.id);
    const declared = slug ? declaredBySlug.get(slug) : [];
    if (declared === null || declared === undefined) {
      out.set(r.id, null);
    } else if (declared.length === 0) {
      out.set(r.id, []);
    } else {
      checked.push({ id: r.id, declared });
    }
  }
  if (checked.length === 0) return out;

  const repo = new ProfileRepository(database);
  const seen = await Promise.all(
    checked.map((c) =>
      repo.getBySlugsForWorkspace(
        c.declared.map((d) => d.kind),
        c.id
      )
    )
  );
  const lifecycles = await new ProfileResolutionService(
    database
  ).getEffectiveLifecycles([
    ...new Set(seen.flatMap((m) => [...m.values()].map((p) => p.id))),
  ]);
  checked.forEach((c, i) => {
    const profiles = seen[i];
    out.set(
      c.id,
      c.declared.flatMap((d) => {
        const profile = profiles.get(d.kind);
        if (!profile) return [];
        const miss = lifecycleMismatch(d, lifecycles.get(profile.id) ?? null);
        return miss ? [miss] : [];
      })
    );
  });
  return out;
}
