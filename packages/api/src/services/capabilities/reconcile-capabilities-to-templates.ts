/**
 * reconcileCapabilitiesToTemplates
 * =================================
 *
 * Boot-time (+ on-demand) convergence: for every installed capability CONTAINER
 * (the `capabilities` table — pod-wide and workspace-scoped), additively
 * re-project its member skills from the current Control-Plane template when
 * the template has drifted since it was installed.
 *
 * WHY THIS EXISTS: a capability template fix (e.g. the `calendar_list`
 * `baseUrlOverride` correction) used to only reach a pod that re-ran the
 * install flow by hand. This is the CAPABILITY-layer counterpart to
 * `reconcileWorkspacesToTemplates` (apps/api/src/startup — converges workspaces
 * to their canonical `@synap-core/workspace-templates` package) — same shape,
 * same guarantees, applied to `@synap/playbooks` `CapabilityDefinition`s
 * instead. Lives in `@synap/api` (not apps/api/src/startup, unlike its
 * workspace counterpart) because it has TWO callers that both need the engine:
 * the apps/api boot hook AND the Hub REST `POST /capabilities/reconcile`
 * trigger below in `rest/capabilities.ts` — and apps/api cannot be imported
 * back by packages/api.
 *
 * Idempotent + additive + non-fatal:
 *  - Convergence is applied ONLY through the GOVERNED
 *    `createCapabilityFromDefinition` door — the same applier a manual
 *    `cap apply`/`cap install` uses. It never deletes a member and never
 *    touches a skill whose name isn't declared by the definition (a user's own
 *    custom-named skill is left alone); a skill it DOES own (matched by name)
 *    is re-projected to the template's canonical fields — exactly the
 *    self-healing behavior `ensureSynapCoreCapability` already relies on.
 *  - A failure re-applying ONE container (a missing required param, a
 *    permission/governance rejection, a network blip) is caught, reported as a
 *    CONFLICT, and never blocks another container or boot.
 *  - `dryRun: true` computes the full report without writing anything.
 */

import {
  changeAutomationsGiven,
  readAutomationsGiven,
  whyAutomationLeft,
} from "./automations-given.js";
import { CATALOG_SOURCE_KEY, SYNAP_CATALOG } from "./container-address.js";
import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  and,
  or,
  isNotNull,
  isNull,
  liveLinkWhere,
  inArray,
  drizzleSql,
} from "@synap/database";
import {
  automations,
  capabilities,
  links,
  playbooks,
  skills,
  tools,
} from "@synap/database/schema";
import type { ToolVerbCatalogEntry } from "@synap/database/schema";
import type { CapabilityDefinition } from "@synap/playbooks";

import { queryCatalogCache } from "./catalog-cache-query.js";
import { officialCatalogStandingNow } from "./official-catalog-trust.js";
import {
  loadCapabilityTemplate,
  createCapabilityFromDefinition,
  definitionSkillExecChanges,
  deriveToolVerbs,
  declaredContainerMetadata,
  GRANT_DEFAULT_EXEC_MODE,
  type CapabilityDefinitionWithPlaybooks,
} from "./create-from-definition.js";
import { deepEqual } from "./market-source.js";
import { readPlaybookProcess } from "../../schemas/playbook-process.js";
import { knownIntentSetFor } from "./intent-registry.js";
import {
  capabilityDefinitionDrift,
  capabilityVerbCatalogDrift,
  capabilityToolMergeDrift,
  capabilityToolDeclarationDrift,
  capabilityComputerDrift,
  DRIFT_COMPARATOR_VERSION,
  installTimePlaceholders,
  type InstalledSkillRow,
} from "./capability-drift.js";
import type { Context } from "../../types/context.js";

const logger = createLogger({ module: "reconcile-capabilities-to-templates" });

/**
 * Why an automatic pass HELD an update for the owner instead of applying it
 * (an `updatesAvailable` entry the owner's "Apply updates" lands):
 *  - `changes_execution`: it changes what an approved skill runs, so applying
 *    it unattended would switch that skill off (`changedExecFields` says
 *    which skills and fields);
 *  - `moves_to_box`: it makes a skill run on the person's computer in a box.
 * Absent on an entry that is not such a hold (a `notify` policy, a template
 * that needs install-time params, any applied/skipped/conflict entry).
 */
export type CapabilityUpdateHold = "changes_execution" | "moves_to_box";

export interface CapabilityReconcileEntry {
  containerId: string;
  name: string;
  templateKey?: string;
  reason: string;
  /** Set only on a held `updatesAvailable` entry — see {@link CapabilityUpdateHold}. */
  held?: CapabilityUpdateHold;
  /**
   * With `held: "changes_execution"`: each approved skill the update would
   * switch off → the execution fields it changes, named by the applier's own
   * rule (`definitionSkillExecChanges`: `code`, `inputMap`, ...,
   * `metadata.allowedHosts`), plus `requires` when it needs a tool the skill
   * did not require. Never empty on a held entry.
   */
  changedExecFields?: Record<string, string[]>;
}

export interface CapabilityReconcileReport {
  checked: number;
  dryRun: boolean;
  /** Re-applied (or, in dryRun, WOULD re-apply) to converge drift. */
  applied: CapabilityReconcileEntry[];
  /** Nothing to do — up to date, or unresolvable (no template key / no cache hit). */
  skipped: CapabilityReconcileEntry[];
  /** Drift detected but the template's `updatePolicy:"notify"` defers to a human. */
  updatesAvailable: CapabilityReconcileEntry[];
  /** Drift detected but re-apply could not safely resolve it (e.g. a required
   *  param the reconcile has no value for) — reported, never forced. */
  conflicts: CapabilityReconcileEntry[];
  /**
   * Pod-wide, switched off, beside the one a space uses: left as it is, for a
   * person to remove. Absent when there is none.
   */
  secondCopies?: CapabilityReconcileEntry[];
}

