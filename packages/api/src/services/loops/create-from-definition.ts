/**
 * Loop-Template Applier — "config descriptor → instantiates an autonomy loop".
 *
 * The proactive/autonomous counterpart to `createCapabilityFromDefinition`
 * (which instantiates {vault · tools · skills}). Given a `LoopDefinition` + a
 * `params` map it:
 *   1. interpolates every `{{paramName}}` placeholder (the SAME shared
 *      `interpolateDeep` the capability applier uses — no copy),
 *   2. creates each playbook via the GOVERNED `playbooksRouter.create` caller,
 *      a `cron` trigger folded into its schedule activators first
 *      (`cron-triggers.ts`). Captures `playbookIdByRef`,
 *   3. resolves each playbook's `grants` (template-local capability refs) into
 *      `playbook --grants--> {tool|skill|command}` link edges — reusing the SAME
 *      `createLinks` service the workspace materializer uses,
 *   4. creates each `event` / `manual` trigger via the GOVERNED
 *      `automationsRouter.create` caller — a trigger → single `playbook_run`
 *      flow node, its `playbookRef` resolved to the id from step 2.
 *
 * ZERO duplicated insert/business logic — every playbook & automation flows
 * through the existing governed router callers, so governance
 * (checkPermissionOrPropose), audit, and side-effects are identical to the
 * Phase-1 routes. When governance defers a create, the proposal id is surfaced.
 *
 * This is the ONE loop-materialization primitive — shared by the standalone
 * Hub-REST door AND the workspace `createFromDefinition` path.
 *
 * Design doc: team/platform/playbooks-capability-substrate.mdx
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import {
  recordTemplateGiven,
  templateItemKey,
  type FlowDefinition,
} from "@synap/database";
import type { LoopDefinition } from "@synap/playbooks";
import { resolveComposedPlaybooks } from "@synap/playbooks";

import { playbooksRouter } from "../../routers/playbooks.js";
import { automationsRouter } from "../../routers/automations.js";
import { createLinks } from "../links/links-service.js";
import { isPackagesPlaybook } from "../playbooks/template-playbook-names.js";
import { playbookRunNodeLabel } from "@synap-core/types/automations";
import { interpolateDeep } from "../_shared/interpolate.js";
import { cronTriggerRefusal, withScheduleActivators } from "./cron-triggers.js";
import type { Context } from "../../types/context.js";
import type { PlaybookStageInput } from "../../schemas/playbook-stage.js";
import type { PlaybookDefinition } from "../../schemas/playbook-definition.js";

type PlaybookCreateCriteria = PlaybookDefinition["criteria"];

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── templateKey → JSON loader (mirror loadCapabilityTemplate) ─────────────────

/** Candidate roots for the seed-template directory (dev + built + env). */
function templateDirCandidates(): string[] {
  const dirs: string[] = [];
  if (process.env.LOOP_TEMPLATES_DIR) {
    dirs.push(process.env.LOOP_TEMPLATES_DIR);
  }
  // From packages/api/src/services/loops → synap-backend/templates/loops
  dirs.push(path.resolve(__dirname, "../../../../../templates/loops"));
  // Built layout: packages/api/dist/services/loops → same backend root.
  dirs.push(path.resolve(__dirname, "../../../../templates/loops"));
  // cwd fallbacks (backend root or packages/api).
  dirs.push(path.resolve(process.cwd(), "templates/loops"));
  dirs.push(path.resolve(process.cwd(), "../../templates/loops"));
  return dirs;
}

/** Load a `LoopDefinition` by templateKey from the seed-template dir. */
export function loadLoopTemplate(templateKey: string): LoopDefinition {
  const fileName = `${templateKey}.loop.json`;
  for (const dir of templateDirCandidates()) {
    const filePath = path.join(dir, fileName);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf-8");
      return JSON.parse(raw) as LoopDefinition;
    }
  }
  throw new Error(`Loop template not found: ${templateKey}`);
}

