/**
 * Install ONE agent template (catalog kind `agent`) into `agent_templates`.
 *
 * The one write every path that installs an agent template goes through: the
 * catalog's official install (`installOfficialAgentTemplates`, founder
 * decision D8: every official agent template is installed on every pod) and a
 * marketplace install (`applyMarketInstall` `case "agent"`, which a person or
 * an approved proposal reaches; third-party templates come this way).
 *
 * The row carries the same source link every standalone installed kind
 * carries (`metadata.marketSource`): its `baseline` is the fields as
 * installed, the BASE of every later keep/drop diff. Install never overwrites:
 * a slug that is already installed is left as it is (an update is a diff the
 * person keeps or drops, never a re-install).
 *
 * `tried` is the catalog's claim that the template's wake ran on a real
 * computer. Only Synap's OWN templates are taken at their word: the official
 * source's rows published by the official vendor ({@link isOfficialAgentTemplate};
 * the official source lists other vendors too, #1754). Any other template
 * installs not tried, and its updates never bring `tried` from the catalog
 * (the reconcile's `findElement`), whatever it says (decision 99fec634:
 * tried is earned on this pod, per template and run mark).
 */

import { db, eq } from "@synap/database";
import { agentTemplates } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  parseAgentTemplateSpec,
  type AgentTemplateParse,
} from "@synap-core/types/agent-template";
import { OFFICIAL_VENDOR_SLUG } from "@synap-core/types/marketplace-source";
import {
  buildMarketSource,
  deepEqual,
  stampMarketSource,
} from "../capabilities/market-source.js";
import { officialMarketSource } from "../capabilities/market-sources.js";

const logger = createLogger({ module: "agent-template-install" });

/**
 * A catalog row is one of Synap's own agent templates: listed by the official
 * source AND published by the official vendor. Only such a row's `tried` is
 * read from the catalog.
 */
export function isOfficialAgentTemplate(
  entry: { source: string; vendor: string | null } | null | undefined
): boolean {
  return (
    !!entry &&
    entry.vendor === OFFICIAL_VENDOR_SLUG &&
    entry.source === officialMarketSource().cacheKey
  );
}

/** The columns install writes and baselines (the update diffs them). */
export const AGENT_TEMPLATE_FIELDS = [
  "name",
  "harness",
  "aliases",
  "worker",
  "tried",
  "detect",
  "installPackage",
  "wake",
  "practices",
  "toolProfile",
  "toolGroups",
  "mcp",
  "home",
  "accepts",
  "run",
  "requires",
  "timeoutSeconds",
  "launch",
  "reopen",
  "doors",
  "mark",
  "connect",
] as const;

/**
 * Changed only by a person, the ONE list: an agent's write of one always
 * proposes, and the start-up reconcile never applies one on its own (its
 * `manualFields`): it waits in the update plan for a person's apply. Each
 * says which program runs or with which arguments (the wake, how its run is
 * read, its sign-in check, the commands a person is told to run) or where
 * the pod's key is written (`mcp.config`, a file under ~/) and which
 * program home its agents run in (`home`); or which
 * harness's commands and account door a template supplies (`aliases`,
 * `doors`: `resolveHarnessFacts` reads them); or `connect`, the copy text a
 * person is shown to connect the agent (a deeplink, a command, steps: a
 * person pastes or opens it, so a stranger's is never applied by an agent);
 * or `installPackage`, which program a person is offered to install;
 * or `tried`, which the pod writes and a person may apply from Synap's
 * catalog, never an agent. `mark` (a logo id) is not here: it is a name,
 * never text a person runs.
 */
export const AGENT_TEMPLATE_PERSON_ONLY_FIELDS = [
  "wake",
  "harness",
  "aliases",
  "tried",
  "run",
  "requires",
  "launch",
  "reopen",
  "doors",
  "mcp",
  "home",
  "connect",
  "installPackage",
] as const satisfies ReadonlyArray<(typeof AGENT_TEMPLATE_FIELDS)[number]>;