/**
 * Diff a definition's declared tool NAMES against the tool names that are
 * actually `member_of` the container (matched by name, same convention as
 * `capabilityDefinitionDrift`'s skill diff — a tool has no separate
 * content-drift concept here, only presence-as-a-member).
 *
 * WHY THIS EXISTS: `capability-containers.addPart` carries a pod-scope
 * authorization floor (container's own `createdBy` or a pod admin, for a
 * `workspaceId: null` container). `create-from-definition.ts`'s `attachPart`
 * calls it but SWALLOWS a rejection (non-fatal, counted as
 * `partsNotAttached`) — so when a non-owning teammate applies a template
 * update that introduces a NEW tool to an ALREADY-EXISTING pod-scoped
 * container, the tool row gets created but never attached: it exists with no
 * `member_of` edge. `capabilityDefinitionDrift` only diffs skills, so that
 * orphan was previously invisible to reconcile entirely. A member-less tool
 * is not cosmetic — `uninstall-capability.ts` and this same reconcile both
 * resolve a container's parts VIA `member_of`, so an orphan is left behind on
 * uninstall and can shadow a re-installed capability's pod-wide tool.
 *
 * A tool name carrying an unresolved `{{param}}` placeholder is skipped for
 * the same reason `capabilityDefinitionDrift` skips templated skill names:
 * the live row's name was interpolated at install with params this reconcile
 * doesn't have, so it can never be matched by exact name here.
 */
export function missingToolMemberships(
  declaredTools: Array<{ name: string }>,
  memberToolNames: Set<string>
): string[] {
  const missing: string[] = [];
  for (const t of declaredTools) {
    if (typeof t.name !== "string" || t.name.includes("{{")) continue;
    if (!memberToolNames.has(t.name)) missing.push(t.name);
  }
  return missing;
}

/**
 * Read-modify-write merge of a container's `metadata` jsonb. The TEMPLATE WINS
 * on any key it declares — deliberately, and opposite to the tool-metadata
 * merge in `create-from-definition.ts` (`mergePreservingExisting`, existing
 * wins). The two hold different things: a tool's metadata carries RUNTIME
 * state a re-apply must not stomp, while a container's carries the template's
 * DECLARED config, which the template owns. Keys the template does not
 * declare are preserved.
 * `defMetadata` carries the template's declared container-level config, as the
 * applier writes it (`declaredContainerMetadata`: its `metadata`, e.g. `mode`,
 * and its computer blocks under `computer`) — merging it here (not just on a full re-apply) is what lets an
 * already-installed capability pick up a template's newly-declared `mode` on
 * the very next reconcile, even when nothing else drifted (a metadata-only
 * template edit changes `contentHash`, which alone triggers this stamp — see
 * the "no drift" call site). The stamp also carries the comparator version that
 * cleared it, which is what keeps the fast path from trusting a verdict a newer
 * comparator would not have reached.
 */
async function stampContainerMetadata(
  containerId: string,
  currentMetadata: Record<string, unknown>,
  templateKey: string,
  contentHash: string | undefined,
  defMetadata?: Record<string, unknown>
): Promise<void> {
  await db
    .update(capabilities)
    .set({
      metadata: {
        ...currentMetadata,
        ...(defMetadata ?? {}),
        templateKey,
        // The hash is never stamped alone: it only means "this container is
        // clean at this template version AS JUDGED BY comparator vN", and the
        // fast path below honours it only for the CURRENT N. See
        // DRIFT_COMPARATOR_VERSION for the miss this prevents.
        ...(contentHash
          ? { contentHash, comparatorVersion: DRIFT_COMPARATOR_VERSION }
          : {}),
      },
      updatedAt: new Date(),
    })
    .where(eq(capabilities.id, containerId));
}

/**
 * The APPROVED member skills a re-apply of `def` would demote, each with the
 * execution fields that demote it: the applier's own rule
 * (`definitionSkillExecChanges`, at the official trust a reconcile applies
 * with) plus `requires` when the set adds a tool the skill does not already
 * require (the applier's `requiresWidened`). Like the applier, only names of
 * this definition's own tools count; one this container does not hold yet is
 * created by the re-apply, so it widens. A skill the update leaves alone is
 * absent; a present one always names at least one field.
 */
async function approvedSkillsAnUpdateSwitchesOff(
  def: CapabilityDefinition,
  installedSkills: ReadonlyArray<
    InstalledSkillRow & { id: string; approved: boolean }
  >,
  memberTools: ReadonlyArray<{ id: string; name: string }>
): Promise<Record<string, string[]>> {
  const approved = installedSkills.filter((r) => r.approved === true);
  if (approved.length === 0) return {};
  const held = await db
    .select({ fromId: links.fromId, toId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "skill"),
        inArray(
          links.fromId,
          approved.map((r) => r.id)
        ),
        eq(links.linkType, "requires"),
        eq(links.toType, "tool")
      )
    );
  const toolIdByName = new Map(memberTools.map((t) => [t.name, t.id]));
  const definedTools = new Set((def.tools ?? []).map((t) => t.name));
  const out: Record<string, string[]> = {};
  for (const row of approved) {
    const s = (def.skills ?? []).find((d) => d.name === row.name);
    if (!s) continue;
    const heldIds = new Set(
      held.filter((l) => l.fromId === row.id).map((l) => l.toId)
    );
    const requiresWidened = (s.requires ?? [])
      .filter((name) => definedTools.has(name))
      .some((name) => {
        const id = toolIdByName.get(name);
        return !id || !heldIds.has(id);
      });
    const fields = definitionSkillExecChanges(
      s,
      row as unknown as Record<string, unknown>,
      {
        officialSource: true,
      }
    );
    if (requiresWidened) fields.push("requires");
    if (fields.length > 0) out[row.name] = fields;
  }
  return out;
}