// ── Result shape ──────────────────────────────────────────────────────────────

export interface CreateLoopResult {
  loopKey: string;
  created: {
    playbooks: {
      ref: string;
      status: "created" | "proposed" | "reused" | "skipped";
      playbookId: string | null;
      proposalId: string | null;
      /** Why a "skipped" entry was skipped. Absent otherwise. */
      reason?: string;
    }[];
    triggers: {
      name: string;
      status: "created" | "proposed" | "skipped" | "folded";
      automationId: string | null;
      proposalId: string | null;
      reason?: string;
    }[];
  };
  proposals: string[];
}

// ── The applier ───────────────────────────────────────────────────────────────

/**
 * Template installation is an operator configuration write unless a real
 * agent identity is present. Keeping this decision explicit prevents a caller
 * context from accidentally turning a synchronous workspace install into a
 * pending AI proposal.
 */
export function resolveLoopApplySource(
  agentUserId: string | null | undefined
): "agent" | "user" {
  return agentUserId ? "agent" : "user";
}

async function readGiven(
  workspaceId: string,
  packageSlug: string
): Promise<Record<string, string> | undefined> {
  const { db, eq, workspaces } = await import("@synap/database");
  const [ws] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return ws?.settings?.templateGiven?.[packageSlug]?.given;
}

const NAME_TAKEN =
  "you already have a playbook of this name: it is left as it is";

/**
 * Apply a `LoopDefinition` (or a templateKey-loaded one), instantiating its
 * {playbooks · triggers} for the acting user/workspace in `ctx`.
 */
