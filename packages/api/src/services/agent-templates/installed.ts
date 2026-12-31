/**
 * The agent templates installed on this pod, as the template seam
 * (`resolveAgentTemplate`) reads them. One read per roster, never per agent.
 * A failed read throws: "no template installed" and "could not tell" are
 * different answers.
 */

import { db, drizzleSql, eq, getTableColumns, or } from "@synap/database";
import { agentTemplates, cpCatalogCache } from "@synap/database/schema";
import { deepEqual, readMarketSource } from "../capabilities/market-source.js";
import { officialMarketSource } from "../capabilities/market-sources.js";
import {
  SURFACE_HARNESS_SLUGS,
  type HarnessDoor,
  type HarnessTemplate,
  type McpToolGroupName,
  type McpToolProfile,
} from "@synap-core/types/agents";
import {
  readAgentAccepts,
  templateRunHash,
  type AgentAccept,
  type AgentTemplateHome,
  type AgentTemplateLaunch,
  type AgentTemplateReopen,
  type AgentTemplateRun,
  type AgentTemplateWake,
} from "@synap-core/types/agent-template";

/**
 * An installed template, as the roster and the harness readers
 * (`resolveHarnessFacts`: launch and reopen doors, account door) read it.
 */
export interface InstalledAgentTemplate extends HarnessTemplate {
  slug: string;
  name: string;
  harness: string;
  aliases: string[];
  worker: boolean;
  /** The template carries a `wake` block: a runner could start its agents. */
  wakes: boolean;
  /** That block, as installed: what the roster serves a runner. */
  wake: AgentTemplateWake | null;
  /** How a run of that wake is read, as installed (served with it). */
  run: AgentTemplateRun | null;
  /** The work it accepts (`agent_templates.accepts`); `null` = every protocol. */
  accepts: AgentAccept[] | null;
  /** How a person starts a new conversation with it; null = not declared. */
  launch: AgentTemplateLaunch | null;
  /** How one of its conversations is reopened; null = not declared. */
  reopen: AgentTemplateReopen | null;
  /** How it reaches the pod; null = not declared (the floor's apply). */
  doors: HarnessDoor[] | null;
  /** The catalog version it was installed (or last converged) at. */
  version: string | null;
  /** Synap's own and still running the catalog's wake ({@link servedOfficial}). */
  official: boolean;
}

/**
 * THE served `official` (0526, review of #1956): one of Synap's own
 * templates (`agent_templates.official`: the official source AND vendor at
 * install) whose wake is still the catalog's, i.e. equal to the update
 * baseline's (`metadata.marketSource.baseline.wake`, what the catalog last
 * wrote; the reconcile's comparator). A person's local edit of the wake, or
 * "Keep mine" over a catalog update (the baseline advances, the wake stays),
 * serves false until the wake equals the baseline again; so does an Undo of
 * an applied wake update (the wake goes back, the baseline stays), until the
 * catalog's wake is applied again: a computer re-pins without a terminal
 * only a wake Synap's catalog wrote. NULL `official` (installed before 0526,
 * not yet settled by the catalog pass) and a template with no wake serve
 * false.
 */
export function servedOfficial(r: {
  official: boolean | null;
  wake: unknown;
  catalogWake: unknown;
}): boolean {
  return (
    r.official === true &&
    r.wake != null &&
    // `deepEqual` reads a key set to null and a missing key alike: for a
    // wake that is the same launch (an unset optional), so acceptable here.
    deepEqual(r.wake, r.catalogWake ?? null)
  );
}

export async function loadInstalledAgentTemplates(
  database: typeof db = db
): Promise<InstalledAgentTemplate[]> {
  const rows = await database
    .select({
      slug: agentTemplates.slug,
      name: agentTemplates.name,
      harness: agentTemplates.harness,
      aliases: agentTemplates.aliases,
      worker: agentTemplates.worker,
      wake: agentTemplates.wake,
      run: agentTemplates.run,
      accepts: agentTemplates.accepts,
      launch: agentTemplates.launch,
      reopen: agentTemplates.reopen,
      doors: agentTemplates.doors,
      official: agentTemplates.official,
      // The catalog's wake as last converged: what `official` speaks of.
      catalogWake: drizzleSql<unknown>`${agentTemplates.metadata} #> '{marketSource,baseline,wake}'`,
      // Of the metadata bag, only what `readMarketSource` reads for the
      // version: its baseline (a whole catalog definition) is reduced to
      // whether there is one.
      marketSource: drizzleSql<Record<string, unknown> | null>`CASE
        WHEN ${agentTemplates.metadata} -> 'marketSource' IS NOT NULL THEN jsonb_build_object(
          'packageSlug', ${agentTemplates.metadata} #> '{marketSource,packageSlug}',
          'packageVersion', ${agentTemplates.metadata} #> '{marketSource,packageVersion}',
          'baseline', CASE WHEN jsonb_typeof(${agentTemplates.metadata} #> '{marketSource,baseline}') IN ('object', 'array') THEN '{}'::jsonb END)
        END`,
    })
    .from(agentTemplates);
  return rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    harness: r.harness,
    aliases: Array.isArray(r.aliases) ? r.aliases : [],
    worker: r.worker,
    wakes: r.wake != null,
    wake: r.wake ?? null,
    run: r.run ?? null,
    accepts: readAgentAccepts(r.accepts) ?? null,
    launch: r.launch ?? null,
    reopen: r.reopen ?? null,
    doors: r.doors ?? null,
    version:
      readMarketSource({ marketSource: r.marketSource })?.packageVersion ??
      null,
    official: servedOfficial(r),
  }));
}