/**
 * The skills an update would newly run on the person's computer: a definition
 * skill in `box` mode that the container does not hold in `box` mode yet (it
 * moved from sync/async, or it is new). A box script runs outside the pod with
 * packages and network, so an automatic pass never lands it, approved or not:
 * it waits for the owner's "Apply updates" like `updatePolicy:"notify"`,
 * whatever the template's own policy says.
 */
export function skillsAnUpdateMovesToBox(
  def: CapabilityDefinition,
  installedSkills: ReadonlyArray<
    Pick<InstalledSkillRow, "name" | "executionMode">
  >
): string[] {
  const modeByName = new Map(
    installedSkills.map((r) => [r.name, r.executionMode ?? "sync"])
  );
  return (def.skills ?? [])
    .filter(
      (s) => s.executionMode === "box" && modeByName.get(s.name) !== "box"
    )
    .map((s) => s.name);
}

/**
 * What of `def` starts by itself and is not in the container's space: its
 * automations, and its active playbooks that declare a trigger (which compile
 * into live automations). Matched by the applier's own keys (name, any case,
 * in the space), plus the container's members, so an automation installed in a
 * space by a pod-wide container is not called missing. Missing means the
 * template added it, or a person renamed or deleted it: either way an
 * automatic pass must not create it.
 */
async function missingSelfStarters(
  def: CapabilityDefinitionWithPlaybooks,
  container: { id: string; workspaceId: string | null }
): Promise<{ automations: Set<string>; playbooks: Set<string> }> {
  const startsItself = (def.playbooks ?? []).filter((p) => {
    const process = readPlaybookProcess(p.subjectProfile);
    return (
      p.status === "active" && (!!p.schedule || process.activators.length > 0)
    );
  });
  const missingOf = async (
    table: typeof automations,
    partType: "automation" | "playbook",
    names: string[]
  ): Promise<Set<string>> => {
    if (names.length === 0) return new Set();
    const members = await db
      .select({ fromId: links.fromId })
      .from(links)
      .where(
        and(
          eq(links.toType, "capability"),
          eq(links.toId, container.id),
          eq(links.linkType, "member_of"),
          eq(links.fromType, partType),
          liveLinkWhere()
        )
      );
    const inSpace = container.workspaceId
      ? eq(table.workspaceId, container.workspaceId)
      : isNull(table.workspaceId);
    const rows = await db
      .select({ name: table.name })
      .from(table)
      .where(
        members.length > 0
          ? or(
              inSpace,
              inArray(
                table.id,
                members.map((m) => m.fromId)
              )
            )
          : inSpace
      );
    const have = new Set(rows.map((r) => r.name.toLowerCase()));
    return new Set(names.filter((n) => !have.has(n.toLowerCase())));
  };
  return {
    automations: await missingOf(
      automations,
      "automation",
      (def.automations ?? []).map((a) => a.name)
    ),
    playbooks: await missingOf(
      // The two columns read here (`workspaceId`, `name`) are the same.
      playbooks as unknown as typeof automations,
      "playbook",
      startsItself.map((p) => p.name)
    ),
  };
}

/** Build the acting Context for a governed re-apply of ONE container. Mirrors
 * `ensureSynapCoreCapability`'s inline operator ctx: attribute the write to the
 * container's own creator, scoped to its own workspace (null = pod-wide). */
function buildContainerCtx(container: {
  createdBy: string;
  workspaceId: string | null;
  /** An automatic pass: a playbook it creates starts nothing by itself. */
  atStart: boolean;
}): Context {
  return {
    db,
    authenticated: true,
    userId: container.createdBy,
    workspaceId: container.workspaceId,
    workspaceRole: "owner",
    atStart: container.atStart,
  } as unknown as Context;
}

