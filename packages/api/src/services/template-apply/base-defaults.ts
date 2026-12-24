/**
 * The universal first-party defaults of every space — the `base` template's
 * report automation, default commands and relation defs — reconciled through
 * the ONE additive door (`reconcileWorkspaceFromDefinition`).
 *
 * A space takes them whole at BIRTH (layer one's create, tRPC
 * `workspaces.create`). After that they change only when a person accepts it
 * (founder, 23 Dec 2026, decision e88b9d40): they are one line on Updates,
 * "Synap's defaults", for every space behind. A pod start writes none of
 * them: it records what a space holds, and that it is current when the new
 * defaults would change nothing on it (`noteBaseDefaultsAtStart`).
 *
 * `settings.baseDefaults` is that record: the version accepted, and the names
 * of what the space was given. One given and no longer there was removed by a
 * person: no update brings it back, and the report automation a person
 * edited, paused or renamed stays theirs.
 *
 * `base` is not in the catalog (12 Oct 2026): the pod's built-in copy is its
 * one source, so its version is a fingerprint of what it carries, and a new
 * one comes with a release of the pod.
 *
 * Only base's operational carriers cross into a space — never its shell: the
 * door's settings step overwrites the subtype, so base's full definition would
 * clobber a domain space's stamp. No
 * packageSlug either: base is no space's template identity.
 */
import { unfilteredAiFanoutError } from "@synap-core/types/automations";
import { createHash } from "node:crypto";
import {
  db,
  drizzleSql,
  eq,
  inArray,
  reconcileWorkspaceFromDefinition,
  workspaces,
  type WorkspaceDefinitionInput,
  type WorkspaceSettings,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  resolveWorkspaceTemplate,
  type ResolvedWorkspaceTemplate,
} from "../capabilities/resolve-workspace-template.js";

import { stableStringify } from "../../utils/stable-stringify.js";

const logger = createLogger({ module: "template-apply/base-defaults" });

export const BASE_DEFAULTS_SLUG = "base";
export const BASE_DEFAULTS_NAME = "Synap's defaults";
/** The one default automation there was before spaces recorded their defaults. */
const REPORT_AUTOMATION = "Generate report";

type BaseRecord = NonNullable<WorkspaceSettings["baseDefaults"]>;
type Given = BaseRecord["given"];

/** base's operational carriers only (see the module doc). */
export function baseOperationalDefinition(
  base: ResolvedWorkspaceTemplate
): WorkspaceDefinitionInput {
  const bd = base.workspaceDefinition;
  return {
    flowAutomations: bd.flowAutomations ?? [],
    commands: bd.commands ?? [],
    relationDefs: bd.relationDefs ?? [],
  } as unknown as WorkspaceDefinitionInput;
}

/** What a flow does, without how it is drawn or the order it is written in. */
function flowSaid(flow: unknown): unknown {
  const { nodes, edges } = (flow ?? {}) as {
    nodes?: Array<Record<string, unknown>>;
    edges?: Array<Record<string, unknown>>;
  };
  const inOrder = (items: unknown[]) => items.map(stableStringify).sort();
  return {
    nodes: inOrder((nodes ?? []).map(({ position: _drawn, ...n }) => n)),
    edges: inOrder(edges ?? []),
  };
}

/**
 * The version of the defaults this pod carries: what they say, hashed. The
 * order of the lists and a flow's drawing say nothing: they ask nobody.
 */
export function baseDefaultsVersion(base: ResolvedWorkspaceTemplate): string {
  const d = baseOperationalDefinition(base);
  const inOrder = (items: readonly unknown[] = []) =>
    items.map(stableStringify).sort();
  const said = stableStringify({
    automations: inOrder(
      d.flowAutomations?.map((a) => ({
        ...a,
        flowDefinition: flowSaid(a.flowDefinition),
      }))
    ),
    commands: inOrder(d.commands),
    relationDefs: inOrder(d.relationDefs),
  });
  return `h-${createHash("sha256").update(said).digest("hex").slice(0, 12)}`;
}

/** The version this pod carries now, or null when it cannot be read. */
export async function latestBaseDefaultsVersion(): Promise<string | null> {
  const base = await resolveWorkspaceTemplate(BASE_DEFAULTS_SLUG, {
    fetchBody: false,
  });
  return base ? baseDefaultsVersion(base) : null;
}

/**
 * Did the pod already move past these defaults? Then it was rolled back, and
 * carries older ones: they are never offered as an update. Read off every
 * space, so that one born in between knows it too.
 */
export function isSuperseded(
  version: string | null,
  spaces: ReadonlyArray<{ settings: unknown }>
): boolean {
  return (
    version !== null &&
    spaces.some((s) =>
      readBaseDefaults(s.settings)?.superseded?.includes(version)
    )
  );
}