/**
 * The installed templates as a person picks one (the "Add agent" grid):
 * what the row says of itself (`mark`, `connect`, `worker`) and what its
 * catalog listing says (`description`, `tags`: the cached listing of the
 * source it was installed from, `null` and `[]` when that row is not cached).
 * A source-qualified slug (`<source>/<slug>`) names its source; a bare one is
 * the official source's. A failed read throws.
 */
export async function loadAgentTemplateCards() {
  const [rows, listed] = await Promise.all([
    db
      .select({
        slug: agentTemplates.slug,
        name: agentTemplates.name,
        harness: agentTemplates.harness,
        worker: agentTemplates.worker,
        mark: agentTemplates.mark,
        installPackage: agentTemplates.installPackage,
        connect: agentTemplates.connect,
      })
      .from(agentTemplates),
    db
      .select({
        source: cpCatalogCache.source,
        slug: cpCatalogCache.slug,
        description: cpCatalogCache.description,
        tags: cpCatalogCache.tags,
      })
      .from(cpCatalogCache)
      .where(eq(cpCatalogCache.kind, "agent")),
  ]);
  const listing = new Map(listed.map((l) => [`${l.source}|${l.slug}`, l]));
  const officialKey = officialMarketSource().cacheKey;
  return rows.map((r) => {
    const cut = r.slug.indexOf("/");
    const source = cut > 0 ? r.slug.slice(0, cut) : officialKey;
    const found = listing.get(
      `${source}|${cut > 0 ? r.slug.slice(cut + 1) : r.slug}`
    );
    return {
      slug: r.slug,
      name: r.name,
      harness: r.harness,
      description: found?.description ?? null,
      tags: found?.tags ?? [],
      worker: r.worker,
      mark: r.mark ?? null,
      installPackage: r.installPackage ?? null,
      connect: r.connect ?? null,
    };
  });
}

/**
 * The agent types that are an AI PROGRAM ON A COMPUTER (an engine): what a
 * computer's key may connect by itself, one agent per computer, like Claude
 * Code (decision 59c75aab; founder, 2026-11-07: "a type an installed agent
 * template names always takes the per-computer engine path"). It is the
 * `harness` of every INSTALLED agent template, over the harness floor's
 * surface rows (the official templates, `AGENT_HARNESSES`), which stay the
 * floor for a pod whose catalog has not installed its templates yet. Any other type (a custom name) is asked
 * for as the person (`asPerson`). A failed read throws: "not an engine" and
 * "could not tell" are different answers.
 */
export async function loadEngineAgentTypes(): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({ harness: agentTemplates.harness })
    .from(agentTemplates);
  return new Set<string>([
    ...SURFACE_HARNESS_SLUGS,
    ...rows.map((r) => r.harness),
  ]);
}

/** The MCP tool surface a template gives its agents' first key. */
export interface TemplateToolSurface {
  toolProfile: McpToolProfile;
  toolGroups: McpToolGroupName[];
}

/**
 * The tool surface an agent of `agentType` starts on, from its INSTALLED
 * template: the one the connect names (`template`) when it is installed for
 * this type, else the templates whose harness (or an alias) is this type.
 * null = no template declares one (the pod's default applies: entry). Two
 * templates of one type that name different surfaces are not guessed
 * between: null.
 * A failed read throws.
 */
export async function loadTemplateToolSurface(
  agentType: string,
  templateSlug: string | null
): Promise<TemplateToolSurface | null> {
  const forType = or(
    eq(agentTemplates.harness, agentType),
    drizzleSql`${agentTemplates.aliases} @> ${JSON.stringify([agentType])}::jsonb`
  );
  const ofType = await db
    .select({
      slug: agentTemplates.slug,
      toolProfile: agentTemplates.toolProfile,
      toolGroups: agentTemplates.toolGroups,
    })
    .from(agentTemplates)
    .where(forType);
  const named = ofType.filter((r) => r.slug === templateSlug);
  const rows = named.length > 0 ? named : ofType;
  const surfaces = new Set(
    rows.map((r) => JSON.stringify([r.toolProfile, r.toolGroups ?? []]))
  );
  const row = rows[0];
  if (!row || surfaces.size !== 1 || !row.toolProfile) return null;
  return {
    toolProfile: row.toolProfile,
    toolGroups: row.toolProfile === "entry" ? [...(row.toolGroups ?? [])] : [],
  };
}