export async function reconcileCapabilitiesToTemplates(
  opts: {
    dryRun?: boolean;
    containerIds?: string[];
    /**
     * Apply `updatePolicy:"notify"` drift too (default false → defer it to a
     * human). The operator Apply door sets this true: clicking "Apply updates"
     * IS the human consent that the notify policy defers to, so those updates
     * must actually land. The same consent lands an update that changes what
     * an approved skill runs (see `approvedSkillsAnUpdateSwitchesOff`), and
     * approves it: the applier keeps the skill on (`personApprovesUpdate`).
     * Only a person's door sets this (pod admin's Apply, the approval of an
     * agent's update proposal). (Param-
     * requiring templates still can't be applied with `{}` and stay in
     * `updatesAvailable`.)
     */
    applyNotifyPolicy?: boolean;
    /**
     * An operator asked for this pass (Hub `POST /capabilities/reconcile`):
     * what changed lands, except what is held for the update's own page.
     * Without it, and without `applyNotifyPolicy`, the pass is the pod's own
     * (a start, a catalog sync) and what a new version changes waits for a
     * person's yes (founder, 24 Dec 2026).
     */
    personAsked?: boolean;
  } = {}
): Promise<CapabilityReconcileReport> {
  const dryRun = !!opts.dryRun;
  const report: CapabilityReconcileReport = {
    checked: 0,
    dryRun,
    applied: [],
    skipped: [],
    updatesAvailable: [],
    conflicts: [],
  };

  // An explicit empty `containerIds` means "reconcile NOTHING" — distinct from
  // `undefined` ("reconcile everything"). Return the empty report rather than
  // silently falling through to a full pod-wide reconcile (a landmine for a
  // future "apply selected" caller).
  if (opts.containerIds && opts.containerIds.length === 0) {
    return report;
  }

  // `containerIds` NARROWS which containers are enumerated (the operator Apply
  // door scoping to a named subset) — the per-container convergence logic below
  // is unchanged; this only picks WHICH containers it runs over.
  const containers =
    opts.containerIds && opts.containerIds.length > 0
      ? await db
          .select()
          .from(capabilities)
          .where(inArray(capabilities.id, opts.containerIds))
      : await db.select().from(capabilities);
  // Legacy-install backfill index: match an installed container's NAME against a
  // cached template's name when `metadata.templateKey` is absent (a container
  // seeded before this reconcile existed). Reads the capability catalog from
  // `cp_catalog_cache` (kind="capability"), where a row's `slug` IS the template
  // key — the same cache the cache-first resolver serves from.
  const cacheRows = await queryCatalogCache({ kind: "capability" });
  const cacheKeyByName = new Map(
    cacheRows.map((r) => [r.name.toLowerCase(), r.slug])
  );

  const secondCopies = await switchedOffSecondCopies(containers);
  for (const container of containers) {
    report.checked++;
    if (secondCopies.has(container.id)) {
      (report.secondCopies ??= []).push({
        containerId: container.id,
        name: container.name,
        templateKey: container.templateKey ?? undefined,
        reason: "switched off, beside the one a space uses: left as it is",
      });
      continue;
    }
    try {
      const metadata = (container.metadata ?? {}) as Record<string, unknown>;
      const storedTemplateKey =
        typeof metadata.templateKey === "string"
          ? metadata.templateKey
          : undefined;
      const storedContentHash =
        typeof metadata.contentHash === "string"
          ? metadata.contentHash
          : undefined;
      // Absent on any container stamped before the comparator was versioned —
      // which is exactly a container whose stamp we must not trust.
      const storedComparatorVersion =
        typeof metadata.comparatorVersion === "number"
          ? metadata.comparatorVersion
          : undefined;

      let templateKey = storedTemplateKey;
      let backfilled = false;
      if (!templateKey) {
        const matched = cacheKeyByName.get(container.name.toLowerCase());
        if (matched) {
          templateKey = matched;
          backfilled = true;
        }
      }
      if (!templateKey) {
        report.skipped.push({
          containerId: container.id,
          name: container.name,
          reason:
            "no template key resolvable (legacy install, no name match in the template cache)",
        });
        continue;
      }

      let cachedDef: CapabilityDefinitionWithPlaybooks;
      try {
        cachedDef = await loadCapabilityTemplate(templateKey);
      } catch (loadErr) {
        // Could be a genuine "not in the catalog" (e.g. an in-repo capability
        // like synap-core that has no CP template) OR a transient failure (CP
        // unreachable, malformed cache row). Surface the REAL reason — don't
        // relabel every failure as "not found", which misleads on-call.
        const msg =
          loadErr instanceof Error ? loadErr.message : String(loadErr);
        logger.warn(
          { err: loadErr, containerId: container.id, templateKey },
          "Capability reconcile: template load failed — skipping this container"
        );
        report.skipped.push({
          containerId: container.id,
          name: container.name,
          templateKey,
          reason: `template load failed: ${msg}`,
        });
        continue;
      }

      // FAST PATH: both sides carry a contentHash, they match, AND the stamp was
      // written by the comparator running now → no drift, skip the structural
      // diff entirely. A backfilled key has no prior stored hash, so it always
      // falls through to the structural diff below (which also lets us stamp
      // provenance the first time, even with zero drift).
      //
      // The comparator-version clause is what makes the skip earned rather than
      // self-certifying: a stamp written by a comparator that could not see a
      // field (`intent`) is not evidence about that field, so teaching the
      // comparator retires every stamp it wrote and each container is re-diffed
      // once. Without it, a template field added after install could never reach
      // an already-installed pod.
      if (
        !backfilled &&
        cachedDef.contentHash &&
        storedContentHash &&
        cachedDef.contentHash === storedContentHash &&
        storedComparatorVersion === DRIFT_COMPARATOR_VERSION
      ) {
        report.skipped.push({
          containerId: container.id,
          name: container.name,
          templateKey,
          reason: "up to date (contentHash match)",
        });
        continue;
      }

      const memberSkillLinks = await db
        .select({ fromId: links.fromId })
        .from(links)
        .where(
          and(
            eq(links.toType, "capability"),
            eq(links.toId, container.id),
            eq(links.linkType, "member_of"),
            eq(links.fromType, "skill")
          )
        );
      const memberSkillIds = memberSkillLinks.map((l) => l.fromId);
      const installedSkills: Array<
        InstalledSkillRow & { id: string; approved: boolean }
      > =
        memberSkillIds.length > 0
          ? await db
              // Every column `PROJECTED_SKILL_FIELDS` compares — a column the
              // comparator reads but the select omits is `undefined` on every
              // row, i.e. a diff that silently can never fire.
              .select({
                // Read by `approvedSkillsAnUpdateSwitchesOff`, not the diff.
                id: skills.id,
                approved: skills.approved,
                name: skills.name,
                providerSpec: skills.providerSpec,
                parameters: skills.parameters,
                code: skills.code,
                description: skills.description,
                kind: skills.kind,
                scope: skills.scope,
                category: skills.category,
                agentTypes: skills.agentTypes,
                executionMode: skills.executionMode,
                timeoutSeconds: skills.timeoutSeconds,
                // PROJECTED_SKILL_FIELDS.intent reads the ROUTING INTENT off the
                // column (migration 0292). Omit it and it is `undefined` on every
                // row — a changed intent would diff clean, get stamped converged,
                // and reach no installed pod, which is the whole class this
                // select's comment above is about.
                intent: skills.intent,
                // PROJECTED_SKILL_FIELDS.urlPatterns (0330) — omitted, a
                // reader's changed URLs would diff clean and never land.
                urlPatterns: skills.urlPatterns,
                urlPatternsSource: skills.urlPatternsSource,
                // PROJECTED_SKILL_FIELDS.inputMap (0368) — omitted, a template's
                // new intent input map would diff clean and never land.
                inputMap: skills.inputMap,
                // PROJECTED_SKILL_FIELDS.offer (0610) — omitted, a template's
                // new offer would diff clean and never land.
                offer: skills.offer,
                // PROJECTED_SKILL_FIELDS.metadata reads `allowedHosts` out of this
                // bag. Omit the column and it is `undefined` on every row — a
                // declared egress allowlist would then never be seen as drift.
                metadata: skills.metadata,
              })
              .from(skills)
              .where(inArray(skills.id, memberSkillIds))
          : [];

      const drift = capabilityDefinitionDrift(installedSkills, cachedDef);

      // Batched membership repair check — ONE query per container (never per
      // part): which of this container's TOOL members (by name) does the
      // template declare that the `member_of` graph doesn't actually have?
      // See `missingToolMemberships` above for why this is a distinct check
      // from `capabilityDefinitionDrift` (skills only, content not presence).
      const memberToolRows = await db
        // `capabilities` = the stored verb catalog, compared below against what
        // `deriveToolVerbs` projects (the surface `intent` actually lands on).
        // `config`/`metadata` = the JSONB the applier merges template-UNDER-
        // existing (PROJECTED_TOOL_MERGE_FIELDS) — omit them and a template
        // change touching only tool defaults can never be seen as drift.
        .select({
          id: tools.id,
          name: tools.name,
          capabilityCatalog: tools.capabilities,
          config: tools.config,
          metadata: tools.metadata,
          description: tools.description,
        })
        .from(links)
        // `tools.id` is uuid, `links.fromId` is text — same cast trap
        // `loadContainerRefs` (capability-registry.ts) documents for
        // `capabilityContainers.id` vs `links.toId`; an uncast column-to-column
        // `eq` between the two types is a Postgres runtime error, not a TS one.
        .innerJoin(tools, eq(drizzleSql`${tools.id}::text`, links.fromId))
        .where(
          and(
            eq(links.toType, "capability"),
            eq(links.toId, container.id),
            eq(links.linkType, "member_of"),
            eq(links.fromType, "tool")
          )
        );
      const missingTools = missingToolMemberships(
        cachedDef.tools ?? [],
        new Set(memberToolRows.map((r) => r.name))
      );

      // Verb-catalog drift — the definition's skills also project onto the
      // requiring TOOL's `capabilities` jsonb, and some fields (`intent`, the
      // routing axis) land ONLY there. Projected with the applier's own
      // `deriveToolVerbs` at the same `govDefault` a re-apply would write, so
      // the diff and the convergence can never disagree. A template declaring
      // an unknown intent makes this throw — caught by the per-container catch
      // below and reported as a conflict, which is the honest outcome.
      const projectedVerbs = new Map<string, ToolVerbCatalogEntry[]>();
      const knownIntents = await knownIntentSetFor(
        (cachedDef.skills ?? []).map((s) => (s as { intent?: unknown }).intent)
      );
      for (const t of cachedDef.tools ?? []) {
        if (typeof t.name !== "string") continue;
        const verbs = deriveToolVerbs(
          t.name,
          cachedDef.skills ?? [],
          GRANT_DEFAULT_EXEC_MODE,
          knownIntents
        );
        if (verbs.length > 0) projectedVerbs.set(t.name, verbs);
      }
      const catalogDrift = capabilityVerbCatalogDrift(
        memberToolRows,
        projectedVerbs
      );

      // Tool-row JSONB drift (comparator v4): the template's `config`/
      // `metadata` defaults the applier merges UNDER live values. Computed with
      // that same merge, so a user override is never drift and a converged row
      // never re-applies.
      const toolMergeDrift = capabilityToolMergeDrift(
        memberToolRows,
        cachedDef.tools ?? []
      );

      // Tool description and ways to connect (comparator v20). A way row is
      // not a member of the container: it hangs off its anchor by `methodOf`.
      const anchorIds = (cachedDef.tools ?? []).some(
        (t) => (t as { methods?: unknown }).methods !== undefined
      )
        ? memberToolRows.map((r) => r.id)
        : [];
      const wayRows =
        anchorIds.length > 0
          ? await db
              .select({
                methodOf: tools.methodOf,
                authMethod: tools.authMethod,
                credentialRef: tools.credentialRef,
                metadata: tools.metadata,
              })
              .from(tools)
              .where(inArray(tools.methodOf, anchorIds))
          : [];
      const toolDeclarationDrift = capabilityToolDeclarationDrift(
        memberToolRows,
        wayRows,
        cachedDef
      );

      // The container's computer blocks (comparator v15): what a computer
      // installs, checks and runs (its recipes). The pod's definition only:
      // what runs on a computer is its installation's approved snapshot, and
      // moving that asks the person (`requestNeedsApproval`), so this is
      // stamped like a `metadata` key, never held.
      const computerDrift = capabilityComputerDrift(metadata, cachedDef);

      // What would start by itself and is not there: only a person's Apply
      // creates it. New at this template version, it keeps the version
      // unstamped (`stampedHash`), so the update stays offered; otherwise a
      // person renamed or deleted it, and there is nothing to offer.
      const starters = await missingSelfStarters(cachedDef, container);
      // One the record says a person deleted is not offered: no Apply makes it.
      const givenHere = readAutomationsGiven(metadata);
      const whyLeft = (name: string) => whyAutomationLeft(givenHere, name);
      for (const name of [...starters.automations])
        if (whyLeft(name) === "given") starters.automations.delete(name);
      const starterNames = [...starters.automations, ...starters.playbooks];
      const newStarters =
        cachedDef.contentHash !== storedContentHash ? starterNames : [];
      // Nobody can tell whether a person deleted these, and this Apply had no
      // box to ask: they wait, said, and the version stays unstamped so its
      // page still offers them. An answer there settles each one.
      const asked = opts.applyNotifyPolicy
        ? newStarters.filter(
            (n) => starters.automations.has(n) && whyLeft(n) === "unsure"
          )
        : [];
      const heldStarters = opts.applyNotifyPolicy ? asked : newStarters;
      const stampedHash =
        heldStarters.length > 0 ? undefined : cachedDef.contentHash;
      const heldEntry: CapabilityReconcileEntry = {
        containerId: container.id,
        name: container.name,
        templateKey,
        reason:
          asked.length > 0
            ? `waits for your choice: ${asked.map((n) => `Automation "${n}"`).join(", ")} (new, or removed by you). Review this update to choose.`
            : `waits for you: it adds what starts by itself (${heldStarters.join(", ")})`,
      };

      const hasDrift =
        (!!opts.applyNotifyPolicy && newStarters.length > 0) ||
        drift.missing.length > 0 ||
        drift.drifted.length > 0 ||
        missingTools.length > 0 ||
        catalogDrift.drifted.length > 0 ||
        toolMergeDrift.drifted.length > 0 ||
        toolDeclarationDrift.drifted.length > 0;

      // The pod's own pass brings nobody a new version. What this pod now
      // reads better of the version it already has is not one.
      const newVersion =
        !storedContentHash || cachedDef.contentHash !== storedContentHash;
      const waitsForAYes =
        newVersion && !opts.personAsked && !opts.applyNotifyPolicy;
      // What is written on the container itself, beside its parts: its
      // settings, what it fills, its computer blocks.
      const declared = declaredContainerMetadata(cachedDef);
      const settingsDrift = Object.keys(declared).some(
        (k) => k !== "computer" && !deepEqual(metadata[k], declared[k])
      );

      if (!hasDrift && waitsForAYes && (computerDrift || settingsDrift)) {
        // Its key is no change: kept, so the update can be offered by it.
        if (backfilled && !dryRun)
          await stampContainerMetadata(
            container.id,
            metadata,
            templateKey,
            undefined
          );
        report.updatesAvailable.push({
          containerId: container.id,
          name: container.name,
          templateKey,
          reason: `drifted=[${[
            ...(computerDrift ? ["computerBlocks"] : []),
            ...(settingsDrift ? ["settings"] : []),
          ].join(",")}]`,
        });
        continue;
      }

      if (!hasDrift) {
        // Nothing to converge, but a legacy container may still be missing
        // provenance (backfilled key) or a template-declared `metadata` key —
        // stamp those directly (no skills/tools touched, so no need to go
        // through the applier).
        //
        // The hash stamped here is a CLEAN-DIFF claim, not a convergence one —
        // `stampContainerMetadata` records the comparator version alongside it
        // so the fast path can tell the two apart from a later comparator's
        // point of view. Re-stamp also when only the version is stale, so a
        // container re-diffed after a comparator bump does not re-diff forever.
        if (
          !dryRun &&
          (backfilled ||
            computerDrift ||
            (heldStarters.length === 0 &&
              cachedDef.contentHash !== storedContentHash) ||
            // Only meaningful where a hash is actually stamped — a hash-less
            // template stamps no version either, and must not re-write on
            // every boot chasing one.
            (!!stampedHash &&
              storedComparatorVersion !== DRIFT_COMPARATOR_VERSION))
        ) {
          await stampContainerMetadata(
            container.id,
            metadata,
            templateKey,
            stampedHash,
            declared
          );
        }
        if (heldStarters.length > 0) {
          report.updatesAvailable.push(heldEntry);
          continue;
        }
        // A person's yes to its settings is an update like any other.
        const settingsLanded = settingsDrift && newVersion;
        if (computerDrift || settingsLanded) {
          report.applied.push({
            containerId: container.id,
            name: container.name,
            templateKey,
            reason: `${dryRun ? "would reconcile" : "reconciled"}: ${computerDrift ? "computerBlocks" : "settings"}`,
          });
          continue;
        }
        report.skipped.push({
          containerId: container.id,
          name: container.name,
          templateKey,
          reason: "no drift",
        });
        continue;
      }

      const updatePolicy = cachedDef.updatePolicy ?? "auto";
      const driftReason = `missing=[${drift.missing.join(",")}] drifted=[${drift.drifted.join(",")}]${missingTools.length > 0 ? ` missingToolMembership=[${missingTools.join(",")}]` : ""}${catalogDrift.drifted.length > 0 ? ` verbCatalogDrift=[${catalogDrift.drifted.join(",")}]` : ""}${toolMergeDrift.drifted.length > 0 ? ` toolMergeDrift=[${toolMergeDrift.drifted.join(",")}]` : ""}${toolDeclarationDrift.drifted.length > 0 ? ` toolDeclarationDrift=[${toolDeclarationDrift.drifted.join(",")}]` : ""}${newStarters.length > 0 ? ` newStarters=[${newStarters.join(",")}]` : ""}`;

      // A template that carries an install-time `{{param}}` on ANY field a
      // re-apply writes needs params this reconcile does not have — re-projecting
      // it with `{}` would blank them: a junk skill named with a blank, an id
      // baked into code wiped, a host in tool config emptied. Never auto-apply
      // these; surface them for a human to re-apply WITH params. The field set
      // is derived from the applier's projection (`installTimePlaceholders`), not
      // skill names alone — names-only let unipile-linkedin's code be blanked.
      // Paramless declarative templates (nango-google etc.) are unaffected.
      // This branch never stamps, so it asserts nothing about convergence.
      const installTime = installTimePlaceholders(
        cachedDef as unknown as Parameters<typeof installTimePlaceholders>[0]
      );
      if (installTime.length > 0) {
        report.updatesAvailable.push({
          containerId: container.id,
          name: container.name,
          templateKey,
          reason: `${driftReason} — manual re-apply needed (template uses install-time params: ${installTime
            .map((p) => `${p.where} {{${p.tokens.join("}}, {{")}}}`)
            .join("; ")})`,
        });
        continue;
      }

      // An update that changes what an APPROVED skill executes demotes it
      // when nobody approved the new version (the applier's security rule),
      // and the owner learned that only when a run was refused as "not
      // enabled" — fal.ai, 2026-10-27, after every catalog publish of a new
      // version. An automatic pass never switches off what the owner turned
      // on: it holds the update for the owner and the approved version keeps
      // running. The owner's "Apply updates" (the consent `applyNotifyPolicy`
      // carries) lands it AND approves it, so the skill stays on (founder,
      // 2026-11-02: an update from the marketplace used to switch it off).
      if (!opts.applyNotifyPolicy) {
        const changedExecFields = await approvedSkillsAnUpdateSwitchesOff(
          cachedDef,
          installedSkills,
          memberToolRows
        );
        const switchedOff = Object.keys(changedExecFields);
        if (switchedOff.length > 0) {
          report.updatesAvailable.push({
            containerId: container.id,
            name: container.name,
            templateKey,
            reason: `${driftReason} — waits for you: it changes what ${switchedOff.join(", ")} runs`,
            held: "changes_execution",
            changedExecFields,
          });
          continue;
        }
      }

      // A skill that would start running on the person's computer is never an
      // automatic update, whatever `updatePolicy` the template declares.
      if (!opts.applyNotifyPolicy) {
        const movesToBox = skillsAnUpdateMovesToBox(cachedDef, installedSkills);
        if (movesToBox.length > 0) {
          report.updatesAvailable.push({
            containerId: container.id,
            name: container.name,
            templateKey,
            reason: `${driftReason} — waits for you: applying it makes ${movesToBox.join(", ")} run on your computer in a box`,
            held: "moves_to_box",
          });
          continue;
        }
      }

      if (
        waitsForAYes ||
        (updatePolicy === "notify" && !opts.applyNotifyPolicy)
      ) {
        if (backfilled && !dryRun)
          await stampContainerMetadata(
            container.id,
            metadata,
            templateKey,
            undefined
          );
        report.updatesAvailable.push({
          containerId: container.id,
          name: container.name,
          templateKey,
          reason: driftReason,
        });
        continue;
      }

      // The rest of the update lands below; what starts by itself waits.
      if (heldStarters.length > 0) report.updatesAvailable.push(heldEntry);

      if (dryRun) {
        report.applied.push({
          containerId: container.id,
          name: container.name,
          templateKey,
          reason: `would reconcile: ${driftReason}`,
        });
        continue;
      }

      // One from before keys were kept: this pass has just found its key, and
      // the applier finds a container by its key, never by its name.
      if (backfilled) {
        await stampContainerMetadata(
          container.id,
          metadata,
          templateKey,
          undefined
        );
      }

      // Re-apply through the GOVERNED, add-only door. `createCapabilityFromDefinition`
      // reuses the existing container + tools, and for skills matched BY NAME
      // re-projects the template-owned fields (never touches a skill the
      // template doesn't declare). A throw here (e.g. a required param this
      // reconcile has no value for) is a genuine "can't safely resolve" —
      // reported as a conflict, not forced.
      // On a container older than the record, what is missing now may be what
      // a person deleted: said before the pass writes the first record.
      if (!readAutomationsGiven(metadata) && starters.automations.size > 0)
        await changeAutomationsGiven(
          container.id,
          (before) =>
            before ??
            Object.fromEntries(
              [...starters.automations].map((n) => [n, "unsure" as const])
            )
        );
      await createCapabilityFromDefinition(
        opts.applyNotifyPolicy || starterNames.length === 0
          ? { ...cachedDef, contentHash: stampedHash }
          : {
              ...cachedDef,
              contentHash: stampedHash,
              automations: cachedDef.automations?.filter(
                (a) => !starters.automations.has(a.name)
              ),
              playbooks: cachedDef.playbooks?.filter(
                (p) => !starters.playbooks.has(p.name)
              ),
            },
        {},
        buildContainerCtx({
          createdBy: container.createdBy,
          workspaceId: container.workspaceId,
          atStart: opts.applyNotifyPolicy !== true,
        }),
        // An official template (the comparator's `expected` assumes the same).
        // A person's Apply approves the new version: what they turned on
        // stays on.
        {
          officialSource: true,
          personApprovesUpdate: opts.applyNotifyPolicy === true,
        }
      );
      await stampContainerMetadata(
        container.id,
        // The catalog it came from, as the applier has just recorded it.
        { [CATALOG_SOURCE_KEY]: SYNAP_CATALOG, ...metadata },
        templateKey,
        stampedHash,
        declaredContainerMetadata(cachedDef)
      );
      report.applied.push({
        containerId: container.id,
        name: container.name,
        templateKey,
        reason: `reconciled: ${driftReason}`,
      });
    } catch (err) {
      report.conflicts.push({
        containerId: container.id,
        name: container.name,
        reason: err instanceof Error ? err.message : "unknown error",
      });
      logger.warn(
        { err, containerId: container.id, name: container.name },
        "Capability reconcile failed for this container (non-fatal)"
      );
    }
  }

  logger.info(
    {
      dryRun,
      checked: report.checked,
      applied: report.applied.length,
      skipped: report.skipped.length,
      updatesAvailable: report.updatesAvailable.length,
      conflicts: report.conflicts.length,
      ...(report.secondCopies
        ? { secondCopies: report.secondCopies.map((c) => c.name) }
        : {}),
    },
    "Capability→template reconcile pass complete"
  );

  return report;
}