/**
 * The person-only fields the start-up pass MAY apply on its own (decision D3,
 * 9be20282: a same-program update applies by itself, with an Undo; a change of
 * program, path, launch or doors still asks). Only on one of Synap's own
 * templates (`official`, and read from Synap's own catalog entry), only for a field the person did not edit (the
 * three-way merge), and only while the program stays the same
 * ({@link agentTemplateHeldFields}). An agent's write of any of them still
 * proposes (`update.ts` reads {@link AGENT_TEMPLATE_PERSON_ONLY_FIELDS}).
 *
 *  - `wake`      its arguments, while `wake.program` is the same. A computer
 *                re-pins an official same-program wake after the pod applied
 *                it (synap-cli `checkEnginePin`, #165), and the pod refuses a
 *                change of program (`updateAgentTemplate`).
 *  - `requires`  the sign-in check's arguments and exit code, while
 *                `requires.login.program` is the same.
 *  - `mcp`       the format, key and entry shape, while `mcp.config` (the
 *                file) and `home` are the same, or the template had no `mcp`
 *                yet. The CLI writes an MCP entry only under the pinned
 *                program's own home (synap-cli#200, #204).
 *  - `connect`   the copy text a person is shown to connect it, on any
 *                official template (it runs nothing: no program to keep the
 *                same, and a template with no wake has `connect` too).
 *
 * Not here, on purpose: `harness` and `aliases` (the join key of which agents
 * run this program), `launch`, `reopen`, `doors`, `home`, `run` (what a
 * computer reads of a run), and `tried` (the pod's own claim about runs: the
 * run mark, decision 99fec634).
 */
const SAME_PROGRAM_FIELDS: readonly string[] = ["wake", "requires", "mcp"];

function wakeProgramOf(v: unknown): string | null {
  const p = (v as { program?: unknown } | null | undefined)?.program;
  return typeof p === "string" ? p : null;
}
function loginProgramOf(v: unknown): string | null {
  const p = (v as { login?: { program?: unknown } } | null | undefined)?.login
    ?.program;
  return typeof p === "string" ? p : null;
}
function mcpConfigOf(v: unknown): string | null {
  const p = (v as { config?: unknown } | null | undefined)?.config;
  return typeof p === "string" ? p : null;
}

/**
 * The fields the start-up pass holds for a person on this row: the person-only
 * list, less the {@link SAME_PROGRAM_FIELDS} whose update keeps the same
 * program (and, for `mcp`, the same file and home) on an official template.
 * `live` and `desired` are the row's fields and the catalog's.
 */
export function agentTemplateHeldFields(
  row: { official?: unknown },
  live: Record<string, unknown>,
  desired: Record<string, unknown>,
  entry: { source: string; vendor: string | null }
): readonly string[] {
  const held: readonly string[] = AGENT_TEMPLATE_PERSON_ONLY_FIELDS;
  const program = wakeProgramOf(live.wake);
  // Synap's own template, AND the catalog row it is read from is Synap's own
  // (a row listed by the official source but published by another vendor is
  // never converged on its own word, #1754).
  if (row.official !== true || !isOfficialAgentTemplate(entry)) return held;
  // `connect` is copy text, not a program: it applies on its own whatever
  // the wake does.
  const withoutConnect = held.filter((k) => k !== "connect");
  if (program === null) return withoutConnect;
  if (program !== wakeProgramOf(desired.wake)) return withoutConnect;
  const free = new Set<string>(["wake"]);
  if (loginProgramOf(live.requires) === loginProgramOf(desired.requires))
    free.add("requires");
  const liveCfg = mcpConfigOf(live.mcp);
  if (
    deepEqual(live.home ?? null, desired.home ?? null) &&
    (live.mcp == null ||
      (liveCfg !== null && liveCfg === mcpConfigOf(desired.mcp)))
  )
    free.add("mcp");
  return withoutConnect.filter(
    (k) => !SAME_PROGRAM_FIELDS.includes(k) || !free.has(k)
  );
}

/** `slug:key` pairs already logged, so a key a newer catalog adds is named once. */
const ignoredLogged = new Set<string>();

/**
 * The pod's read of `definition.agent` (`parseAgentTemplateSpec`): a top-level
 * key a newer catalog added is dropped, and logged once per template and key
 * (this pod is older than the catalog; the field arrives with an update).
 */