/**
 * An installed template as `GET /api/hub/agent-templates/:slug` serves it to
 * a computer: what it needs to detect, connect and run the program, so it
 * keeps no copy of its own. `tried` is the EFFECTIVE one: a run that proved
 * THIS wake, run and home on this pod (`tried_hash` = their
 * `templateRunHash`, decision 99fec634), or the official catalog's word while
 * the template's wake, run and home still equal the catalog's (a person's
 * edit of any ends it).
 * A failed read throws.
 */
export async function loadServedAgentTemplates(slug?: string) {
  // Every column but `metadata`: of that bag only the version is served.
  const {
    metadata: _bag,
    id: _id,
    createdAt: _c,
    updatedAt: _u,
    ...cols
  } = getTableColumns(agentTemplates);
  const q = db
    .select({
      ...cols,
      version: drizzleSql<
        string | null
      >`${agentTemplates.metadata} #>> '{marketSource,packageVersion}'`,
      // The catalog's wake and run as last converged (the update baseline):
      // what the catalog's `tried` speaks of.
      catalogWake: drizzleSql<AgentTemplateWake | null>`${agentTemplates.metadata} #> '{marketSource,baseline,wake}'`,
      catalogRun: drizzleSql<AgentTemplateRun | null>`${agentTemplates.metadata} #> '{marketSource,baseline,run}'`,
      catalogHome: drizzleSql<AgentTemplateHome | null>`${agentTemplates.metadata} #> '{marketSource,baseline,home}'`,
    })
    .from(agentTemplates);
  const rows = slug
    ? await q.where(eq(agentTemplates.slug, slug)).limit(1)
    : await q.orderBy(agentTemplates.slug);
  return Promise.all(
    rows.map(async (r) => {
      const runHash = await templateRunHash({
        wake: r.wake,
        run: r.run,
        home: r.home,
      });
      const triedHere = r.triedHash != null && r.triedHash === runHash;
      // `tried` holds only the official catalog's word (any other template
      // installs and updates false): it speaks of the catalog's wake and
      // run, so it holds while the template still runs exactly those.
      const triedByCatalog =
        r.tried &&
        runHash ===
          (await templateRunHash({
            wake: r.catalogWake,
            run: r.catalogRun,
            home: r.catalogHome,
          }));
      return {
        slug: r.slug,
        name: r.name,
        harness: r.harness,
        aliases: Array.isArray(r.aliases) ? r.aliases : [],
        worker: r.worker,
        tried: triedHere || triedByCatalog,
        detect: r.detect ?? null,
        installPackage: r.installPackage ?? null,
        mcp: r.mcp ?? null,
        home: r.home ?? null,
        accepts: readAgentAccepts(r.accepts) ?? null,
        requires: r.requires ?? null,
        run: r.run ?? null,
        wake: r.wake ?? null,
        timeoutSeconds: r.timeoutSeconds ?? null,
        practices: r.practices,
        toolProfile: r.toolProfile ?? null,
        toolGroups: r.toolGroups ?? [],
        launch: r.launch ?? null,
        reopen: r.reopen ?? null,
        doors: r.doors ?? null,
        mark: r.mark ?? null,
        connect: r.connect ?? null,
        /**
         * Synap's own and still running the catalog's wake (0526,
         * {@link servedOfficial}): a computer re-pins a changed wake of one
         * without a terminal; any other change asks.
         */
        official: servedOfficial({
          official: r.official,
          wake: r.wake,
          catalogWake: r.catalogWake,
        }),
        /** When this pod proved the current wake and run; null = it has not. */
        triedAt: triedHere && r.triedAt ? r.triedAt.toISOString() : null,
        version: r.version ?? null,
      };
    })
  );
}
export type ServedAgentTemplate = Awaited<
  ReturnType<typeof loadServedAgentTemplates>
>[number];

/** The fields the LIST serves (`GET /api/hub/agent-templates`). */
export const LEAN_AGENT_TEMPLATE_FIELDS = [
  "slug",
  "name",
  "harness",
  "aliases",
  "worker",
  "tried",
  "detect",
  "installPackage",
  "mcp",
  "home",
  "accepts",
  "requires",
  "run",
  "wake",
  "timeoutSeconds",
  "official",
  "mark",
  "connect",
] as const satisfies ReadonlyArray<keyof ServedAgentTemplate>;

export function leanAgentTemplate(
  t: ServedAgentTemplate
): Pick<ServedAgentTemplate, (typeof LEAN_AGENT_TEMPLATE_FIELDS)[number]> {
  return Object.fromEntries(
    LEAN_AGENT_TEMPLATE_FIELDS.map((k) => [k, t[k]])
  ) as Pick<ServedAgentTemplate, (typeof LEAN_AGENT_TEMPLATE_FIELDS)[number]>;
}
