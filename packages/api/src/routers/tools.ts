/**
 * Tools router — CRUD for the capability substrate's `tools` (integrations +
 * vault-backed credentials). Tools are CONFIG; pod-wide by default (null
 * workspaceId). The session room / Capabilities settings consume this.
 *
 * `get` also returns the skills that `require` this tool (the links graph),
 * so a tool detail page can show "the skills that use it".
 */
import { doorMeta } from "../access/door-rule.js";
import { proofCheckedByApproval } from "../utils/presence-input.js";
import { presenceProofSchema } from "@synap-core/types/presence";
import { toolAuthBindingSchema } from "@synap-core/types/capability-manifest";
import {
  toolMethodRowSpecSchema,
  writeToolMethodRows,
} from "../services/capabilities/tool-methods.js";
import { assertPresenceForRequest } from "../services/presence/gate.js";
import { z } from "zod";
import { router, protectedProcedure } from "../trpc.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  or,
  isNull,
  isNotNull,
  inArray,
  desc,
  ownerAndActor,
  getActingAgentUserId,
} from "@synap/database";
import {
  tools,
  skills,
  links,
  secrets,
  secretUsages,
} from "@synap/database/schema";
import type { Tool } from "@synap/database/schema";
import { assertMayNameKeys } from "../services/vault/may-name-key.js";
import { requireUserId } from "../utils/user-scoped.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import {
  toolNotMethodRowWhere,
  toolNotRetiredWhere,
} from "../services/tools/visibility.js";
import { toolCapabilityForReader } from "../services/tools/tool-capability.js";
import {
  changedWebhookTrust,
  withoutWebhookToken,
  withStoredWebhookTokens,
} from "../services/tools/webhook-token.js";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { auditLog } from "../utils/audit-log.js";
import { getLinksFor } from "../services/links/links-service.js";
import { toolsUsingSecret } from "../services/tools/credential-request-words.js";
import { execFieldsChanged } from "../services/capabilities/skill-exec-fields.js";
import { getWorkspaceRole, requirePodAdmin } from "../utils/workspace-role.js";
import { refuseAgentApprover } from "../services/capabilities/set-skill-approved.js";
import {
  refuseFormRow,
  setToolApproved,
} from "../services/capabilities/set-tool-approved.js";
import {
  assertMayPutKeysOnTool,
  standingMark,
  targetWriter,
  vouchedByWriter,
} from "../services/capabilities/shared-key-target.js";
import { lockTools } from "../services/tools/lock-tools.js";
import {
  toolForReader,
  waitsForAdmin,
  waitsWithoutSwitch,
} from "../services/capabilities/shared-key-waits.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { provisionInboundWebhook } from "../services/webhooks/provision-inbound-webhook.js";
import { inboundWebhookProviderForTool } from "../services/webhooks/inbound-webhook-providers.js";
import {
  assertMayChangeWebhookTrust,
  assertWebhookNames,
  webhookStanding,
} from "../services/webhooks/webhook-acts-for.js";

const TOOL_KINDS = [
  "builtin",
  "api",
  "mcp",
  "provider",
  "external",
  "script",
] as const;
const EXECUTORS = ["is-agent", "external-agent", "hybrid"] as const;

/**
 * Resolve a tool's owning capability id via its `member_of` edge
 * (`tool --member_of--> capability`; `to_id` is the capability uuid, stored as
 * text). Returns null when the tool is not part of any capability. Since W3 the
 * capability id is the home key for a tool's dynamic connections on `secrets`.
 */
async function resolveToolCapabilityId(toolId: string): Promise<string | null> {
  const [edge] = await db
    .select({ capabilityId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.fromId, toolId),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability")
      )
    )
    .limit(1);
  return edge?.capabilityId ?? null;
}

