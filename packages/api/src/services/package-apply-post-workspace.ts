/**
 * Package apply — post-workspace layers (ONE door for grant + approve).
 *
 * After a workspace exists (materializeWorkspaceCore / create path), both:
 *   - Hub POST /packages/apply (operator grant path)
 *   - proposals approve executor for workspace/create (agent propose → human approve)
 * must run the same steps so agent package install is never a silent partial.
 *
 * Steps: enroll acting agent → capabilities → playbooks → automations → loops
 * → cells → playbook pages → action placements → template rules → optional project INDEX (`project --uses--> workspace`) + seed entity links.
 */

import type { DeclaredAutomation } from "./automations/template-automation-row.js";
import { SYNAP_CATALOG } from "./capabilities/container-address.js";
import {
  actionsNotInstalled,
  capabilityHere,
  notMadeHere,
} from "./capabilities/installed-here.js";
import {
  createCapabilityFromDefinition,
  loadCapabilityTemplate,
} from "./capabilities/create-from-definition.js";
import { createLoopFromDefinition } from "./loops/create-from-definition.js";
import { isSetupRequiredLike } from "./proposals/setup-required-error.js";
import { createLinks } from "./links/links-service.js";
import { linkProjectToWorkspace } from "../utils/project-workspace.js";
import { createHubProtocolCallerContext } from "../routers/hub-protocol/utils.js";
import {
  installCellFromDefinition,
  type PackageCellDefinition,
} from "./cells/install-cell-from-definition.js";
import type { WorkspaceSettings } from "@synap/database";
import { playbookStagesSchema } from "../schemas/playbook-stage.js";
import { capabilityEntriesOf } from "../schemas/playbook-definition.js";
import {
  projectPlaybookDefinition,
  stampPlaybookMarketSource,
} from "./playbooks/playbook-market-source.js";
import {
  reconcileInstalledPlaybook,
  type InstalledPlaybookReconcileResult,
} from "./playbooks/reconcile-installed-playbooks.js";
import type { playbooksRouter as playbooksRouterType } from "../routers/playbooks.js";

/** The `playbooks.create` input, as the applier must satisfy it. */
type PlaybookCreateInput = Parameters<
  ReturnType<typeof playbooksRouterType.createCaller>["create"]
>[0];

/**
 * Resolve a playbook's authored `grants` (tool/skill NAMES — see
 * `PackagePostWorkspaceBody.playbooks[].grants`) into `{kind, id}` pairs,
 * matching the same NAME-in-scope lookup `createCapabilityFromDefinition` uses
 * to resolve a skill's `requires` (tool names → ids): workspace-scoped first,
 * falling back to a pod-wide (workspaceId NULL) row. A name that resolves to
 * neither a tool nor a skill is dropped rather than throwing — mirrors the
 * per-item isolation the sibling loops/capabilities appliers use.
 */
async function resolveGrantRefs(
  grants: string[],
  workspaceId: string
): Promise<{ kind: "tool" | "skill"; id: string }[]> {
  if (grants.length === 0) return [];
  const {
    db,
    and,
    eq,
    isNull,
    or,
    drizzleSql,
    tools: toolsTable,
    skills: skillsTable,
  } = await import("@synap/database");
  const resolved: { kind: "tool" | "skill"; id: string }[] = [];
  for (const name of grants) {
    // When the name exists both workspace-scoped and pod-wide, the workspace
    // row must win deterministically (false < true in Postgres ASC, so
    // "workspaceId IS NULL" sorts workspace rows first).
    const [tool] = await db
      .select({ id: toolsTable.id })
      .from(toolsTable)
      .where(
        and(
          eq(toolsTable.name, name),
          or(
            eq(toolsTable.workspaceId, workspaceId),
            isNull(toolsTable.workspaceId)
          )
        )
      )
      .orderBy(drizzleSql`${toolsTable.workspaceId} IS NULL`)
      .limit(1);
    if (tool) {
      resolved.push({ kind: "tool", id: tool.id });
      continue;
    }
    const [skill] = await db
      .select({ id: skillsTable.id })
      .from(skillsTable)
      .where(
        and(
          eq(skillsTable.name, name),
          or(
            eq(skillsTable.workspaceId, workspaceId),
            isNull(skillsTable.workspaceId)
          )
        )
      )
      .orderBy(drizzleSql`${skillsTable.workspaceId} IS NULL`)
      .limit(1);
    if (skill) resolved.push({ kind: "skill", id: skill.id });
    // else: unresolved grant ref — skipped, not fatal (name may not exist yet).
  }
  return resolved;
}

/**
 * Materialize a playbook's `grants` as `playbook --grants--> {tool|skill}` link
 * edges — the same shape `createLoopFromDefinition` writes for a loop
 * template's playbooks. `createLinks` is idempotent on the unique edge
 * (from_type, from_id, to_type, to_id, link_type), so calling this on BOTH the
 * newly-created AND the reused-playbook path never duplicates an edge.
 */
/**
 * The names a package playbook's governance `grants` links are made from: its
 * deprecated `grants`, then the capabilities its ONE `tools` list names
 * (`capabilityEntriesOf`). A name no tool or skill row carries links nothing.
 */
function governanceGrantsOf(p: {
  grants?: string[];
  tools?: string[];
}): string[] {
  return [...new Set([...(p.grants ?? []), ...capabilityEntriesOf(p.tools)])];
}

async function grantPlaybookLinks(
  playbookId: string,
  grants: string[] | undefined,
  workspaceId: string
): Promise<void> {
  if (!grants || grants.length === 0) return;
  const refs = await resolveGrantRefs(grants, workspaceId);
  if (refs.length === 0) return;
  await createLinks(
    refs.map((r) => ({
      workspaceId,
      fromType: "playbook" as const,
      fromId: playbookId,
      toType: r.kind,
      toId: r.id,
      linkType: "grants" as const,
      metadata: {},
    }))
  );
}

/**
 * A template-declared action on an entity-detail surface. Authored on a
 * template as `settings.actionPlacements` (see `TemplateActionPlacement` in
 * `@synap-core/workspace-templates`); merged into `workspace.settings` here and
 * read by the browser entity-detail cell to render dynamic actions.
 *
 * `ref` is authored as a capability verb key, or a playbook / automation NAME;
 * `resolveActionPlacementRefs` rewrites playbook/automation names → row ids so
 * the browser can launch them directly. Capability refs pass through unchanged.
 */
export interface ActionPlacement {
  profileSlug: string;
  surface: string;
  kind: "capability" | "playbook" | "automation";
  ref: string;
  label: string;
  when?: {
    requiredFacetSlugs?: string[];
    propertyEquals?: Record<string, unknown>;
    propertyAnyEquals?: Record<string, unknown[]>;
    propertyNotEquals?: Record<string, unknown>;
  };
  confirmation?: {
    title: string;
    description?: string;
    confirmLabel?: string;
  };
}

/**
 * A placement whose playbook/automation does not exist YET because its create
 * is waiting on a proposal — filed by this apply, or already pending for the
 * same name in this space. Reported, never written: the browser cannot launch
 * a name, and the button appears on the next apply once the row exists.
 */
export interface DeferredActionPlacement {
  profileSlug: string;
  surface: string;
  kind: "playbook" | "automation";
  ref: string;
  label: string;
  proposalId: string;
}

/**
 * A button this apply did not make, and why. `kept`: what it calls was taken
 * away by the person, so nothing is owed. `error`: what it calls exists
 * nowhere, so the template is incomplete and its version is not recorded.
 */
export interface ButtonLeftOut {
  name: string;
  status: "kept" | "error";
  message: string;
  reasonCode?: "TEMPLATE_INCOMPLETE";
  missing?: { kind: "playbook" | "automation"; ref: string };
}

/**
 * Why a button has nothing to call because a PERSON took it away: they
 * archived its playbook, or archived or deleted its automation. Null: they
 * did not, or it is on its way. Read by the update's page too.
 */