export async function createLoopFromDefinition(
  rawDef: LoopDefinition,
  params: Record<string, unknown>,
  ctx: Context,
  /** The package this loop comes with: a playbook it installed is known too. */
  packageSlug?: string
): Promise<CreateLoopResult> {
  const userId = ctx.userId;
  if (!userId) throw new Error("createLoopFromDefinition: missing userId");
  const workspaceId = ctx.workspaceId ?? null;

  // Interpolate the whole definition up front so every downstream value
  // (goalTemplate, names, schedule cron, trigger cron/event, params) has params
  // substituted. The template-local `ref` / `playbookRef` handles are plain
  // identifiers (no `{{}}`) and survive unchanged. The definition's own
  // `name`/`key` are exposed as implicit params (explicit params win).
  const effectiveParams: Record<string, unknown> = {
    name: rawDef.name,
    key: rawDef.key,
    ...params,
  };
  // Seed declared defaults so a caller that omits an optional param with a
  // `default` still gets it (mirrors the capability applier). Without this a
  // template's `{{cron}}` with default "0 8 * * *" would interpolate to "".
  // Explicit params (already spread above) win.
  for (const p of rawDef.params ?? []) {
    if (p.default !== undefined && !(p.name in params)) {
      effectiveParams[p.name] = p.default;
    }
  }
  const def = interpolateDeep(rawDef, effectiveParams);

  // Acting provenance — an explicit agent install remains AI-sourced and goes
  // through its proposal policy. A human owner/admin applying a workspace
  // template is configuration, not an AI action: it has already passed the
  // owning workspace's RBAC gate, and must materialize synchronously so later
  // template layers can resolve its playbooks by id. Labeling this branch as
  // "intelligence" makes playbook.create proposal-gated, leaving no row for
  // action placements to resolve during reconciliation.
  const agentUserId = ctx.agentUserId ?? undefined;
  const source = resolveLoopApplySource(agentUserId);

  const proposals: string[] = [];

  // 1. Playbooks — through the GOVERNED playbooksRouter caller. Its schedule
  //    activators (a cron trigger's among them) compile in `create`.
  const playbooksCaller = playbooksRouter.createCaller(ctx as never);
  const playbookIdByRef = new Map<string, string>();
  const createdPlaybooks: CreateLoopResult["created"]["playbooks"] = [];
  // Composition (base + overlay): flatten any `extends` overlay onto its base
  // (from def.basePlaybooks) BEFORE materialization. Bases are abstract and
  // never created; the applier only ever sees flat, concrete playbook defs.
  const concretePlaybooks = resolveComposedPlaybooks(def).map((pb) =>
    withScheduleActivators(pb, def.triggers ?? [])
  );
  for (const pb of concretePlaybooks) {
    // Reuse-by-(workspaceId, name) BEFORE create — same dedup the graph-playbook
    // applier uses (package-apply-post-workspace). Without it every repeat door
    // (reconcileFromDefinition fires on each template version bump) would insert
    // a duplicate playbook row and compile its schedule activators twice — a
    // scheduled playbook would fire N times after N reconciles.
    // Reuse still re-wires grants idempotently (createLinks is onConflict-safe).
    if (workspaceId) {
      const {
        db,
        and,
        eq,
        ne,
        asc,
        drizzleSql,
        playbooks: playbooksTable,
      } = await import("@synap/database");
      // Match playbooks_workspace_name_active_uq (0227): case-insensitive name,
      // non-archived only, oldest-wins. Peek closes the common case; create's
      // 23505 recovery closes the concurrent race.
      const [existing] = await db
        .select({ id: playbooksTable.id, metadata: playbooksTable.metadata })
        .from(playbooksTable)
        .where(
          and(
            drizzleSql`lower(${playbooksTable.name}) = lower(${pb.name})`,
            eq(playbooksTable.workspaceId, workspaceId),
            ne(playbooksTable.status, "archived")
          )
        )
        .orderBy(asc(playbooksTable.createdAt), asc(playbooksTable.id))
        .limit(1);
      const known =
        existing &&
        ((existing.metadata as { loopKey?: unknown } | null)?.loopKey ===
          def.key ||
          (packageSlug && isPackagesPlaybook(existing, packageSlug)));
      if (existing && !known) {
        // Not this loop's: left as it is, and nothing here starts it.
        createdPlaybooks.push({
          ref: pb.ref,
          status: "skipped",
          playbookId: null,
          proposalId: null,
          reason: NAME_TAKEN,
        });
        continue;
      }
      if (existing) {
        playbookIdByRef.set(pb.ref, existing.id);
        createdPlaybooks.push({
          ref: pb.ref,
          status: "reused",
          playbookId: existing.id,
          proposalId: null,
        });
        if (pb.grants && pb.grants.length > 0) {
          await createLinks(
            pb.grants.map((g) => ({
              workspaceId,
              fromType: "playbook" as const,
              fromId: existing.id,
              toType: g.kind as "tool" | "skill" | "command",
              toId: g.id,
              linkType: "grants" as const,
              metadata: {},
            }))
          );
        }
        continue;
      }
    }
    // PER-ITEM, never the whole install. `playbooks.create` refuses an
    // AI-initiated name that overlaps an existing playbook, and this applier
    // runs with `source: "intelligence"` — so before this catch, ONE refused
    // playbook threw a CONFLICT out of the loop and aborted the entire loop
    // install, discarding every playbook and trigger after it. Degrade the way
    // `package-apply-post-workspace.ts` does: record the item and carry on.
    let result: Awaited<ReturnType<typeof playbooksCaller.create>>;
    try {
      result = await playbooksCaller.create({
        name: pb.name,
        description: pb.description,
        goalTemplate: pb.goalTemplate,
        params: pb.params,
        inputStrategy: pb.inputStrategy,
        channelSpec: pb.channelSpec,
        expectedOutputs: pb.expectedOutputs,
        // `LoopPlaybookDef.stages` is the package's deliberately-loose jsonb
        // shape; `playbooks.create` validates it with `playbookStagesSchema`.
        stages: pb.stages as PlaybookStageInput[] | undefined,
        // `session` (default) | `project` — see `createInputSchema.scope`. Read
        // off the def locally because `LoopPlaybookDef` (@synap/playbooks, a
        // frozen contract package) has no `scope` field yet; absent → undefined →
        // `playbooks.create` reads it as `session`, i.e. no behaviour change.
        scope: (pb as { scope?: "session" | "project" }).scope,
        // Same off-contract read as `scope`: the ONE playbook definition schema
        // (schemas/playbook-definition.ts) carries `criteria` + `metadata`, and a
        // door that validated them must not drop them here.
        criteria: (pb as { criteria?: PlaybookCreateCriteria }).criteria,
        // `loopKey`: how a later apply knows this playbook for the loop's.
        metadata: {
          ...(pb as { metadata?: Record<string, unknown> }).metadata,
          loopKey: def.key,
        },
        subjectProfile: pb.subjectProfile,
        schedule: pb.schedule,
        executor: pb.executor ?? "is-agent",
        // The ONE tools list (0419, `LoopPlaybookDef.tools`) and its deprecated
        // input: `playbooks.create` folds them and refuses a stage list outside
        // the playbook's. Dropping them gave every loop playbook its floor only.
        ...(pb.tools !== undefined ? { tools: pb.tools } : {}),
        ...((pb as { requiredIntents?: string[] }).requiredIntents !== undefined
          ? {
              requiredIntents: (pb as { requiredIntents?: string[] })
                .requiredIntents,
            }
          : {}),
        agentUserId,
        source,
      });
    } catch (err) {
      createdPlaybooks.push({
        ref: pb.ref,
        status: "skipped",
        playbookId: null,
        proposalId: null,
        reason: err instanceof Error ? err.message : "create failed",
      });
      continue;
    }

    const playbookId = result.playbook?.id ?? null;
    if (playbookId) playbookIdByRef.set(pb.ref, playbookId);
    if (result.proposalId) proposals.push(result.proposalId);
    createdPlaybooks.push({
      ref: pb.ref,
      status: result.status === "created" ? "created" : "proposed",
      playbookId,
      proposalId: result.proposalId,
    });

    // Resolve grants → `playbook --grants--> {tool|skill|command}` links. Only
    // when the playbook was actually created (a proposed playbook has no id).
    if (playbookId && pb.grants && pb.grants.length > 0) {
      await createLinks(
        pb.grants.map((g) => ({
          workspaceId,
          fromType: "playbook" as const,
          fromId: playbookId,
          toType: g.kind as "tool" | "skill" | "command",
          toId: g.id,
          linkType: "grants" as const,
          metadata: {},
        }))
      );
    }
  }

  // 2. Triggers — through the GOVERNED automationsRouter caller. Each trigger is
  //    a trigger → single `playbook_run` node. Resolve playbookRef → id.
  const automationsCaller = automationsRouter.createCaller(ctx as never);
  const createdTriggers: CreateLoopResult["created"]["triggers"] = [];
  // An automation the loop made and that is not there: the person deleted it.
  // On a loop older than the record nobody can tell, so it is left out too.
  const loopKeyOf = (name: string) =>
    templateItemKey.loopTrigger(def.key, name);
  const given =
    workspaceId && packageSlug
      ? await readGiven(workspaceId, packageSlug)
      : undefined;
  const recorded = Object.keys(given ?? {}).some((k) =>
    k.startsWith(loopKeyOf(""))
  );
  const theirs = new Set<string>();
  const deletedByPerson = async (trig: {
    name: string;
    playbookRef: string;
  }): Promise<boolean> => {
    if (!workspaceId || !packageSlug) return false;
    const reused =
      createdPlaybooks.find((p) => p.ref === trig.playbookRef)?.status ===
      "reused";
    if (recorded ? !(loopKeyOf(trig.name) in (given ?? {})) : !reused)
      return false;
    const { db, and, eq, ne, drizzleSql, automations } =
      await import("@synap/database");
    const [row] = await db
      .select({ id: automations.id })
      .from(automations)
      .where(
        and(
          eq(automations.workspaceId, workspaceId),
          drizzleSql`lower(${automations.name}) = lower(${trig.name})`,
          // The app's delete archives: the row stays, and is not there.
          ne(automations.status, "archived")
        )
      )
      .limit(1);
    return !row;
  };
  for (const trig of def.triggers ?? []) {
    if (trig.trigger.type === "cron") {
      const pbStatus = createdPlaybooks.find(
        (p) => p.ref === trig.playbookRef
      )?.status;
      const refusal =
        cronTriggerRefusal(trig) ??
        (pbStatus === "reused"
          ? "its playbook already exists: its existing schedule (activator or automation) stands"
          : pbStatus === "created" || pbStatus === "proposed"
            ? null
            : (createdPlaybooks.find((p) => p.ref === trig.playbookRef)
                ?.reason ?? "its playbook was not created"));
      createdTriggers.push({
        name: trig.name,
        status: refusal ? "skipped" : "folded",
        automationId: null,
        proposalId: null,
        ...(refusal ? { reason: refusal } : {}),
      });
      continue;
    }
    const playbookId = playbookIdByRef.get(trig.playbookRef);
    if (!playbookId) {
      createdTriggers.push({
        name: trig.name,
        status: "skipped",
        automationId: null,
        proposalId: null,
        reason:
          createdPlaybooks.find((p) => p.ref === trig.playbookRef)?.reason ??
          "its playbook was proposed or not created: an automation needs its id",
      });
      continue;
    }

    if (await deletedByPerson(trig)) {
      theirs.add(trig.name);
      createdTriggers.push({
        name: trig.name,
        status: "skipped",
        automationId: null,
        proposalId: null,
        reason: recorded
          ? "you deleted this automation: it stays deleted"
          : "this automation is not in the space: left out, as you may have deleted it",
      });
      continue;
    }

    const flowDefinition: FlowDefinition = {
      nodes: [
        {
          id: "playbook-run",
          type: "playbook_run",
          position: { x: 0, y: 0 },
          data: {
            label: playbookRunNodeLabel(trig.playbookRef),
            playbookId,
            playbookName: trig.playbookRef,
            paramsMapping: trig.params
              ? Object.fromEntries(
                  Object.entries(trig.params).map(([k, v]) => [k, String(v)])
                )
              : undefined,
          },
        },
      ],
      edges: [],
    };

    const triggerType = trig.trigger.type;
    const triggerConfig =
      triggerType === "event"
        ? { eventPattern: trig.trigger.eventType ?? "" }
        : {};

    const result = await automationsCaller.create({
      workspaceId,
      name: trig.name,
      description: trig.description,
      triggerType,
      triggerConfig,
      flowDefinition: flowDefinition as unknown as {
        nodes: Record<string, unknown>[];
        edges: Record<string, unknown>[];
      },
      status: "active",
      metadata: { createdVia: "template", playbookId },
      agentUserId,
      source,
    });

    if (result.proposalId) proposals.push(result.proposalId);
    createdTriggers.push({
      name: trig.name,
      status: result.status === "created" ? "created" : "proposed",
      automationId: result.id,
      proposalId: result.proposalId,
    });
  }

  // One left out is listed too: it is theirs to bring back, not the next
  // update's.
  const listed = createdTriggers.filter(
    (t) => t.status === "created" || theirs.has(t.name)
  );
  if (workspaceId && packageSlug && listed.length > 0) {
    const { db } = await import("@synap/database");
    await recordTemplateGiven(db, {
      workspaceId,
      packageSlug,
      seen: {
        held: Object.fromEntries(listed.map((t) => [loopKeyOf(t.name), ""])),
        added: {},
        left: {},
        views: [],
      },
    });
  }

  return {
    loopKey: def.key,
    created: { playbooks: createdPlaybooks, triggers: createdTriggers },
    proposals,
  };
}