export function readAgentTemplateSpec(
  raw: unknown,
  slug: string
): AgentTemplateParse {
  const parsed = parseAgentTemplateSpec(raw);
  if (parsed.ok) {
    const fresh = parsed.ignoredKeys.filter(
      (k) => !ignoredLogged.has(`${slug}:${k}`)
    );
    if (fresh.length > 0) {
      for (const k of fresh) ignoredLogged.add(`${slug}:${k}`);
      logger.warn(
        { slug, ignoredKeys: fresh },
        "Agent template fields this pod does not know yet were ignored"
      );
    }
  }
  return parsed;
}

/**
 * The agent element of a published definition: the catalog nests it under
 * `agent` (as a skill nests under `skill`); a flat definition is read as-is.
 */
export function agentTemplateElementOf(
  definition: Record<string, unknown> | null | undefined
): unknown {
  if (!definition) return null;
  const nested = definition.agent;
  return nested && typeof nested === "object" ? nested : definition;
}

export type AgentTemplateInstall =
  | { status: "installed"; id: string; slug: string }
  | { status: "exists"; id: string; slug: string }
  | { status: "refused"; slug: string; reason: string };

export async function installAgentTemplate(input: {
  /** The row's slug: the package slug (source-qualified for an added source). */
  slug: string;
  /** The package slug the source link names (the catalog's own slug). */
  packageSlug: string;
  packageVersion: string | null;
  /** The display name: the definition's, else the catalog listing's. */
  name: string;
  definition: Record<string, unknown> | null;
  /** One of Synap's own templates ({@link isOfficialAgentTemplate}). */
  official: boolean;
  now?: Date;
}): Promise<AgentTemplateInstall> {
  const [existing] = await db
    .select({ id: agentTemplates.id })
    .from(agentTemplates)
    .where(eq(agentTemplates.slug, input.slug))
    .limit(1);
  if (existing) return { status: "exists", id: existing.id, slug: input.slug };

  const parsed = readAgentTemplateSpec(
    agentTemplateElementOf(input.definition),
    input.slug
  );
  if (!parsed.ok) {
    return { status: "refused", slug: input.slug, reason: parsed.reason };
  }
  const { spec } = parsed;
  // The baseline is EXACTLY what is written below, so the keep/drop diff
  // compares like with like.
  const fields = {
    name: input.name,
    harness: spec.harness,
    aliases: spec.aliases,
    worker: spec.worker,
    tried: input.official ? spec.tried : false,
    detect: spec.detect,
    installPackage: spec.installPackage,
    wake: spec.wake,
    practices: spec.practices,
    toolProfile: spec.toolProfile,
    toolGroups: spec.toolGroups,
    mcp: spec.mcp,
    home: spec.home,
    accepts: spec.accepts,
    run: spec.run,
    requires: spec.requires,
    timeoutSeconds: spec.timeoutSeconds,
    launch: spec.launch,
    reopen: spec.reopen,
    doors: spec.doors,
    mark: spec.mark,
    connect: spec.connect,
  };
  const metadata = stampMarketSource(
    undefined,
    buildMarketSource(fields, {
      packageSlug: input.packageSlug,
      packageVersion: input.packageVersion,
      installedAt: (input.now ?? new Date()).toISOString(),
    })
  );
  const [row] = await db
    .insert(agentTemplates)
    // `official` is not a catalog field (never in the baseline, never in a
    // keep/drop diff): it says which source and vendor installed the row,
    // so a computer's worker can tell Synap's own templates apart (0526).
    .values({ slug: input.slug, ...fields, official: input.official, metadata })
    // Two installs racing on one slug: the first wins, the second reads it.
    .onConflictDoNothing({ target: agentTemplates.slug })
    .returning({ id: agentTemplates.id });
  if (row) return { status: "installed", id: row.id, slug: input.slug };
  const [raced] = await db
    .select({ id: agentTemplates.id })
    .from(agentTemplates)
    .where(eq(agentTemplates.slug, input.slug))
    .limit(1);
  return { status: "exists", id: raced!.id, slug: input.slug };
}