/**
 * The pod-wide containers with the address of one kept in a space and no part
 * switched on: a second copy nobody uses. Read over the pod's containers, not
 * only the ones this pass was asked for.
 */
async function switchedOffSecondCopies(
  asked: ReadonlyArray<{
    id: string;
    workspaceId: string | null;
    templateKey: string | null;
  }>
): Promise<Set<string>> {
  const podWide = asked.filter((c) => c.workspaceId === null && c.templateKey);
  if (podWide.length === 0) return new Set();
  const inSpaces = await db
    .select({ templateKey: capabilities.templateKey })
    .from(capabilities)
    .where(
      and(
        inArray(
          capabilities.templateKey,
          podWide.map((c) => c.templateKey!)
        ),
        isNotNull(capabilities.workspaceId)
      )
    );
  const kept = new Set(inSpaces.map((c) => c.templateKey));
  const out = new Set<string>();
  for (const copy of podWide.filter((c) => kept.has(c.templateKey))) {
    const parts = await db
      .select({ type: links.fromType, id: links.fromId })
      .from(links)
      .where(
        and(
          eq(links.toType, "capability"),
          eq(links.toId, copy.id),
          eq(links.linkType, "member_of"),
          liveLinkWhere()
        )
      );
    const on = async (table: typeof skills | typeof tools, type: string) => {
      const ids = parts.filter((p) => p.type === type).map((p) => p.id);
      if (ids.length === 0) return false;
      const [row] = await db
        .select({ id: table.id })
        .from(table)
        .where(and(inArray(table.id, ids), eq(table.approved, true)))
        .limit(1);
      return row !== undefined;
    };
    if (!(await on(skills, "skill")) && !(await on(tools, "tool")))
      out.add(copy.id);
  }
  return out;
}