export const toolsRouter = router({
  /** Tools visible to the caller: pod-wide (null ws) + the given workspace. */
  list: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().optional(),
          limit: z.number().min(1).max(200).default(100),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const ws = input?.workspaceId;
      // AND the workspace lens with the user-visible floor so a non-member
      // passing another workspace's id sees only pod-wide + their own rows.
      const lens = ws
        ? or(isNull(tools.workspaceId), eq(tools.workspaceId, ws))
        : isNull(tools.workspaceId);
      // Retired rows drop out of this enumeration too — every consumer is a
      // DISCOVERY surface (the skill-editor tool picker, the capabilities
      // grid, the atlas graph, slash-command sources), so a retired duplicate
      // showing here is the same ghost the registry filter removes. `.get` by
      // id stays UNFILTERED so a retired tool remains inspectable/fixable.
      const rows = await db
        .select()
        .from(tools)
        .where(
          and(
            lens,
            userVisibleWhere(tools.workspaceId, userId),
            toolNotRetiredWhere(),
            // A way to connect of a tool (0491) is part of its anchor, never
            // its own tool in the list.
            toolNotMethodRowWhere()
          )
        )
        .orderBy(desc(tools.createdAt))
        .limit(input?.limit ?? 100);
      return (rows as Tool[]).map((t) => toolForReader(t));
    }),

  /**
   * A tool + the skills that `require` it (for the tool detail page), and the
   * capability it belongs to when the reader can see that capability (null
   * otherwise): its own page is where the tool is turned on and seen running
   * (pod admin's `/open/tool/:id` opens it). `webhook`: who connected its
   * incoming webhook and whether what it receives is held; never its address.
   * `waitsWithoutSwitch`: its shared key waits, and it is in no capability.
   */
  get: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      // Fold the user-visible floor into the lookup so a non-member can never
      // read another workspace's tool (pod-wide null-ws tools stay visible).
      const tool = await db.query.tools.findFirst({
        where: and(
          eq(tools.id, input.id),
          userVisibleWhere(tools.workspaceId, userId)
        ),
      });
      if (!tool)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Tool ${input.id} not found`,
        });

      const edges = await getLinksFor(ctx.userId, "tool", input.id);
      const skillIds = edges
        .filter((e) => e.linkType === "requires" && e.fromType === "skill")
        .map((e) => e.fromId);
      const requiredBy = skillIds.length
        ? await db.select().from(skills).where(inArray(skills.id, skillIds))
        : [];
      return {
        tool: toolForReader(tool as Tool),
        skills: requiredBy,
        capabilityId: await toolCapabilityForReader(userId, input.id),
        webhook: await webhookStanding(userId, tool),
        waitsWithoutSwitch: await waitsWithoutSwitch(tool),
      };
    }),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).max(255),
        kind: z.enum(TOOL_KINDS),
        description: z.string().optional(),
        inputSchema: z.record(z.string(), z.unknown()).optional(),
        credentialRef: z.string().optional(),
        /**
         * Whose credential the tool runs with (a capability tool's declared
         * `authBinding`). Omitted = "static", the column default.
         */
        authBinding: toolAuthBindingSchema.optional(),
        /**
         * Several ways to connect (a capability tool's `methods[]`, design
         * 26e884d9): this row becomes the ANCHOR (no credential of its own)
         * and one row per method is written beside it, in the same
         * transaction or, when proposed, at the approval
         * (`services/capabilities/tool-methods.ts`).
         */
        methods: z.array(toolMethodRowSpecSchema).min(1).optional(),
        executor: z.enum(EXECUTORS).default("is-agent"),
        config: z.record(z.string(), z.unknown()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        /** Omit (null) for pod-wide. */
        workspaceId: z.string().uuid().optional(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input: sent }) => {
      const userId = requireUserId(ctx.userId);
      refuseFormRow(sent.metadata);
      // A webhook address is `provisionWebhook`'s to make, never a new row's.
      const input = withoutWebhookToken(sent);
      // It brings things in for whoever this tool will belong to.
      const trust = changedWebhookTrust(input.metadata ?? {}, {});
      if (trust.length > 0) {
        const { ownerId } = await ownerAndActor(db, userId, input.agentUserId);
        await assertWebhookNames(
          { createdBy: ownerId, workspaceId: input.workspaceId ?? null },
          trust
        );
      }
      if (input.methods && (input.credentialRef || input.authBinding))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A tool with methods holds no credential of its own: each method carries its credentialRef and authBinding. Remove credentialRef and authBinding, or remove methods.",
        });
      await assertMayNameKeys(
        [
          input.credentialRef,
          ...(input.methods ?? []).map((m) => m.credentialRef),
        ],
        {
          userId,
          workspaceId: input.workspaceId,
          what: `Tool "${input.name}"`,
        }
      );
      // An agent named by the caller is one they may name, or the call stops.
      if (
        input.agentUserId &&
        input.agentUserId !== (getActingAgentUserId() ?? ctx.agentUserId)
      ) {
        const { namedAgentRefusal } =
          await import("./hub-protocol/rest/_shared.js");
        const refusal = await namedAgentRefusal(input.agentUserId, userId, {
          podsOwn: false,
        });
        if (refusal)
          throw new TRPCError({ code: "FORBIDDEN", message: refusal });
      }
      const by = await targetWriter(
        userId,
        input.agentUserId ?? ctx.agentUserId
      );
      await assertMayPutKeysOnTool({
        userId,
        by,
        refs: [
          input.credentialRef,
          ...(input.methods ?? []).map((m) => m.credentialRef),
        ],
        workspaceId: input.workspaceId ?? null,
      });
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId: input.agentUserId,
        workspaceId: input.workspaceId,
        subjectType: "tool",
        action: "create",
        source: input.source,
        reasoning: input.reasoning,
        // Widened (mirrors skills.create): carry the FULL resolved insert shape
        // so the `tool/create` approve-executor can MATERIALIZE a real tool.
        // Storing only {name, kind} meant an approved tool proposal flipped
        // APPROVED via the `*/*` catch-all with nothing ever inserted — the
        // request was unrecoverable and reported as success. Only the PROPOSED
        // row's stored data widens; the granted-path insert below is untouched.
        data: {
          name: input.name,
          kind: input.kind,
          description: input.description ?? null,
          inputSchema: input.inputSchema ?? {},
          credentialRef: input.credentialRef ?? null,
          authBinding: input.authBinding ?? "static",
          executor: input.executor,
          config: input.config ?? {},
          metadata: input.metadata ?? {},
          workspaceId: input.workspaceId ?? null,
          ...(input.methods ? { methods: input.methods } : {}),
        },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return {
          tool: null as Tool | null,
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };

      const owner = await ownerAndActor(db, userId, input.agentUserId);
      // With methods the anchor and its method rows land together (one
      // transaction); a plain tool is the one insert it always was.
      const methods = input.methods;
      const insertTool = async (database: typeof db) => {
        const [row] = await database
          .insert(tools)
          .values({
            workspaceId: input.workspaceId ?? null,
            createdBy: owner.ownerId,
            agentUserId: owner.agentUserId,
            name: input.name,
            description: input.description,
            kind: input.kind,
            inputSchema: input.inputSchema ?? {},
            credentialRef: input.credentialRef,
            ...(input.authBinding ? { authBinding: input.authBinding } : {}),
            executor: input.executor,
            config: input.config ?? {},
            metadata: input.metadata ?? {},
            targetVouchedBy: vouchedByWriter(by, {
              credentialRef: input.credentialRef ?? null,
              config: input.config,
              executor: input.executor,
              kind: input.kind,
            }),
          })
          .returning();
        return row!;
      };
      // The row (and its method rows) and its fact commit together
      // (durable events W-d2).
      const { tool, owed } = await db.transaction(async (tx) => {
        const row = await insertTool(tx as unknown as typeof db);
        if (methods) await writeToolMethodRows(tx, row, methods, by);
        const owedFact = await oweEvent(tx, {
          subjectType: "tool",
          action: "create",
          subjectId: row.id,
          userId,
          workspaceId: input.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
        return { tool: row, owed: owedFact };
      });
      await dispatchOwed(owed);
      return {
        tool: toolForReader(tool as Tool),
        status: "created" as const,
        proposalId: null as string | null,
      };
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().min(1).max(255).optional(),
        description: z.string().optional(),
        credentialRef: z.string().optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        executor: z.enum(EXECUTORS).optional(),
        kind: z.enum(TOOL_KINDS).optional(),
        inputSchema: z.record(z.string(), z.unknown()).optional(),
        status: z.enum(["active", "inactive", "error"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const existing = await db.query.tools.findFirst({
        where: eq(tools.id, input.id),
      });
      if (!existing)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Tool ${input.id} not found`,
        });
      refuseFormRow(existing.metadata);
      refuseFormRow(input.metadata);
      // Pod-wide (null-workspace) tools have no RBAC layer inside
      // checkPermissionOrPropose (it grants when workspaceId is falsy), so gate
      // the privileged pod-level case explicitly — mirrors setApproved /
      // setAuthBinding / delete. Without this any user could re-point a pod-wide
      // tool's name/description/config.
      if (!existing.workspaceId) await requirePodAdmin(userId);

      if (
        input.credentialRef !== undefined &&
        input.credentialRef !== existing.credentialRef
      )
        await assertMayNameKeys([input.credentialRef], {
          userId,
          workspaceId: existing.workspaceId,
          what: `Tool "${existing.name}"`,
        });

      // Distinguish an EXECUTION-changing update (credentialRef/config/executor/
      // kind/inputSchema — can re-point what the tool RUNS, i.e. a new egress
      // ability) from a benign CONFIG-only update (metadata/status/name/desc).
      const RE_APPROVAL_FIELDS = [
        "credentialRef",
        "config",
        "executor",
        "kind",
        "inputSchema",
      ] as const;
      // VALUE, not PRESENCE. `CapabilitiesSurface`'s tool editor is a
      // full-object form save: it re-sends `credentialRef` (hydrated from the
      // row) on every save, so a presence test made a NAME-ONLY edit look
      // egress-changing — it proposal-gated a benign rename and reset
      // `approved`. Widening the CONFIG-ONLY carve-out below is the point, not
      // a side effect: an unchanged field is by definition not a new egress
      // ability. A real re-point still differs by value and still routes
      // through the full proposal path. Comparison rule shared with the skill
      // and MCP-server doors.
      const execChanged = execFieldsChanged(
        RE_APPROVAL_FIELDS,
        input as Record<string, unknown>,
        existing as unknown as Record<string, unknown>
      );

      // A form save re-sends the key the tool already has: only a new one asks.
      const by = execChanged
        ? await targetWriter(userId, ctx.agentUserId)
        : null;
      if (by && input.credentialRef !== (existing.credentialRef ?? undefined))
        await assertMayPutKeysOnTool({
          userId,
          by,
          refs: [input.credentialRef],
          workspaceId: existing.workspaceId,
        });

      // CONFIG-ONLY carve-out: a metadata/status-only update is benign — it does
      // NOT change what the tool runs, so it is not egress-defining and must NOT
      // be proposal-gated. Without this, an agent-driven bridge (Discord `/setup`,
      // `/mail-feed`, `/events`) can never PERSIST its own channel config: the
      // `tool.update` proposes for a `writesRequireProposal` agent, the write
      // never lands, and the config silently reverts on the next refresh. A
      // config-only update is gated by workspace-write RBAC only. An EXEC-changing
      // update still routes through the full proposal path so an injected agent
      // can't silently re-point a tool to run untrusted code.
      // An agent changing which signature a webhook trusts asks first, as for
      // any credential. The token itself no save changes.
      // Whoever asks, a webhook names only who connected the tool, and its space.
      const trust = input.metadata
        ? changedWebhookTrust(input.metadata, existing.metadata)
        : [];
      await assertWebhookNames(existing, trust);
      const agentChangesTrust =
        !!(ctx.agentUserId ?? getActingAgentUserId()) && trust.length > 0;
      if (execChanged || agentChangesTrust) {
        const perm = await checkPermissionOrPropose({
          userId,
          ...(agentChangesTrust ? { forcePropose: true } : {}),
          workspaceId: existing.workspaceId ?? undefined,
          subjectType: "tool",
          action: "update",
          // Widened (gate-payload sufficiency): `{ id }` described NO change —
          // an approved tool-update proposal had nothing to apply. Carry the
          // patch fields the `.set()` below reads. This branch is reached ONLY
          // when `execChanged`, so the payload is precisely the egress-defining
          // change a reviewer must SEE. `credentialRef` is a vault REFERENCE
          // (an opaque key name), never a secret value — the secret itself lives
          // in the vault and is not readable here.
          data: {
            id: input.id,
            name: input.name,
            description: input.description,
            credentialRef: input.credentialRef,
            config: input.config,
            // Never a webhook token: a request must not carry one.
            metadata: input.metadata && withoutWebhookToken(input).metadata,
            executor: input.executor,
            kind: input.kind,
            inputSchema: input.inputSchema,
            status: input.status,
          },
        });
        if ("denied" in perm && perm.denied)
          throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
        if ("proposalId" in perm)
          return {
            tool: null as Tool | null,
            status: "proposed" as const,
            proposalId: perm.proposalId,
          };
      } else if (existing.workspaceId) {
        // Benign config update on a workspace-scoped tool → RBAC-only, no proposal.
        // (Pod-wide tools were already gated by requirePodAdmin above.)
        await assertWorkspaceWrite(db, userId, {
          workspaceId: existing.workspaceId,
          ownerId: existing.createdBy,
        });
      }
      await assertMayChangeWebhookTrust(userId, existing, trust);

      // Only what was sent is written, onto the row as it stands now.
      const tool = await db.transaction(async (tx) => {
        // A way to connect is locked after its tool, which is written below.
        const rows = await lockTools(tx, [existing.methodOf ?? existing.id]);
        const locked = rows.find((r) => r.id === input.id);
        if (
          !locked ||
          execFieldsChanged(
            RE_APPROVAL_FIELDS,
            input as Record<string, unknown>,
            locked as unknown as Record<string, unknown>
          ) !== execChanged
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: "This tool changed since you opened it. Look at it again.",
          });
        const [row] = await tx
          .update(tools)
          .set({
            name: input.name,
            description: input.description,
            credentialRef: input.credentialRef,
            config: input.config,
            metadata:
              input.metadata &&
              withStoredWebhookTokens(input.metadata, locked.metadata),
            executor: input.executor,
            kind: input.kind,
            inputSchema: input.inputSchema,
            status: input.status,
            ...(execChanged
              ? {
                  approved: false,
                  targetVouchedBy: await standingMark(tx, locked),
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(tools.id, input.id))
          .returning();
        // A way to connect is governed by its tool: that one is reviewed again.
        if (execChanged && locked.methodOf)
          await tx
            .update(tools)
            .set({ approved: false, updatedAt: new Date() })
            .where(eq(tools.id, locked.methodOf));
        return row;
      });
      return {
        tool: toolForReader(tool as Tool),
        status: "updated" as const,
        proposalId: null as string | null,
      };
    }),

  /**
   * Approve or revoke approval for a tool's execution. Owner-gated (workspace
   * owner, or pod-admin for pod-wide null-workspace tools) — mirrors
   * `mcpServersRouter.setApproved`. An unapproved tool is refused by the
   * dispatcher (`external-dispatch.ts`).
   */
  setApproved: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        approved: z.boolean(),
        /** Turning ON: its `toolsOff[].digest`, as the person saw it. */
        digest: z.string().max(64).optional(),
        /** Proof of presence (W3): turning a tool ON is setup. */
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Approval is the human step — refuse an acting agent first.
      refuseAgentApprover(ctx.agentUserId);
      const userId = requireUserId(ctx.userId);
      // Turning OFF only takes power away; turning ON needs the person
      // (unless the capability.enable executor calls: its approval checked).
      if (input.approved && !proofCheckedByApproval(ctx)) {
        await assertPresenceForRequest({
          userId,
          kind: "tool",
          id: input.id,
          proof: input.presence ?? null,
          door: "trpc.tools.setApproved",
        });
      }
      const tool = await setToolApproved({
        userId,
        toolId: input.id,
        approved: input.approved,
        digest: input.digest,
      });
      return {
        tool: toolForReader(tool),
        // It is on, and its shared key does not go out yet.
        ...(input.approved && (await waitsForAdmin(tool.id))
          ? { waitsForAdmin: true as const }
          : {}),
      };
    }),

  /**
   * Set a tool's auth binding (static · fixed · per_user · per_agent ·
   * per_entity). Owner-gated, mirroring setApproved: workspace tool → owner;
   * pod-wide → pod-admin. Changing the binding RESETS approval — the trust
   * decision covers WHOSE credential the tool runs with, not just what it does:
   * static→per_entity means it now runs against subject-supplied credentials the
   * approver never vetted, so the owner must re-affirm (like `update` does when
   * an execution-defining field changes).
   */
  setAuthBinding: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        authBinding: toolAuthBindingSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const existing = await db.query.tools.findFirst({
        where: eq(tools.id, input.id),
      });
      if (!existing)
        throw new TRPCError({ code: "NOT_FOUND", message: "Tool not found" });
      refuseFormRow(existing.metadata);
      if (existing.workspaceId) {
        const role = await getWorkspaceRole(userId, existing.workspaceId);
        if (role !== "owner")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only workspace owners can change a tool's auth binding.",
          });
      } else {
        await requirePodAdmin(userId);
      }
      // Governed (CP ticket 7c01a8b7): the role gate above is satisfied by an
      // AGENT key linked to an owner, so it cannot stand alone. An agent caller
      // proposes (the person approves; `tool/setAuthBinding` executor replays
      // this procedure as the approver), a person applies directly. Both Hub
      // REST (`POST /tools/:id/auth-binding`) and tRPC reach this one door.
      const perm = await checkPermissionOrPropose({
        userId,
        workspaceId: existing.workspaceId ?? undefined,
        subjectType: "tool",
        action: "setAuthBinding",
        data: { id: input.id, authBinding: input.authBinding },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return {
          tool: null as Tool | null,
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };

      const bindingChanged = existing.authBinding !== input.authBinding;
      const [tool] = await db
        .update(tools)
        .set({
          authBinding: input.authBinding,
          // Re-affirm trust whenever the binding actually changes.
          ...(bindingChanged ? { approved: false } : {}),
          updatedAt: new Date(),
        })
        .where(eq(tools.id, input.id))
        .returning();

      auditLog({
        subjectType: "tool",
        action: "setAuthBinding",
        phase: "completed",
        subjectId: input.id,
        userId,
        workspaceId: existing.workspaceId ?? undefined,
        data: {
          id: input.id,
          from: existing.authBinding,
          to: input.authBinding,
        },
      });

      return {
        tool: tool ? toolForReader(tool as Tool) : null,
        status: "updated" as const,
        proposalId: null as string | null,
      };
    }),

  /**
   * List the credentials bound to a tool for a dynamic auth binding. Since W3 the
   * binding lives on the `secrets` connection registry (not a `provides_credential`
   * link): a connection is a `secrets` row for the tool's owning capability whose
   * `context_type`/`context_id` are set. Powers the Authentication step's "who has
   * a credential" list. OWNER-GATED: the binding maps context→secret and must not
   * leak to non-owners, so the caller must own the tool (ws owner / pod-admin) —
   * same gate as bind/unbind. `linkId` is the secret id (the stable handle used by
   * unbindCredential), preserving the wire contract.
   */
  listBoundCredentials: protectedProcedure
    .input(z.object({ toolId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const tool = await db.query.tools.findFirst({
        where: eq(tools.id, input.toolId),
      });
      if (!tool)
        throw new TRPCError({ code: "NOT_FOUND", message: "Tool not found" });
      if (tool.workspaceId) {
        const role = await getWorkspaceRole(userId, tool.workspaceId);
        if (role !== "owner")
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Only workspace owners can view a tool's bound credentials.",
          });
      } else {
        await requirePodAdmin(userId);
      }
      // Resolve the tool's owning capability (member_of edge → capability uuid).
      const capabilityId = await resolveToolCapabilityId(input.toolId);
      if (!capabilityId) return [];
      const rows = await db
        .select({
          id: secrets.id,
          contextType: secrets.contextType,
          contextId: secrets.contextId,
        })
        .from(secrets)
        .where(
          and(
            eq(secrets.capabilityId, capabilityId),
            isNotNull(secrets.contextType),
            isNotNull(secrets.contextId),
            isNull(secrets.deletedAt)
          )
        );
      return rows.map((r) => ({
        linkId: r.id,
        principalType: r.contextType as string,
        principalId: r.contextId as string,
        secretId: r.id,
      }));
    }),

  /**
   * Bind a credential (vault secret) to a principal/entity for a tool's dynamic
   * auth binding. Since W3 the vault IS the connection registry: this stamps the
   * secret with the tool's owning capability + the context, so `resolveBound-
   * CredentialRef` reads it back at execution. Owner-gated. Input shape unchanged;
   * `linkId` in the response is the secret id (the stable handle). Idempotent.
   */
  bindCredential: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "tools", field: "toolId" },
      })
    )
    .input(
      z.object({
        toolId: z.string().uuid(),
        principalType: z.enum(["participant", "entity"]),
        principalId: z.string().min(1),
        secretId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const tool = await db.query.tools.findFirst({
        where: eq(tools.id, input.toolId),
      });
      if (!tool)
        throw new TRPCError({ code: "NOT_FOUND", message: "Tool not found" });
      refuseFormRow(tool.metadata);
      if (tool.workspaceId) {
        const role = await getWorkspaceRole(userId, tool.workspaceId);
        if (role !== "owner")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only workspace owners can bind tool credentials.",
          });
      } else {
        await requirePodAdmin(userId);
      }
      // The secret must exist AND belong to the acting user — never bind a
      // caller-supplied secret id the caller doesn't own (else an owner could
      // point a tool at another user's vault secret, which the dispatcher would
      // then decrypt at execution under the tool's authority).
      const [secret] = await db
        .select({ id: secrets.id, userId: secrets.userId })
        .from(secrets)
        .where(eq(secrets.id, input.secretId))
        .limit(1);
      if (!secret || secret.userId !== userId)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Secret not found in your vault.",
        });
      // Resolve the tool's owning capability — the connection's home key. A tool
      // that is not part of a capability has nowhere to hang a dynamic connection.
      const capabilityId = await resolveToolCapabilityId(input.toolId);
      if (!capabilityId)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Tool is not part of a capability; cannot bind a dynamic connection.",
        });
      // Governed, as `setAuthBinding` below: the owner-role gate also passes an
      // AGENT key linked to an owner, so an agent's attach is a request
      // (`tool/bindCredential` replays this as the approver). Ids only.
      const perm = await checkPermissionOrPropose({
        userId,
        workspaceId: tool.workspaceId ?? undefined,
        subjectType: "tool",
        action: "bindCredential",
        data: {
          id: input.toolId,
          principalType: input.principalType,
          principalId: input.principalId,
          secretId: input.secretId,
        },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return {
          linkId: null as string | null,
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      await db
        .update(secrets)
        .set({
          capabilityId,
          contextType: input.principalType,
          contextId: input.principalId,
          updatedAt: new Date(),
        })
        .where(eq(secrets.id, input.secretId));

      // Record the "used by" join for the vault Connections face: this secret is
      // consumed by the tool, bound to a principal context. context_id carries
      // the principal id (never '' here — a binding always has a principal), so
      // re-binding the same secret to the same principal dedupes and refreshes
      // the label. BEST-EFFORT: the "used by" join is presentational — never fail
      // the bind if writing it hiccups.
      try {
        await db
          .insert(secretUsages)
          .values({
            secretId: input.secretId,
            consumerType: "tool",
            consumerId: input.toolId,
            consumerLabel: tool.name,
            workspaceId: tool.workspaceId ?? null,
            contextType: input.principalType,
            contextId: input.principalId,
          })
          .onConflictDoUpdate({
            target: [
              secretUsages.secretId,
              secretUsages.consumerType,
              secretUsages.consumerId,
              secretUsages.contextId,
            ],
            set: {
              consumerLabel: tool.name,
              contextType: input.principalType,
              workspaceId: tool.workspaceId ?? null,
            },
          });
      } catch (usageErr) {
        console.error(
          "[tools.bindCredential] secret_usages upsert failed (non-fatal):",
          usageErr
        );
      }
      return {
        linkId: input.secretId as string | null,
        status: "updated" as const,
        proposalId: null as string | null,
      };
    }),

  /**
   * Clear a secret's dynamic-connection context (the W3 replacement for deleting a
   * `provides_credential` edge). Input `linkId` is the secret id (the handle
   * returned by list/bind). Gated on secret OWNERSHIP — you can only unbind a
   * secret in your own vault (pod-admin fallback). `capability_id` is preserved:
   * the secret stays the capability's connection, just no longer context-scoped.
   */
  unbindCredential: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "secrets", field: "linkId" },
      })
    )
    .input(z.object({ linkId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const [secret] = await db
        .select({ id: secrets.id, userId: secrets.userId })
        .from(secrets)
        .where(eq(secrets.id, input.linkId))
        .limit(1);
      if (!secret)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Credential binding not found",
        });
      if (secret.userId !== userId) await requirePodAdmin(userId);
      // Governed, as bindCredential. The request is about a tool that uses the
      // secret, and is filed in its space only for an owner there: detaching
      // stays the secret owner's own act, whatever their role in that space.
      const [tool] = await toolsUsingSecret(input.linkId);
      const ownsSpace =
        !!tool?.workspaceId &&
        (await getWorkspaceRole(userId, tool.workspaceId)) === "owner";
      const perm = await checkPermissionOrPropose({
        userId,
        workspaceId: ownsSpace ? (tool?.workspaceId ?? undefined) : undefined,
        subjectType: "tool",
        action: "unbindCredential",
        data: { ...(tool ? { id: tool.id } : {}), secretId: input.linkId },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return {
          ok: false,
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      await db
        .update(secrets)
        .set({ contextType: null, contextId: null, updatedAt: new Date() })
        .where(eq(secrets.id, input.linkId));

      // Drop the tool "used by" join row(s) for this secret — the binding is
      // gone, so the Connections face must stop showing the tool as a consumer.
      await db
        .delete(secretUsages)
        .where(
          and(
            eq(secretUsages.secretId, input.linkId),
            eq(secretUsages.consumerType, "tool")
          )
        );
      return {
        ok: true,
        status: "updated" as const,
        proposalId: null as string | null,
      };
    }),

  /**
   * Delete a tool. Governed: AI-initiated deletes propose, human deletes
   * execute (checkPermissionOrPropose). The write-gate keys off the LOADED
   * row's workspaceId (never a request-supplied one) — pod-wide (null-ws)
   * tools require the owner. Deleting a tool frees its credentialRef under the
   * 0140 unique index; its capability_grants become lazily-dead (no cascade).
   */
  /**
   * Mint (or return) this tool's inbound webhook token and its full URL — for
   * the token-in-path providers (`/api/webhooks/<provider>/:token`). The one
   * door is `provisionInboundWebhook`; `rotate` replaces the token. It answers
   * who connected the tool (a pod admin for a pod-wide one); once they can no
   * longer write there, `rotate` connects it as the caller's own.
   * `signingSecret` stores the provider's webhook signing secret in the vault
   * and points the tool at it (`webhook.secretVaultRef`); it is never echoed.
   */
  provisionWebhook: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        rotate: z.boolean().optional(),
        signingSecret: z.string().min(1).max(1024).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      // A signing secret is a person's to give. An agent call would be filed
      // as a proposal (below), and a proposal must never carry a secret — so
      // an agent is refused before anything is filed, never proposed.
      if (
        input.signingSecret !== undefined &&
        (ctx.agentUserId ?? getActingAgentUserId())
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "An agent cannot set a webhook signing secret: a person sets it, so it never travels through a proposal.",
        });
      }

      // Governed (CP ticket 7c01a8b7): minting hands out the secret URL a
      // provider posts to, and `rotate` breaks the live integration, so an
      // AGENT caller proposes and a person applies. The gate sits here, in the
      // procedure BOTH tRPC and Hub REST (`POST /tools/:id/webhook`) reach, not
      // in `provisionInboundWebhook`: the capability-install step
      // (`provisionInstalledToolWebhooks`) calls the service after an install
      // that is itself governed, never rotates, and reports each URL, so it
      // stays a system path. Visibility, form and provider refusals come first
      // so no proposal is filed for a row the caller cannot see or that takes
      // no webhook.
      const existing = await db.query.tools.findFirst({
        where: and(
          eq(tools.id, input.id),
          userVisibleWhere(tools.workspaceId, userId)
        ),
        columns: { id: true, name: true, workspaceId: true, metadata: true },
      });
      if (!existing)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Tool ${input.id} not found`,
        });
      refuseFormRow(existing.metadata);
      if (!inboundWebhookProviderForTool(existing.name))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Tool "${existing.name}" does not receive webhooks.`,
        });

      const perm = await checkPermissionOrPropose({
        userId,
        workspaceId: existing.workspaceId ?? undefined,
        subjectType: "tool",
        action: "provisionWebhook",
        data: { id: input.id, rotate: input.rotate ?? false },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };

      const provisioned = await provisionInboundWebhook({
        userId,
        toolId: input.id,
        rotate: input.rotate,
        ...(input.signingSecret !== undefined
          ? { signingSecret: input.signingSecret }
          : {}),
      });
      return { ...provisioned, status: "provisioned" as const };
    }),

  delete: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "tools", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      const existing = await db.query.tools.findFirst({
        where: eq(tools.id, input.id),
      });
      if (!existing)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Tool ${input.id} not found`,
        });

      refuseFormRow(existing.metadata);
      // Write-gate on the LOADED row's workspaceId (never input.workspaceId).
      await assertWorkspaceWrite(db, userId, {
        workspaceId: existing.workspaceId,
        ownerId: existing.createdBy,
      });

      const perm = await checkPermissionOrPropose({
        userId,
        workspaceId: existing.workspaceId ?? undefined,
        subjectType: "tool",
        action: "delete",
        data: { id: input.id },
      });
      if ("denied" in perm && perm.denied)
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      if ("proposalId" in perm)
        return { status: "proposed" as const, proposalId: perm.proposalId };

      // The delete and its fact commit together (durable events W-d2).
      const owed = await db.transaction(async (tx) => {
        await lockTools(tx, [existing.methodOf ?? existing.id]);
        await tx.delete(tools).where(eq(tools.id, input.id));
        return oweEvent(tx, {
          subjectType: "tool",
          action: "delete",
          subjectId: input.id,
          userId,
          workspaceId: existing.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
      });

      // The audit row IS the fact's one events row (same type, the owed id).
      await auditLog({
        subjectType: "tool",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId,
        workspaceId: existing.workspaceId ?? undefined,
        data: { id: input.id },
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return { status: "deleted" as const, proposalId: null as string | null };
    }),
});