export async function placementTakenAway(
  p: ActionPlacement,
  at: {
    workspaceId: string;
    packageSlug: string | undefined;
    /** The template's automations, by which a deleted one is known. */
    automations: readonly DeclaredAutomation[] | undefined;
  }
): Promise<string | null> {
  const {
    db,
    and,
    eq,
    drizzleSql,
    automations: automationsTable,
  } = await import("@synap/database");
  if (p.kind === "playbook") {
    const { findArchivedTemplatePlaybookRow } =
      await import("./playbooks/template-playbook-names.js");
    return (await findArchivedTemplatePlaybookRow({
      ...at,
      element: { name: p.ref },
    }))
      ? "its playbook is archived"
      : null;
  }
  const [row] = await db
    .select({ id: automationsTable.id })
    .from(automationsTable)
    .where(
      and(
        eq(automationsTable.workspaceId, at.workspaceId),
        eq(automationsTable.status, "archived"),
        drizzleSql`lower(${automationsTable.name}) = lower(${p.ref})`
      )
    )
    .limit(1);
  if (row) return "its automation is archived";
  // Its row is gone, or it was left out (it runs a playbook of the person's).
  const automation = at.automations?.find((a) => a.name === p.ref);
  if (!automation) return null;
  const { judgeTemplateAutomation } =
    await import("./automations/template-automation-row.js");
  const { verdict } = await judgeTemplateAutomation({
    ...at,
    automation,
    playbooks: undefined,
  });
  return verdict === "removed"
    ? "its automation was deleted"
    : verdict === "unsure" || verdict === "runs-theirs"
      ? "its automation is not in this space"
      : null;
}

/**
 * The proposal a missing placement ref is waiting on: an item of THIS apply's
 * `playbooks` / `automations` bag reported `proposed` under that name, else a
 * pending create proposal for that name in this space. `null` = nothing is
 * coming, the ref is simply missing.
 */
async function findPendingRefProposal(
  kind: "playbook" | "automation",
  ref: string,
  workspaceId: string,
  applied: Record<string, unknown>
): Promise<string | null> {
  const bag = applied[kind === "playbook" ? "playbooks" : "automations"];
  if (Array.isArray(bag)) {
    for (const item of bag as Array<Record<string, unknown>>) {
      if (
        item?.status === "proposed" &&
        typeof item.name === "string" &&
        item.name.toLowerCase() === ref.toLowerCase() &&
        typeof item.proposalId === "string" &&
        item.proposalId
      ) {
        return item.proposalId;
      }
    }
  }
  const { db, and, eq, desc, drizzleSql, proposals } =
    await import("@synap/database");
  const { ProposalStatus } = await import("@synap/database/schema");
  const [row] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, kind),
        eq(proposals.workspaceId, workspaceId),
        eq(proposals.status, ProposalStatus.PENDING),
        drizzleSql`lower(${proposals.data}->>'name') = lower(${ref})`
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/**
 * The row a playbook or automation placement launches, by its NAME in the
 * space. `undefined` = none yet; `null` = the kind launches no row.
 */
export async function resolvePlacementRow(
  p: ActionPlacement,
  workspaceId: string
): Promise<{ id: string } | undefined | null> {
  const {
    db,
    and,
    eq,
    ne,
    asc,
    drizzleSql,
    playbooks: playbooksTable,
    automations: automationsTable,
  } = await import("@synap/database");
  let row: { id: string } | undefined;
  if (p.kind === "playbook") {
    [row] = await db
      .select({ id: playbooksTable.id })
      .from(playbooksTable)
      .where(
        and(
          drizzleSql`lower(${playbooksTable.name}) = lower(${p.ref})`,
          eq(playbooksTable.workspaceId, workspaceId),
          ne(playbooksTable.status, "archived")
        )
      )
      .orderBy(asc(playbooksTable.createdAt), asc(playbooksTable.id))
      .limit(1);
  } else if (p.kind === "automation") {
    [row] = await db
      .select({ id: automationsTable.id })
      .from(automationsTable)
      .where(
        and(
          eq(automationsTable.name, p.ref),
          eq(automationsTable.workspaceId, workspaceId),
          ne(automationsTable.status, "archived")
        )
      )
      .limit(1);
  } else {
    return null;
  }
  return row;
}

/**
 * Resolve each placement's `ref` for the browser: playbook/automation NAMES →
 * row ids (workspace-scoped, the same NAME-in-scope lookup the playbooks/
 * automations reuse-checks above use); capability refs (verb keys) pass through.
 * A ref with no row whose create waits on a proposal is DEFERRED (reported,
 * not written). One with neither is left out and named (`ButtonLeftOut`): a
 * button never stops the rest of an update.
 */
async function resolveActionPlacementRefs(
  placements: ActionPlacement[],
  workspaceId: string,
  applied: Record<string, unknown>,
  template: Pick<
    Parameters<typeof placementTakenAway>[1],
    "packageSlug" | "automations"
  >
): Promise<{
  resolved: ActionPlacement[];
  deferred: DeferredActionPlacement[];
  leftOut: ButtonLeftOut[];
}> {
  const resolved: ActionPlacement[] = [];
  const deferred: DeferredActionPlacement[] = [];
  const leftOut: ButtonLeftOut[] = [];
  for (const p of placements) {
    if (p.kind === "capability") {
      // Verb key — stable, resolved by executeCapability at click time.
      resolved.push(p);
      continue;
    }
    const row = await resolvePlacementRow(p, workspaceId);
    if (row === null) continue;
    if (row) {
      resolved.push({ ...p, ref: row.id });
      continue;
    }
    const proposalId = await findPendingRefProposal(
      p.kind,
      p.ref,
      workspaceId,
      applied
    );
    if (proposalId) {
      deferred.push({
        profileSlug: p.profileSlug,
        surface: p.surface,
        kind: p.kind,
        ref: p.ref,
        label: p.label,
        proposalId,
      });
      continue;
    }
    const why = await placementTakenAway(p, { workspaceId, ...template });
    leftOut.push(
      why
        ? { name: p.label, status: "kept", message: why }
        : {
            name: p.label,
            status: "error",
            message: `Action placement references missing ${p.kind} "${p.ref}"`,
            reasonCode: "TEMPLATE_INCOMPLETE",
            missing: { kind: p.kind, ref: p.ref },
          }
    );
  }
  return { resolved, deferred, leftOut };
}

/** Stable identity of a placement — the idempotency key for the settings merge. */
export function placementKey(p: ActionPlacement): string {
  // Ref is the durable action identity. Applicability/copy are mutable
  // presentation policy and should be refreshed on reconcile, not duplicated.
  return `${p.profileSlug}::${p.surface}::${p.kind}::${p.ref}`;
}

/** Why an automation was left out on a pod whose built-in tools are missing. */
export const TOOLS_NOT_READY =
  "it needs a built-in tool this pod does not have now. Once the tool is there, finishing this update from its page adds it";

/**
 * Is a missing built-in tool ALL a flow was refused for? Read from the two
 * checks that say so: the flow's own (`references verb "x", which is not in the
 * capability catalog`, one sentence per fault) and the space's (`names verb
 * "x", which is not installed …`). Another fault, or a verb nobody has, is the
 * reason to read.
 */