/**
 * Containers seen by {@link reconcileChangedCapabilityTemplates} at a template
 * hash, so a container the reconcile cannot converge (a template needing an
 * install-time param, a `notify` policy) is attempted ONCE per published
 * version, not every ten minutes. Process-local: a restart re-diffs at boot.
 */
const attemptedAtHash = new Map<string, string>();

/**
 * The installed containers whose template the catalog now holds at a
 * DIFFERENT content hash than the one they were last converged to — what a
 * catalog publish changed. Read off the containers' own stamps
 * (`metadata.templateKey` / `contentHash`) and the official cache; never a
 * guess about a container with no template key.
 */
export async function containersWithChangedTemplates(): Promise<
  Array<{ id: string; contentHash: string }>
> {
  const cache = await queryCatalogCache({ kind: "capability" });
  const hashBySlug = new Map(
    cache
      .filter((r) => typeof r.contentHash === "string" && r.contentHash)
      .map((r) => [r.slug, r.contentHash as string])
  );
  const rows = await db
    .select({ id: capabilities.id, metadata: capabilities.metadata })
    .from(capabilities);
  const out: Array<{ id: string; contentHash: string }> = [];
  for (const row of rows) {
    const m = (row.metadata ?? {}) as Record<string, unknown>;
    if (typeof m.templateKey !== "string") continue;
    const hash = hashBySlug.get(m.templateKey);
    if (!hash || m.contentHash === hash) continue;
    out.push({ id: row.id, contentHash: hash });
  }
  return out;
}