/** What a space accepted and was given; null = never recorded. */
export function readBaseDefaults(settings: unknown): BaseRecord | null {
  return (settings as WorkspaceSettings | null)?.baseDefaults ?? null;
}

async function recordOf(workspaceId: string): Promise<BaseRecord | null> {
  const [row] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return readBaseDefaults(row?.settings);
}

/** Its own key only, in one statement: a concurrent settings write is kept. */
async function record(workspaceId: string, value: BaseRecord): Promise<void> {
  await db
    .update(workspaces)
    .set({
      settings: drizzleSql`coalesce(${workspaces.settings}, '{}'::jsonb) || jsonb_build_object('baseDefaults', ${JSON.stringify(value)}::jsonb)`,
    })
    .where(eq(workspaces.id, workspaceId));
}

function namesIn(definition: WorkspaceDefinitionInput): Given {
  return {
    automations: (definition.flowAutomations ?? []).map((a) => a.name),
    commands: (definition.commands ?? []).map((c) => c.title),
    relationDefs: (definition.relationDefs ?? []).map((r) => r.slug),
  };
}

function union(a: Given | undefined, b: Given): Given {
  const both = (k: keyof Given) => [...new Set([...(a?.[k] ?? []), ...b[k]])];
  return {
    automations: both("automations"),
    commands: both("commands"),
    relationDefs: both("relationDefs"),
  };
}

/** What accepting the defaults would do on one space. Reads only. */
export interface BaseDefaultsChanges {
  /** Names a person reads. */
  automationsAdded: string[];
  automationsUpdated: string[];
  commandsAdded: string[];
  relationDefsAdded: string[];
  /**
   * Built-in states a start could not decide, for a pod admin on one space
   * (`package-updates/builtin-states.ts`). Absent here; the preview adds it.
   */
  builtinStates?: Array<{ id: string; line: string }>;
  /** What the space was given up to now, for the record. */
  given: Given;
  /** The part that never creates an automation, and the automations it creates. */
  known: WorkspaceDefinitionInput;
  fresh: WorkspaceDefinitionInput;
}

export async function readBaseDefaultsChanges(input: {
  workspaceId: string;
  userId: string;
  base: ResolvedWorkspaceTemplate;
}): Promise<BaseDefaultsChanges> {
  const { workspaceId, userId } = input;
  const definition = baseOperationalDefinition(input.base);
  const dryRun = (
    d: WorkspaceDefinitionInput,
    seedAutomations: true | "untouched"
  ) =>
    reconcileWorkspaceFromDefinition({
      validateFlow: unfilteredAiFanoutError,
      workspaceId,
      userId,
      definition: d,
      seedAutomations,
      accepted: "install",
      dryRun: true,
    });
  const missing = await dryRun(definition, true).then((r) => ({
    automations: r.automations.created,
    commands: r.commands.created,
    relationDefs: r.relationDefs.created,
  }));
  const recorded = await recordOf(workspaceId);
  const declared = namesIn(definition);
  const held = (k: keyof Given) =>
    declared[k].filter((n) => !missing[k].includes(n));
  // Never recorded: what it holds, it was given. A missing item may be new or
  // removed, nobody can tell: it is offered. All but the report automation:
  // every space older than the record was born with it, so a missing one was
  // removed or renamed, unless the space holds no command either (then its
  // birth failed, and it has none of the defaults).
  const given: Given = recorded?.given ?? {
    automations: [
      ...held("automations"),
      ...missing.automations.filter(
        (n) => n === REPORT_AUTOMATION && held("commands").length > 0
      ),
    ],
    commands: held("commands"),
    relationDefs: held("relationDefs"),
  };
  const added = (k: keyof Given) =>
    new Set(missing[k].filter((n) => !given[k].includes(n)));
  const newAutomations = added("automations");
  const newCommands = added("commands");
  const newRelations = added("relationDefs");
  const known: WorkspaceDefinitionInput = {
    ...definition,
    flowAutomations: definition.flowAutomations?.filter(
      (a) => !newAutomations.has(a.name)
    ),
    commands: definition.commands?.filter((c) => newCommands.has(c.title)),
    relationDefs: definition.relationDefs?.filter((r) =>
      newRelations.has(r.slug)
    ),
  };
  return {
    automationsAdded: [...newAutomations],
    automationsUpdated: (await dryRun(known, "untouched")).automations.updated,
    commandsAdded: [...newCommands],
    relationDefsAdded: (known.relationDefs ?? []).map((r) => r.displayName),
    given,
    known,
    fresh: {
      ...definition,
      flowAutomations: definition.flowAutomations?.filter((a) =>
        newAutomations.has(a.name)
      ),
      commands: [],
      relationDefs: [],
    },
  };
}