export function refusedOnlyForVerbs(
  message: string,
  noTool: string[]
): boolean {
  const verbs: string[] = [];
  const rest = message.replace(
    /(?:\[[^\][]*\] Capability node "[^"]*" references|names) verb "([^"]+)", which is not (?:in the capability catalog\.|installed)/g,
    (_said, verb: string) => {
      verbs.push(verb);
      return "";
    }
  );
  const otherFault = /^Invalid automation flow:\s*\S/.test(rest);
  return (
    !otherFault && verbs.length > 0 && verbs.every((v) => noTool.includes(v))
  );
}

/** The verbs a flow's capability nodes run (`data.verbId`). */
function flowVerbIds(flow: { nodes?: unknown[] } | undefined): string[] {
  const out: string[] = [];
  for (const node of flow?.nodes ?? []) {
    const n = node as { type?: unknown; data?: { verbId?: unknown } } | null;
    if (n?.type === "capability" && typeof n.data?.verbId === "string")
      out.push(n.data.verbId);
  }
  return out;
}

/** The verbs a capability definition installs (its skills' names). */
export function definitionVerbNames(def: object): string[] {
  const skills = (def as { skills?: unknown }).skills;
  if (!Array.isArray(skills)) return [];
  return skills.flatMap((s) => {
    const name = (s as { name?: unknown } | null)?.name;
    return typeof name === "string" && name ? [name] : [];
  });
}

/** Minimal body slice the post-workspace layers read (PackageApply body). */
export interface PackagePostWorkspaceBody {
  capabilities?: Array<{
    templateKey?: string;
    definition?: Record<string, unknown>;
    params?: Record<string, unknown>;
  }>;
  automations?: Array<{
    key?: string;
    name: string;
    description?: string;
    triggerType: "event" | "cron" | "webhook" | "manual";
    triggerConfig: Record<string, unknown>;
    flowDefinition?: {
      nodes: unknown[];
      edges: unknown[];
      precondition?: string;
    };
    status?: string;
    /**
     * Free-form authored automation metadata → `automations.metadata`. Carries
     * the calibration UI seam marker (`metadata.kind: "calibration-recommender"`)
     * and any other author-declared tags. Threaded into the created/updated row
     * below, MERGED with the system-stamped `templateKey` (never clobbering it).
     */
    metadata?: Record<string, unknown>;
  }>;
  /** Its items in other languages (`template-labels.ts`). */
  labels?: unknown;
  playbooks?: Array<{
    name: string;
    /** What the playbook is known by whatever its name (`marketSource.key`). */
    key?: string;
    formerNames?: string[];
    movedFrom?: string;
    /** Its own page: `cell:<slug>:<key>` of one in `cells[]` (`playbook-page.ts`). */
    page?: string;
    description?: string;
    goalTemplate?: string;
    params?: unknown;
    executor?: unknown;
    inputStrategy?: unknown;
    channelSpec?: unknown;
    schedule?: unknown;
    /**
     * Entity kind the playbook operates over → persisted to
     * `playbooks.subject_profile` (forwarded to `playbooksRouter.create` below),
     * making it matchable by `playbooks.matchForEntity`.
     */
    subjectProfile?: Record<string, unknown>;
    /**
     * What a run of it may use, "only these" (0419): run tools, intents,
     * capabilities. Its capability entries also make the governance `grants`
     * links (`governanceGrantsOf`).
     */
    tools?: string[];
    /** DEPRECATED: folded into `tools` by the projection. */
    requiredIntents?: string[];
    /**
     * DEPRECATED tool/skill keys this playbook grants: folded into `tools`,
     * and still made into `grants` links (see the materialization note below).
     */
    grants?: string[];
    /**
     * Free-form playbook metadata → `playbooks.metadata`. Carries the propose-only
     * governance marker for unattended maintenance playbooks
     * (`{ governance: { forceProposeWrites: true } }`).
     */
    metadata?: Record<string, unknown>;
    status?: string;
    /**
     * Authored ordered stages → `playbooks.stages`. Deliberately `unknown[]` at
     * the wire boundary (a package definition is untrusted JSON); the applier
     * validates with the ONE runtime schema `playbookStagesSchema` before
     * forwarding, so a category-less authored stage is REJECTED at this door.
     *
     * Never threaded until now: grants.yaml's authored stages had never reached
     * the database on any pod.
     */
    stages?: unknown[];
    /**
     * `session` (default) | `project` — see `createInputSchema.scope`
     * (routers/playbooks.ts). A workspace template ships a PROJECT template by
     * authoring `scope: project` + `stages`; dropping it forced every shipped
     * playbook session-scoped.
     */
    scope?: "session" | "project";
    /** → `playbooks.expected_outputs` (the ONE definition schema carries it). */
    expectedOutputs?: Record<string, unknown>[];
    /** → `playbooks.criteria`; validated by `playbooks.create`. */
    criteria?: unknown[];
    /**
     * Process declarations (schemas/playbook-process.ts) — folded into
     * `subjectProfile` by the projection, then compiled into governed rules by
     * `applyPlaybookActivators` after the playbook exists.
     */
    activators?: unknown[];
    humanOnlyStatuses?: unknown[];
  }>;
  loops?: Array<{
    templateKey?: string;
    definition?: Record<string, unknown>;
    params?: Record<string, unknown>;
  }>;
  /**
   * Inline cell (view-renderer) definitions carried by the package. Installed
   * through the shared `installCellFromDefinition` → `defineCell` door — the
   * SAME mapping `market.install({kind:"cell"})` uses, so a cell installed via
   * either door lands on the same `cell:<package>:<key>` row.
   */
  cells?: PackageCellDefinition[];
  /**
   * Package identity — namespaces the installed cells' typeKeys. Present on the
   * `/packages/apply` body; the approve-executor path passes the stored
   * definition, which carries it too.
   */
  _meta?: {
    slug?: string;
    /**
     * Package version — already carried by `PackageApplySchema._meta` and
     * already read at the workspace layer (`packageVersion` on the create), but
     * this local type declared only `slug`, so the cells step below could not
     * see it and every cell installed through THIS door was stamped with the
     * `widget_definitions.version` column default. Same stamp as the
     * `market.install({kind:"cell"})` door.
     */
    version?: string;
  };
  /**
   * Entity-detail action placements to merge into `settings.actionPlacements`.
   * Applied AFTER playbooks/loops so playbook/automation refs resolve to the
   * rows this apply just created. See {@link ActionPlacement}.
   */
  actionPlacements?: ActionPlacement[];
  /**
   * Rules the template installs in this space (package `rules[]`) — applied
   * by `applyTemplateRules` through the one rule door. See
   * `services/rules/template-rules.ts`. Carried UNTRUSTED (`unknown[]`) on
   * every door, like the CP publish schema: `readTemplateRules` is the one
   * parser, and it drops a malformed entry instead of failing the install.
   */
  rules?: unknown[];
  /**
   * Skills the template DECLARES for this space (package `skills[]`) — linked
   * by `applyTemplateSkills`: each is resolved to a pod-wide approved
   * `system/…` skill and recorded in the brief (`onboarding.skills`). No row is
   * created. Carried UNTRUSTED (`unknown[]`) on every door; `readTemplateSkills`
   * is the one parser and drops a malformed entry instead of failing the
   * install.
   */
  skills?: unknown[];
  /**
   * Ready-made team roles the template ships (package `teamRoles[]`) —
   * installed by `applyTemplateTeamRoles`. Untrusted (`unknown[]`):
   * `readTemplateTeamRoles` is the one parser.
   */
  teamRoles?: unknown[];
  projectId?: string;
}

export interface ApplyPackagePostWorkspaceInput {
  workspaceId: string;
  body: PackagePostWorkspaceBody;
  userId: string;
  agentUserId?: string;
  /** Hub API scopes; approve path may pass []. */
  scopes?: string[];
  /**
   * An update of a space that is already here: a capability of the catalog
   * the space already uses stays as it is (`installed-here.ts`).
   */
  keepInstalledCapabilities?: boolean;
}

/**
 * Public door. It never records anything about the template apply itself: a
 * throw propagates to the caller, and the caller hands it to the ONE finisher
 * (`finishTemplateApply` with `layerTwoFailed`), which records `failed`
 * (layer 2) under its row lock. The next update plans a re-sync of the space
 * (`failed-layer-2`) and re-runs this door — safe, because every layer
 * applier here is idempotent (capabilities/automations/playbooks dedup by
 * name; `createLinks` dedups by unique edge).
 */
export async function applyPackagePostWorkspace(
  input: ApplyPackagePostWorkspaceInput
): Promise<Record<string, unknown>> {
  const { workspaceId, userId, agentUserId } = input;
  const { withLivePlaybookNames, withSureFormerNames } =
    await import("./playbooks/template-playbook-names.js");
  const { planItemMoves, withoutItemsElsewhere } =
    await import("./template-apply/template-item-moves.js");
  // A playbook that still sits in another template is not made here twice.
  const { moves } = await planItemMoves({
    workspaceId: workspaceId ?? null,
    packageSlug: input.body._meta?.slug,
    playbooks: input.body.playbooks,
  });
  const sent = withoutItemsElsewhere(input.body, moves);
  const declaredPlaybooks = await withSureFormerNames(sent.playbooks ?? []);
  // A playbook the person calls otherwise is still the one the template's
  // automations and buttons name.
  const body: PackagePostWorkspaceBody = {
    ...(workspaceId
      ? await withLivePlaybookNames(sent, {
          workspaceId,
          packageSlug: input.body._meta?.slug,
          playbooks: declaredPlaybooks,
        })
      : sent),
    ...(sent.playbooks ? { playbooks: declaredPlaybooks } : {}),
  };
  const scopes = input.scopes ?? [];
  const result: Record<string, unknown> = {};

  const ctx = await createHubProtocolCallerContext(
    userId,
    scopes,
    workspaceId,
    // sourceMessageId + sessionId are not applicable here; `agentUserId` is the
    // 6th positional arg. Passing it in the 4th slot (a prior bug) nulled
    // ctx.agentUserId, so the loop layer's playbooks/automations materialized
    // with agentUserId=undefined → checkPermissionOrPropose auto-applied for an
    // AGENT install instead of proposing (a governance-membrane bypass). The
    // acting agent identity must reach the shared door's caller context.
    undefined,
    undefined,
    agentUserId
  );

  // ── Capabilities ────────────────────────────────────────────────────────
  // A capability that waits on the person (a key not given, an account not
  // connected: `SetupRequiredError`) landed nothing, so it stays `error` for
  // every reader of the bag and the stamp holds. But it is marked
  // `needsSetup`: what is left is the person's step, not a retry. Its verbs
  // are kept so an automation that runs them says what it waits on.
  const setupBlockedVerbs = new Map<string, { key: string; message: string }>();
  if (body.capabilities?.length) {
    const caps: unknown[] = [];
    for (const cap of body.capabilities) {
      let verbNames: string[] = [];
      try {
        const definition =
          cap.definition ??
          (cap.templateKey
            ? await loadCapabilityTemplate(cap.templateKey, { workspaceId })
            : undefined);
        if (!definition) {
          caps.push({
            key: cap.templateKey ?? "inline",
            status: "error",
            message: "capability requires a definition or a valid templateKey",
          });
          continue;
        }
        verbNames = definitionVerbNames(definition);
        const installed =
          input.keepInstalledCapabilities && !cap.definition && cap.templateKey
            ? await capabilityHere(cap.templateKey, workspaceId)
            : undefined;
        if (installed) {
          const key = cap.templateKey!;
          // An automation on an action only a new version has waits for it.
          for (const verbName of await actionsNotInstalled(verbNames))
            setupBlockedVerbs.set(verbName, {
              key,
              message: `"${installed.name}" needs its new version for it: update it on Updates.`,
            });
          const missing = await notMadeHere(definition, installed, workspaceId);
          caps.push({
            key,
            status: "kept",
            name: installed.name,
            ...(missing.length > 0
              ? { message: `not made here: ${missing.join(", ")}` }
              : {}),
          });
          continue;
        }
        const r = await createCapabilityFromDefinition(
          definition as Parameters<typeof createCapabilityFromDefinition>[0],
          cap.params ?? {},
          ctx,
          cap.definition ? {} : { catalogSource: SYNAP_CATALOG }
        );
        // A governed write inside it that only FILED a proposal created
        // nothing yet: report it `proposed`, so a version stamp that requires
        // layer 2 to have landed (`postWorkspaceLayersConverged`) holds off.
        caps.push({
          key: r.capabilityKey,
          status: r.proposals.length > 0 ? "proposed" : "created",
          created: r.created,
          ...(r.proposals.length > 0 ? { proposals: r.proposals } : {}),
        });
      } catch (e) {
        const capKey = cap.templateKey ?? "inline";
        const needsSetup = isSetupRequiredLike(e);
        if (needsSetup) {
          for (const verbName of verbNames)
            setupBlockedVerbs.set(verbName, {
              key: capKey,
              message: e.message,
            });
        }
        caps.push({
          key: capKey,
          status: "error",
          message: (e as Error).message,
          ...(needsSetup ? { needsSetup: true } : {}),
        });
      }
    }
    result.capabilities = caps;
  }

  // ── Playbooks ───────────────────────────────────────────────────────────
  if (body.playbooks?.length) {
    const { playbooksRouter } = await import("../routers/playbooks.js");
    const {
      findTemplatePlaybookRow,
      findArchivedTemplatePlaybookRow,
      isPackagesPlaybook,
    } = await import("./playbooks/template-playbook-names.js");
    const {
      db,
      eq,
      drizzleSql,
      playbooks: playbooksTable,
      playbookInLanguage,
      readTemplateLabelsHere,
    } = await import("@synap/database");
    const { readMarketSource } =
      await import("./capabilities/market-source.js");
    const caller = playbooksRouter.createCaller(ctx as never);
    const pbs: unknown[] = [];
    // Package identity for the playbook source-link (`metadata.marketSource`).
    // Absent (an ad-hoc definition with no `_meta.slug`) ⇒ no stamp, no
    // reconcile — there is no template to converge to.
    const packageSlug = body._meta?.slug;
    const packageVersion = body._meta?.version ?? null;
    // Converge a REUSED row to this definition and report its effective scope.
    // Never throws: a reconcile failure is reported on the row's entry, the
    // reuse itself (and the grants just ensured) stands.
    const reconcileReusedPlaybook = async (
      playbookId: string,
      p: NonNullable<PackagePostWorkspaceBody["playbooks"]>[number],
      grant: (added: string[]) => Promise<void>
    ): Promise<{
      scope: string;
      reconcile?: Pick<
        InstalledPlaybookReconcileResult,
        "kind" | "applied" | "ownerOwned" | "held" | "proposalId"
      > & { error?: string };
    }> => {
      const [row] = await db
        .select()
        .from(playbooksTable)
        .where(eq(playbooksTable.id, playbookId))
        .limit(1);
      const rowScope = (row?.scope as string | null) ?? "session";
      if (!row || !packageSlug) return { scope: rowScope };
      try {
        const r = await reconcileInstalledPlaybook({
          ctx: ctx as never,
          row: row as unknown as Record<string, unknown>,
          templateElement: p,
          packageSlug,
          packageVersion,
          installedAt: new Date().toISOString(),
          grant,
        });
        return {
          scope: r.applied.includes("scope") ? (p.scope ?? rowScope) : rowScope,
          reconcile: {
            kind: r.kind,
            applied: r.applied,
            ownerOwned: r.ownerOwned,
            // Who-runs-it changes the template made, held for a person.
            held: r.held,
            ...(r.proposalId ? { proposalId: r.proposalId } : {}),
          },
        };
      } catch (e) {
        return {
          scope: rowScope,
          reconcile: {
            kind: "up-to-date",
            applied: [],
            ownerOwned: [],
            held: [],
            error: (e as Error).message,
          },
        };
      }
    };
    /** Every permission the template gives a playbook, once. */
    const wireGrants = async (playbookId: string, grants: string[]) => {
      await grantPlaybookLinks(playbookId, grants, workspaceId);
      if (packageSlug && grants.length > 0)
        await db
          .update(playbooksTable)
          .set({
            metadata: drizzleSql`${playbooksTable.metadata} #- '{marketSource,grantsOwed}'`,
          })
          .where(eq(playbooksTable.id, playbookId));
    };
    // Its criteria in the pod's content language (`template-definition-
    // labels.ts`): the row is made, its baseline stamped and its update
    // merged with the labelled statements, so an owner's edit stays theirs.
    const inLanguage = await readTemplateLabelsHere(db, {
      workspaceId: workspaceId || null,
      packageSlug,
      labels: input.body.labels,
    });
    for (const declared of body.playbooks) {
      const p = playbookInLanguage(declared, inLanguage);
      try {
        if (workspaceId) {
          // By the ONE lookup (`template-playbook-names.ts`): what it is
          // called now, or was by this template. create's 23505 recovery
          // closes the race.
          const ref = { workspaceId, packageSlug, element: p };
          const existing = await findTemplatePlaybookRow(ref);
          if (
            existing &&
            packageSlug &&
            !isPackagesPlaybook(existing, packageSlug)
          ) {
            // Not this template's: not filled, not marked, given no
            // permission, and no second one beside it. Its id is not reported:
            // the steps below would work on it as the template's.
            pbs.push({ name: p.name, status: "yours" });
            continue;
          }
          if (existing) {
            // All of them when an install stopped before wiring any, or when
            // no package identity says what was given before. Else only what
            // this update adds: one a person took away stays away.
            const owed =
              !packageSlug ||
              !!readMarketSource(
                existing.metadata as Record<string, unknown> | null
              )?.grantsOwed;
            if (owed) await wireGrants(existing.id, governanceGrantsOf(p));
            // A re-install / version update REACHES the reused row: converge its
            // managed fields to this definition (3-way merge; owner edits are
            // reported, never overwritten). Before this, reuse-by-name meant a fixed template never reached a pod.
            const reused = await reconcileReusedPlaybook(
              existing.id,
              p,
              async (added) => {
                if (!owed)
                  await grantPlaybookLinks(
                    existing.id,
                    capabilityEntriesOf(added),
                    workspaceId
                  );
              }
            );
            // A reconcile that only FILED a proposal, or threw, did not
            // converge the row: say so at the item's top level, the one field
            // the stamp rule reads (`postWorkspaceLayersConverged`). Reported
            // as plain "reused", the version was stamped over a playbook still
            // holding the old definition.
            pbs.push({
              name: p.name,
              // One `status` per branch: a leading `status: "reused"` beside
              // this spread is TS2783 (specified more than once).
              ...(reused.reconcile?.error
                ? { status: "error", message: reused.reconcile.error }
                : reused.reconcile?.kind === "proposed"
                  ? {
                      status: "proposed",
                      ...(reused.reconcile.proposalId
                        ? { proposalId: reused.reconcile.proposalId }
                        : {}),
                    }
                  : { status: "reused" }),
              playbookId: existing.id,
              // `session` | `project` — see the created branch below.
              scope: reused.scope,
              ...(reused.reconcile ? { reconcile: reused.reconcile } : {}),
            });
            continue;
          }
          // The owner archived this template playbook: a re-apply / update
          // never brings it back (the same predicate boot uses to keep it out
          // of `missing`).
          const archived = await findArchivedTemplatePlaybookRow(ref);
          if (archived) {
            pbs.push({
              name: p.name,
              status: "owner-archived",
              playbookId: archived.id,
            });
            continue;
          }
        }
        // `playbooks.create` requires a goalTemplate; the wire type has it
        // optional. The blanket `as never` below used to make that hole
        // invisible — fail loudly (and per-playbook) instead of sending "".
        if (!p.goalTemplate) {
          throw new Error(
            `Playbook "${p.name}" has no goalTemplate (required by playbooks.create)`
          );
        }
        // Validate authored stages at THIS door with the ONE runtime schema —
        // not a second validator, and not a second category-defaulting site.
        // Throwing here is caught by the per-playbook catch below and surfaces
        // as {status:"error"} rather than aborting the whole package.
        const stages =
          p.stages === undefined
            ? undefined
            : playbookStagesSchema.parse(p.stages);
        // THE projection: every managed definition field, derived from ONE
        // list (`PLAYBOOK_MANAGED_FIELDS`). The baseline stamped below is this
        // same object, so the reconcile compares exactly what was written.
        // Never add a definition field to the literal below — add it to the
        // schema and classify it (playbook-market-source.ts); the parity
        // tripwire refuses anything else.
        // (`goalTemplate` is non-empty here — checked just above.)
        const projected = projectPlaybookDefinition({
          ...p,
          stages,
        }) as Partial<PlaybookCreateInput> & { goalTemplate: string };
        const r = await caller.create({
          ...projected,
          name: p.name,
          // Propose-only governance marker (maintenance playbooks) + the
          // package source-link → playbooks.metadata.
          metadata: packageSlug
            ? stampPlaybookMarketSource(p.metadata, projected, {
                packageSlug,
                packageVersion,
                installedAt: new Date().toISOString(),
                name: p.name,
                key: p.key,
                ...(governanceGrantsOf(p).length > 0
                  ? { grantsOwed: true as const }
                  : {}),
              })
            : p.metadata,
          status: p.status as PlaybookCreateInput["status"],
          agentUserId,
          // AI provenance only when an agent acts. With no agent the write is
          // the person's: a person applying on pod admin, or the approver of
          // an agent's update (no `agentUserId`). Branded
          // "intelligence" anyway, `playbooks.create` took it for an
          // unattributed AI write, and the gate's anonymous path floored it
          // (2.09 AGENT_STRUCTURE_WRITE): the template's NEW playbook was
          // re-filed as a proposal, the apply held at awaiting-approval and
          // the version never stamped (perso pod, 18 Nov 2026: Operations'
          // "Onboard a client"). The playbook and automation updates here
          // carry no source, and the automations door gates on the acting
          // agent, never on `source`.
          ...(agentUserId ? { source: "intelligence" } : {}),
        });
        // `playbooksRouter.create` does not accept/materialize grants — they
        // become `playbook --grants--> {tool|skill}` link edges via
        // `createLinks`, exactly as `createLoopFromDefinition` (loops door)
        // does in its own step. Only wire them when the playbook actually got
        // an id (a proposed/governed-deferred playbook has none yet).
        const rr = r as {
          status?: string;
          playbook?: { id?: string };
          proposalId?: string;
        };
        if (rr.playbook?.id) {
          await wireGrants(rr.playbook.id, governanceGrantsOf(p));
        }
        pbs.push({
          name: p.name,
          status: rr.status,
          playbookId: rr.playbook?.id,
          proposalId: rr.proposalId,
          // `session` | `project`: lets a client offer "Start on a project…"
          // for a method (never auto-started — from-intent.md).
          scope: p.scope ?? "session",
        });
      } catch (e) {
        pbs.push({
          name: p.name,
          status: "error",
          message: (e as Error).message,
        });
      }
    }
    // A link ("when a run of X ends") declared before X in this same package
    // was refused when its playbook was written: X was not there yet. Compile
    // it now that everything is, under this apply's yes; a pod start no longer
    // creates it (`applyPlaybookActivators`, `atStart`).
    const linking = body.playbooks.flatMap((p, i) => {
      const id = (pbs[i] as { playbookId?: string } | undefined)?.playbookId;
      const declared =
        p.activators ??
        (p.subjectProfile as { activators?: unknown } | null | undefined)
          ?.activators;
      const links =
        Array.isArray(declared) &&
        declared.some((a) => (a as { on?: unknown })?.on === "run_ended");
      return id && links ? [id] : [];
    });
    if (linking.length > 0) {
      const { convergePlaybookActivatorsSafely } =
        await import("./playbooks/playbook-activators.js");
      for (const playbookId of linking) {
        await convergePlaybookActivatorsSafely({
          playbookId,
          userId,
          triggers: "keep",
          ...(agentUserId ? { agentUserId } : {}),
        });
      }
    }
    result.playbooks = pbs;
    // The template's name and key, on the rows it found here (one it just
    // created was born with them): no rename.
    const { readTemplateNames, stampTemplateNames } =
      await import("@synap/database");
    if (
      packageSlug &&
      pbs.some((p) => (p as { status?: string }).status === "reused")
    )
      await stampTemplateNames(
        db,
        await readTemplateNames(db, {
          workspaceId,
          packageSlug,
          template: { playbooks: body.playbooks },
        })
      );
  }

  // ── Automations ─────────────────────────────────────────────────────────
  // After the playbooks: an automation that runs one of this template is
  // refused while it does not exist. No playbook needs an automation: its own
  // triggers compile into rules.
  if (body.automations?.length) {
    const { automationsRouter } = await import("../routers/automations.js");
    const { judgeTemplateAutomation, RUNS_THEIRS } =
      await import("./automations/template-automation-row.js");
    const {
      withoutServerOwnedAutomationMetadata,
      stampInstalledByPackage,
      stampAsInstalled,
    } = await import("./automations/server-metadata.js");
    const caller = automationsRouter.createCaller(ctx as never);
    const autos: unknown[] = [];
    // For the space's record of what the template gave it.
    const { addTemplateGiven, templateItemKey } =
      await import("@synap/database");
    const known: string[] = [];
    let allKnown = true;
    /**
     * On the record as soon as it is written: after an apply that stops half
     * way, one a person deletes is known as theirs, not as new.
     */
    const gaveIt = async (a: { key?: string; name: string }) => {
      if (!workspaceId || !installedByPackage) return;
      const { db } = await import("@synap/database");
      await addTemplateGiven(db, {
        workspaceId,
        packageSlug: installedByPackage,
        keys: [templateItemKey.automation(a)],
        listed: false,
      });
    };
    // A new pod's built-in tools may not be there yet: this seeds them first.
    const { missingBuiltInVerbs } =
      await import("./capabilities/ensure-synap-core.js");
    const noTool = await missingBuiltInVerbs(
      body.automations.flatMap((a) => flowVerbIds(a.flowDefinition))
    );
    // The package this apply installs (`_meta.slug`; an added source's is
    // `<source>/<slug>`), stamped on every automation it creates or reuses as
    // `metadata.installedByPackage` — what lets that same package re-install
    // over its own automations elsewhere (`assertNoNamedClash`). Only this
    // stamp: the author's metadata never carries the key.
    const installedByPackage = body._meta?.slug;
    for (const definition of body.automations) {
      const a = {
        ...definition,
        metadata: withoutServerOwnedAutomationMetadata(definition.metadata),
      };
      try {
        // The ONE rule a space update's preview and tick boxes read too: a
        // person's edit, removal or own automation is left as it is.
        const { row: existing, verdict } = await judgeTemplateAutomation({
          workspaceId,
          packageSlug: installedByPackage,
          automation: a,
          playbooks: body.playbooks,
        });
        if (verdict !== "create" && verdict !== "replace") {
          if (verdict === "same" && existing) {
            await stampInstalledByPackage(existing.id, installedByPackage!);
            await stampAsInstalled(existing.id);
          }
          if (!["unsure", "theirs", "runs-theirs"].includes(verdict))
            known.push(templateItemKey.automation(a));
          allKnown &&= verdict !== "unsure";
          autos.push({
            name: a.name,
            status: "kept",
            ...(verdict === "runs-theirs" ? { message: RUNS_THEIRS } : {}),
            ...(existing ? { id: existing.id } : {}),
          });
          continue;
        }
        known.push(templateItemKey.automation(a));
        if (existing) {
          // Template definitions are declarative ownership, not a one-time
          // seed. Reconcile refreshes the same workflow row so a pod never
          // silently keeps an obsolete graph after a template upgrade.
          // Never `status`: the template's is where a row is BORN (`create`
          // below). On an existing row it belongs to whoever set it — a
          // person's pause, a `draft` or an `error` waiting for them — and no
          // stamp can tell an untouched status from a chosen one.
          const updated = await caller.update({
            id: existing.id,
            workspaceId,
            name: a.name,
            description: a.description,
            triggerType: a.triggerType,
            triggerConfig: a.triggerConfig,
            flowDefinition: a.flowDefinition ?? { nodes: [], edges: [] },
            // Merge author metadata (e.g. `metadata.kind`) with the system
            // `templateKey` stamp. The system provenance wins LAST and
            // unconditionally: the row's existing templateKey (or the incoming
            // `a.key`) always overrides any author-supplied `metadata.templateKey`.
            metadata: (() => {
              const stamps = existing.metadata as
                { templateKey?: string } | null | undefined;
              const systemTemplateKey = stamps?.templateKey ?? a.key;
              return a.metadata || systemTemplateKey
                ? {
                    ...(existing.metadata ?? {}),
                    ...a.metadata,
                    ...(systemTemplateKey
                      ? { templateKey: systemTemplateKey }
                      : {}),
                  }
                : undefined;
            })(),
          } as never);
          // An agent's change to an existing automation goes to review: the
          // row is untouched until a person approves it.
          const proposalId = (updated as { proposalId?: string } | undefined)
            ?.proposalId;
          // The first package that installed the row keeps it.
          if (
            installedByPackage &&
            (updated as { status?: string } | undefined)?.status !== "proposed"
          ) {
            await stampInstalledByPackage(existing.id, installedByPackage);
            await stampAsInstalled(existing.id);
            await gaveIt(a);
          }
          autos.push(
            (updated as { status?: string } | undefined)?.status === "proposed"
              ? {
                  name: a.name,
                  status: "proposed",
                  id: existing.id,
                  proposalId,
                }
              : { name: a.name, status: "updated", id: existing.id }
          );
          continue;
        }
        const r = await caller.create({
          workspaceId,
          name: a.name,
          description: a.description,
          triggerType: a.triggerType,
          triggerConfig: a.triggerConfig,
          flowDefinition: a.flowDefinition ?? { nodes: [], edges: [] },
          status: a.status,
          // Preserve author metadata (e.g. `metadata.kind`) alongside the
          // system `templateKey` stamp, last so it wins over the author's.
          metadata:
            a.metadata || a.key
              ? {
                  ...a.metadata,
                  ...(a.key ? { templateKey: a.key } : {}),
                }
              : undefined,
          agentUserId,
          source: "intelligence",
        } as never);
        const created = r as {
          id?: string | null;
          status?: string;
          proposalId?: string | null;
        };
        if (installedByPackage && created.status !== "proposed" && created.id) {
          await stampInstalledByPackage(created.id, installedByPackage);
          await stampAsInstalled(created.id);
          await gaveIt(a);
        }
        autos.push(
          created.status === "proposed"
            ? {
                name: a.name,
                status: "proposed",
                proposalId: created.proposalId ?? undefined,
              }
            : { name: a.name, status: "created", id: created.id ?? undefined }
        );
      } catch (e) {
        // The write failed, and the flow runs a verb of a capability this
        // apply could not install until the person sets it up: that is what
        // it waits on, not an error of its own.
        const blockedBy = flowVerbIds(a.flowDefinition)
          .map((verbId) => setupBlockedVerbs.get(verbId))
          .find((b) => b !== undefined);
        // Refused for a built-in tool the pod could not seed, and only then:
        // any other refusal keeps its own words.
        const message = (e as Error).message;
        const notReady = refusedOnlyForVerbs(message, noTool);
        autos.push(
          blockedBy
            ? {
                name: a.name,
                status: "error",
                message: `Waits on ${blockedBy.key}: ${blockedBy.message}`,
                needsSetup: true,
              }
            : {
                name: a.name,
                status: "error",
                message: notReady ? TOOLS_NOT_READY : message,
              }
        );
      }
    }
    // Per-item isolation: an automation that fails to apply is reported as
    // {status:"error"} in `autos` and does NOT abort the package's independent
    // downstream steps (playbooks/loops/links below). Removing the previous
    // throw here converges this door onto the partial-install-with-warnings
    // pattern used by createCapabilityFromDefinition and market.install.
    result.automations = autos;
    if (workspaceId && installedByPackage) {
      const { db } = await import("@synap/database");
      const landed = new Set(
        autos
          .filter((r) =>
            ["created", "updated", "kept"].includes(
              (r as { status: string }).status
            )
          )
          .map((r) => (r as { name: string }).name)
      );
      await addTemplateGiven(db, {
        workspaceId,
        packageSlug: installedByPackage,
        // One that failed or waits for an approval was not given yet.
        keys: body.automations
          .filter((a) => landed.has(a.name))
          .map((a) => templateItemKey.automation(a))
          .filter((k) => known.includes(k)),
        listed: allKnown,
      });
    }
  }

  // ── Schedules the template moved into a playbook ────────────────────────
  if (workspaceId && body._meta?.slug && body.playbooks?.length) {
    const packageSlug = body._meta.slug;
    const { readMovedSchedules, startsOnItsSchedule } =
      await import("./automations/moved-schedules.js");
    const { addTemplateGiven, db } = await import("@synap/database");
    const moved: unknown[] = [];
    const old = await readMovedSchedules({
      workspaceId,
      packageSlug,
      automations: body.automations,
      playbooks: body.playbooks,
    }).catch((e: unknown) => {
      moved.push({
        name: "Schedules moved into a playbook",
        status: "error",
        message: (e as Error).message,
      });
      return [];
    });
    const stop = async (m: (typeof old)[number]) => {
      // Never both off: the old one stops only once the new one is on.
      if (m.edited || !(await startsOnItsSchedule(m.playbookId))) return;
      const { automationsRouter } = await import("../routers/automations.js");
      const res = (await automationsRouter
        .createCaller(ctx as never)
        .update({ id: m.automationId, status: "paused" })) as {
        status?: string;
        proposalId?: string;
      };
      const proposed = res?.status === "proposed";
      if (!proposed)
        await addTemplateGiven(db, {
          workspaceId,
          packageSlug,
          keys: [m.key],
          listed: false,
        });
      moved.push({
        name: m.label,
        status: proposed ? "proposed" : "updated",
        ...(proposed ? { proposalId: res.proposalId } : {}),
      });
    };
    for (const m of old)
      await stop(m).catch((e: unknown) =>
        moved.push({
          name: m.label,
          status: "error",
          message: (e as Error).message,
        })
      );
    if (moved.length > 0) result.movedSchedules = moved;
  }

  // ── Loops ───────────────────────────────────────────────────────────────
  if (body.loops?.length) {
    const loops: unknown[] = [];
    for (const loop of body.loops) {
      try {
        const r = await createLoopFromDefinition(
          (loop.definition ?? {
            key: loop.templateKey,
          }) as unknown as Parameters<typeof createLoopFromDefinition>[0],
          loop.params ?? {},
          ctx,
          body._meta?.slug
        );
        loops.push({
          key: r.loopKey,
          status: r.proposals.length > 0 ? "proposed" : "created",
          created: r.created,
          ...(r.proposals.length > 0 ? { proposals: r.proposals } : {}),
        });
      } catch (e) {
        loops.push({
          key: loop.templateKey ?? "inline",
          status: "error",
          message: (e as Error).message,
        });
      }
    }
    // One that failed is named in the result; the rest of the update goes on.
    result.loops = loops;
  }

  // ── Cells (view renderers shipped by the package) ───────────────────────
  // A renderer IS a cell package declaring `viewTypes`; that chain was intact
  // for `market.install({kind:"cell"})` and dead for a WORKSPACE package's
  // inline `cells[]` — the schema stripped the field, so nothing ever reached
  // an applier. Installed workspace-scoped (this install owns them), through
  // the same door market.install uses.
  //
  // Per-item isolation, like capabilities/automations above: a bad cell is
  // reported as {status:"error"} and never aborts the independent steps below.
  // `defineCell` is an idempotent upsert on (typeKey, workspaceId), so a
  // re-apply converges instead of duplicating.
  if (body.cells?.length && workspaceId) {
    // NO `?? "inline"` FALLBACK. The typeKey is `cell:<packageSlug>:<key>`, and
    // `defineCell`'s idempotent upsert keys on it — so a package applied once
    // WITHOUT `_meta.slug` and once WITH it would mint TWO rows for the same
    // cell, which the upsert can never reconcile because the keys differ. That
    // silently defeats the convergence guarantee `installCellFromDefinition`
    // exists to provide. An un-namespaceable cell is an error, per item, using
    // the same isolation as every other step here.
    const packageSlug = body._meta?.slug;
    const cellResults: unknown[] = [];
    for (const cell of body.cells) {
      if (!packageSlug) {
        cellResults.push({
          key: cell.key ?? "inline",
          status: "error",
          message:
            "package cells require _meta.slug to namespace their typeKey; " +
            "applying without it would create a duplicate renderer row",
        });
        continue;
      }
      try {
        const r = await installCellFromDefinition({
          definition: cell,
          name: cell.name ?? cell.key ?? "Cell",
          packageSlug,
          cellKey: cell.key,
          workspaceId,
          // The same stamp the `market.install({kind:"cell"})` door writes, so
          // the two cell-install doors cannot report different versions for the
          // same row. Absent `_meta.version` ⇒ omitted ⇒ omit-is-silence in
          // `defineCell` (never clobbers a stamped version with a default).
          packageVersion: body._meta?.version,
          userId,
        });
        cellResults.push({
          key: cell.key,
          status: r.changeType,
          typeKey: r.typeKey,
        });
      } catch (e) {
        cellResults.push({
          key: cell.key ?? "inline",
          status: "error",
          message: (e as Error).message,
        });
      }
    }
    result.cells = cellResults;
  }

  // ── A playbook's own page ───────────────────────────────────────────────
  // After the cells it names. On a pass that carries no cells (an unchanged
  // space), the cell is the one already installed. Asked for a playbook that
  // declares no page too: an earlier version may have given it one.
  if (workspaceId && body._meta?.slug && body.playbooks?.length) {
    const { applyPlaybookPages } = await import("./playbooks/playbook-page.js");
    const rows = result.playbooks as Array<{ playbookId?: string }>;
    const pages = await applyPlaybookPages({
      playbooks: body.playbooks.map((p, i) => ({
        name: p.name,
        page: p.page,
        id: rows[i]?.playbookId,
      })),
      packageSlug: body._meta.slug,
      workspaceId,
      userId,
      agentUserId,
    });
    if (pages.length > 0) result.playbookPages = pages;
  }

  // ── Action placements (→ settings.actionPlacements) ─────────────────────
  // Runs AFTER playbooks/loops so playbook/automation refs resolve to rows this
  // apply created. Merged idempotently into the workspace settings JSONB (dedup
  // on profileSlug+surface+kind+ref) by a direct write — not the governed tRPC
  // settings caller, which would PROPOSE (not apply) an agent-driven settings
  // change and leave placements deferred. The merge is computed from the
  // stored list read under a row lock (`SELECT … FOR UPDATE`) and written
  // to the `actionPlacements` key ONLY (`jsonb_set`), in one transaction: no
  // lost update with a concurrent install, and no other settings key is
  // rewritten (it used to write the whole blob read before the merge).
  if (body.actionPlacements?.length && workspaceId) {
    try {
      const { resolved, deferred, leftOut } = await resolveActionPlacementRefs(
        body.actionPlacements,
        workspaceId,
        result,
        { packageSlug: body._meta?.slug, automations: body.automations }
      );
      if (leftOut.length > 0) result.buttons = leftOut;
      // A deferred placement reports `proposed` — the ONE rule that holds the
      // version stamp (`postWorkspaceLayersConverged`), so the space stays
      // drifted and the next apply places the action once its row exists.
      const deferredReport =
        deferred.length > 0 ? { status: "proposed" as const, deferred } : {};
      if (resolved.length > 0) {
        const { db, workspaces, eq, drizzleSql } =
          await import("@synap/database");
        const merged = await db.transaction(async (tx) => {
          const [ws] = await tx
            .select({ settings: workspaces.settings })
            .from(workspaces)
            .where(eq(workspaces.id, workspaceId))
            .for("update")
            .limit(1);
          const stored = (ws?.settings as WorkspaceSettings | null)
            ?.actionPlacements;
          const list = [
            ...(Array.isArray(stored) ? (stored as ActionPlacement[]) : []),
          ];
          const indexByKey = new Map(
            list.map((placement, index) => [placementKey(placement), index])
          );
          for (const p of resolved) {
            const key = placementKey(p);
            const existingIndex = indexByKey.get(key);
            if (existingIndex === undefined) {
              indexByKey.set(key, list.length);
              list.push(p);
            } else {
              // Reconcile is declarative: the latest template is
              // authoritative for applicability/confirmation/copy of its
              // stable action key.
              list[existingIndex] = p;
            }
          }
          await tx
            .update(workspaces)
            .set({
              settings: drizzleSql`jsonb_set(COALESCE(${workspaces.settings}, '{}'::jsonb), '{actionPlacements}', ${JSON.stringify(list)}::jsonb, true)`,
            })
            .where(eq(workspaces.id, workspaceId));
          return list;
        });
        result.actionPlacements = {
          status: "merged",
          count: resolved.length,
          total: merged.length,
          ...deferredReport,
        };
      } else {
        result.actionPlacements = {
          status: "skipped",
          count: 0,
          ...deferredReport,
        };
      }
    } catch (e) {
      result.actionPlacements = {
        name: "buttons",
        status: "error",
        message: (e as Error).message,
      };
    }
  }

  // ── Template rules (→ rule rows via the ONE rule door) ──────────────────
  // Each declared rule becomes a workspace-scoped rule through
  // `createRuleGoverned`, stamped `metadata.rule.seed` for the three-way
  // template reconcile; the brief records refs (`onboarding.rules`). Per-rule
  // outcomes are REPORTED, never thrown — a refused rule does not unmake the
  // install, and it must not read as installed either.
  if (body.rules?.length && workspaceId) {
    try {
      let templateSlug = body._meta?.slug;
      if (!templateSlug) {
        const { db, workspaces, eq } = await import("@synap/database");
        const [ws] = await db
          .select({ packageSlug: workspaces.packageSlug })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);
        templateSlug = ws?.packageSlug ?? undefined;
      }
      if (!templateSlug) {
        result.rules = {
          status: "skipped",
          message:
            "template rules need the package identity (_meta.slug) to be stamped — none was given",
        };
      } else {
        const { applyTemplateRules } =
          await import("./rules/template-rules.js");
        result.rules = await applyTemplateRules({
          workspaceId,
          userId,
          ...(agentUserId ? { agentUserId } : {}),
          templateSlug,
          rules: body.rules,
        });
      }
    } catch (e) {
      result.rules = { status: "error", message: (e as Error).message };
    }
  }

  // ── Template skills (→ LINKED to the space; refs in the brief) ───────────
  // A declared skill is not a row the pod creates — it is a pod-wide
  // `system/<pkg>/<stem>` skill the pod already seeds, and the space LINKS it
  // by naming it. The link is the brief's `onboarding.skills`, written through
  // the brief's compare-and-set door (see `services/skills/template-skills.ts`).
  // APPROVED ONLY: an unresolved or unapproved skill is REPORTED, never
  // written — a space is never told to use a skill the pod would refuse to
  // load, and a draft never reaches a model.
  if (body.skills?.length && workspaceId) {
    try {
      const { applyTemplateSkills } =
        await import("./skills/template-skills.js");
      result.skills = await applyTemplateSkills({
        workspaceId,
        userId,
        skills: body.skills,
      });
    } catch (e) {
      result.skills = { status: "error", message: (e as Error).message };
    }
  }

  // ── Template team roles (→ the pod's Roles list) ────────────────────────
  // Ready-made roles the template ships (design 0c7c93e2, "Templates"),
  // through the same door a person's role is made by. Pod-wide, installed
  // once whatever space the template lands in; a person's edit is never
  // overwritten (the update asks), a role is never removed, and a hidden
  // field that is not real is named in the result.
  if (body.teamRoles?.length) {
    const roleSlug = body._meta?.slug;
    try {
      if (!roleSlug) {
        result.teamRoles = {
          status: "skipped",
          message:
            "template roles need the package identity (_meta.slug) — none was given",
        };
      } else {
        const { applyTemplateTeamRoles } =
          await import("./template-team-roles.js");
        result.teamRoles = await applyTemplateTeamRoles({
          userId,
          ...(agentUserId ? { agentUserId } : {}),
          templateSlug: roleSlug,
          teamRoles: body.teamRoles,
        });
      }
    } catch (e) {
      result.teamRoles = { status: "error", message: (e as Error).message };
    }
  }

  // ── Project link (INDEX + seed entities) ────────────────────────────────
  // Stamp `project --uses--> workspace` FIRST, even when the template installs
  // CLEAN (zero seed entities). Entity filing is a separate axis
  // (`belongs_to_project`); the uses-edge is the INDEX of which domains this
  // engagement runs through. A receipt of `not_linked` because entities === 0
  // was a lie — the project exists, the workspace exists, they just have no
  // seed rows yet.
  if (body.projectId && workspaceId) {
    try {
      const { db, entities, eq, linkEntityToProject } =
        await import("@synap/database");
      const uses = await linkProjectToWorkspace(db, {
        projectId: body.projectId,
        workspaceId,
        userId,
      });
      const spaceRows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(eq(entities.workspaceId, workspaceId));
      // THE FILING RULE (app-permission plan 8189ae7c, W1): filing a record
      // into a project needs a write on it where it lives now; a project
      // write never covers the edge. The `uses` door refused an app
      // (`app_grant`): honour it and file nothing. Under any other key's
      // grant, only the records it may write where they are now
      // (`existingEntitiesGrantMayFile`). A person (no grant) files them all.
      const { existingEntitiesGrantMayFile } =
        await import("./projects/file-entities.js");
      const fileable =
        !uses.linked && uses.reason === "app_grant"
          ? new Set<string>()
          : new Set(
              await existingEntitiesGrantMayFile(spaceRows.map((r) => r.id))
            );
      const rows = spaceRows.filter((r) => fileable.has(r.id));
      const withheld = spaceRows.length - rows.length;
      // Count what the DOOR actually did, never the loop iterations.
      // `linkEntityToProject` can REFUSE (`{linked:false}`) when the project is
      // gone or invisible — it stopped writing ghost edges. Incrementing
      // unconditionally turned that refusal into a report of `status:"linked",
      // entities: N` for zero writes: a ghost EDGE replaced by a ghost REPORT,
      // which is worse because it is asserted rather than merely absent.
      let linked = 0;
      let refused = 0;
      for (const row of rows) {
        const link = await linkEntityToProject(db, {
          entityId: row.id,
          projectId: body.projectId,
          userId,
          workspaceId,
        });
        if (link.linked) linked++;
        else refused++;
      }
      // The INDEX landing is enough for `linked`. "Project not visible" only
      // when the uses-edge could not be written (project missing) AND no
      // entity was filed — `linkEntityToProject` refused or there was nothing
      // to file.
      result.projectLink =
        uses.linked || linked > 0
          ? {
              status: "linked",
              projectId: body.projectId,
              entities: linked,
              ...(refused > 0 ? { refused } : {}),
              ...(withheld > 0 ? { withheldByGrant: withheld } : {}),
            }
          : {
              status: "not_linked",
              projectId: body.projectId,
              entities: 0,
              refused,
              message:
                !uses.linked && uses.reason === "workspace_not_found"
                  ? `Workspace ${workspaceId} does not exist — the project was not indexed to it.`
                  : !uses.linked && uses.reason === "app_grant"
                    ? `An app cannot add a space to a project: the person files project ${body.projectId} into this space.`
                    : `Project ${body.projectId} is not visible or no longer exists — ` +
                      `no entity was filed into it.`,
            };
    } catch (e) {
      result.projectLink = { status: "error", message: (e as Error).message };
    }
  }

  return result;
}