/**
 * Converge the containers a catalog publish changed — called after every
 * official catalog sync (10 min), unless Synap's catalog signature froze it,
 * so an installed pack picks up a new template version (a reader's `urls`)
 * without a restart. The SAME door as the
 * boot reconcile (`reconcileCapabilitiesToTemplates`, narrowed to those
 * containers): drift policy, re-approval demotion and stamps are its own.
 * `null` = nothing changed since the last attempt.
 */
export async function reconcileChangedCapabilityTemplates(): Promise<CapabilityReconcileReport | null> {
  // Synap's catalog signature: a failed or lapsed signed index pauses every
  // automatic update (enforced). Nothing is marked attempted, so the
  // containers converge on the first sync after it verifies again. A single
  // template the index does not vouch for is refused where it is loaded
  // (`fetchCPCapabilityTemplate`), and its container is reported skipped.
  const standing = await officialCatalogStandingNow();
  if (standing.blocked) {
    logger.warn(
      { reason: standing.blocked },
      "Capability reconcile paused: Synap's catalog signature does not verify"
    );
    return null;
  }
  const changed = (await containersWithChangedTemplates()).filter(
    (c) => attemptedAtHash.get(c.id) !== c.contentHash
  );
  if (changed.length === 0) return null;
  for (const c of changed) attemptedAtHash.set(c.id, c.contentHash);
  logger.info(
    { containers: changed.length },
    "Capability reconcile: the catalog changed installed templates — converging them"
  );
  return reconcileCapabilitiesToTemplates({
    containerIds: changed.map((c) => c.id),
  });
}

/** Tests: forget which template versions were attempted. */
export function resetChangedTemplateAttempts(): void {
  attemptedAtHash.clear();
}