/** Birth: the space takes every default. Never throws: Updates offers them. */
export async function reconcileBaseDefaults(input: {
  workspaceId: string;
  userId: string;
}): Promise<"reconciled" | "unresolved" | "failed"> {
  const { workspaceId, userId } = input;
  try {
    const base = await resolveWorkspaceTemplate(BASE_DEFAULTS_SLUG);
    if (!base) return "unresolved";
    const definition = baseOperationalDefinition(base);
    await reconcileWorkspaceFromDefinition({
      validateFlow: unfilteredAiFanoutError,
      workspaceId,
      userId,
      definition,
      seedAutomations: true,
      accepted: "install",
    });
    await record(workspaceId, {
      version: baseDefaultsVersion(base),
      given: namesIn(definition),
    });
    return "reconciled";
  } catch (err) {
    logger.warn(
      { err, workspaceId },
      "base defaults: a new space did not get them (non-fatal; Updates offers them)"
    );
    return "failed";
  }
}

/**
 * A pod start: writes nothing but the record. A space the new defaults change
 * nothing on is current; any other waits for a person.
 */
export async function noteBaseDefaultsAtStart(input: {
  workspaceId: string;
  userId: string;
  /** The caller's resolved `base` (the start resolves it once). */
  base: ResolvedWorkspaceTemplate;
  /** The pod was rolled back to these (`isSuperseded`): nothing to note. */
  older?: boolean;
}): Promise<"current" | "waiting" | "failed"> {
  const { workspaceId, base } = input;
  if (input.older) return "current";
  try {
    const version = baseDefaultsVersion(base);
    const before = await recordOf(workspaceId);
    if (before?.version === version) return "current";
    const c = await readBaseDefaultsChanges(input);
    const waits =
      c.automationsAdded.length +
        c.automationsUpdated.length +
        c.commandsAdded.length +
        c.relationDefsAdded.length >
      0;
    const superseded = passed(before);
    if (!waits)
      await record(workspaceId, {
        version,
        superseded,
        given: union(c.given, namesIn(baseOperationalDefinition(base))),
      });
    else
      await record(workspaceId, {
        version: before?.version ?? null,
        superseded,
        given: c.given,
      });
    return waits ? "waiting" : "current";
  } catch (err) {
    logger.warn(
      { err, workspaceId },
      "base defaults: could not be compared (non-fatal; tried at the next start)"
    );
    return "failed";
  }
}

/** The versions the pod moved past, this space's own included. */
const passed = (before: BaseRecord | null): string[] => [
  ...new Set([
    ...(before?.superseded ?? []),
    ...(before?.version ? [before.version] : []),
  ]),
];

/**
 * A person accepted them for every space behind. Each space gets them as its
 * OWNER's: whoever pressed the button owns nothing in it. One that fails does
 * not stop the next, keeps its old version, and so stays offered: applying
 * again goes on from there. Throws only when none took them.
 */
export async function acceptBaseDefaultsOn(input: {
  workspaceIds: readonly string[];
  version: string;
}): Promise<{ failed: number }> {
  const { workspaceIds, version } = input;
  const owners = new Map(
    (
      await db
        .select({ id: workspaces.id, ownerId: workspaces.ownerId })
        .from(workspaces)
        .where(inArray(workspaces.id, [...workspaceIds]))
    ).map((w) => [w.id, w.ownerId])
  );
  const errors: unknown[] = [];
  for (const workspaceId of workspaceIds) {
    const userId = owners.get(workspaceId);
    if (!userId) continue; // deleted since the list was read
    try {
      await acceptBaseDefaults({ workspaceId, userId, version });
    } catch (err) {
      logger.warn({ err, workspaceId }, "base defaults: a space did not take");
      errors.push(err);
    }
  }
  if (errors.length > 0 && errors.length === owners.size) throw errors[0];
  return { failed: errors.length };
}

/** One space, on the version the person saw. Throws on a failure. */
async function acceptBaseDefaults(input: {
  workspaceId: string;
  userId: string;
  version: string;
}): Promise<void> {
  const { workspaceId, userId, version } = input;
  const base = await resolveWorkspaceTemplate(BASE_DEFAULTS_SLUG);
  if (!base || baseDefaultsVersion(base) !== version)
    throw new Error(
      `${BASE_DEFAULTS_NAME} changed since this update was shown. Review it again.`
    );
  const c = await readBaseDefaultsChanges({ workspaceId, userId, base });
  const run = (
    definition: WorkspaceDefinitionInput,
    seedAutomations: true | "untouched"
  ) =>
    reconcileWorkspaceFromDefinition({
      validateFlow: unfilteredAiFanoutError,
      workspaceId,
      userId,
      definition,
      seedAutomations,
      accepted: "install",
    });
  await run(c.known, "untouched");
  if (c.automationsAdded.length > 0) await run(c.fresh, true);
  await record(workspaceId, {
    version,
    superseded: passed(await recordOf(workspaceId)).filter(
      (v) => v !== version
    ),
    given: union(c.given, namesIn(baseOperationalDefinition(base))),
  });
}
