/**
 * Hub Protocol - Skills Router
 *
 * Thin wrapper around regular API endpoints.
 * Allows Intelligence Service to fetch user skills.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { getRequestGrant } from "@synap/database";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { skillsRouter as regularSkillsRouter } from "../skills.js";
import { actingAgentUserId, createHubProtocolCallerContext } from "./utils.js";
import { assertMayActAs } from "./guard.js";
import { readHowWeWorkHere } from "../../services/space-contract/space-start-read.js";
import {
  skillReadableByGrant,
  skillsOutsideGrantMessage,
} from "../../access/grant-door-fence.js";

/** Contract wait of the skills read; the IS gives the whole read 5 s. */
export const GENERATED_SKILL_WAIT_MS = 1_500;

export const skillsRouter = router({
  /**
   * Get skills for user
   * Requires: hub-protocol.read scope
   *
   * Calls regular API's list endpoint internally
   */
  getSkills: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().optional(),
        status: z.enum(["active", "inactive", "error", "all"]).optional(),
        /** When true, return only approved skills (agent-tool loader filter). */
        approved: z.boolean().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      // A bounded key (an AI turn under the person's Synap AI grant, an app)
      // reads only the skills its `skill.read` reaches (EXECUTABLE_SKILLS,
      // access/grant-door-fence.ts). A place no scope reaches is refused,
      // naming the permission, before anything is read.
      const grant = getRequestGrant();
      const askedPlace = input.workspaceId ?? null;
      if (!skillReadableByGrant(grant, askedPlace)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: skillsOutsideGrantMessage(askedPlace),
        });
      }
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId
      );
      const caller = regularSkillsRouter.createCaller(callerContext);

      // Agent-tool-loader exclusion (W5): this Hub endpoint is IS-only (its sole
      // backend consumer is GET /agent-skills/executable, which feeds the IS
      // agent-tool loader). The IS wraps each returned skill as an executable
      // isolate tool — but `builtin` (Tier-0, in-process handler) and `declarative`
      // (Tier-1, provider-verb) skills carry NO isolate code, so loading them would
      // fail. Exclude them HERE (the narrowest IS-only chokepoint) rather than on
      // the shared `skills.list`, which the browser UI reads directly and must
      // keep showing every kind.
      //
      // The kind filter runs IN THE QUERY, before the limit — never after it.
      // Filtering a `limit: 100` page afterwards let builtin/declarative rows
      // spend the page, so a user's newest instruction skills and rules could
      // silently fall off the end of what the IS ever saw. Each kind is paged
      // to exhaustion (`skills.list` caps a page at 100).
      //
      // A BOX skill is excluded too: its code is a Python or Node script for
      // the person's own computer, which the IS would load as an isolate tool
      // and run there. Every page is read, so dropping it after the page
      // cannot cost another row its place.
      const PAGE = 100;
      const { workspaceId } = input;
      const generatedSkill = async () =>
        workspaceId && input.approved === true && input.status === "active"
          ? readHowWeWorkHere(
              {
                userId: input.userId,
                agentUserId: ctx.agentUserId ?? null,
                isHubProtocol: true,
              },
              workspaceId,
              // The IS races the WHOLE skills read (this door's paged queries
              // and this wait) against 5 s (`SKILL_FETCH_TIMEOUT_MS`,
              // dynamic-skill-loader.ts): a slow derivation must cost only this
              // skill ("could not be read"), never every skill of the turn.
              { timeoutMs: GENERATED_SKILL_WAIT_MS }
            )
          : null;
      type Row = {
        kind: string | null;
        createdAt: Date | string;
        [k: string]: unknown;
      };
      const readKind = async (kind: "code" | "instruction"): Promise<Row[]> => {
        const rows: Row[] = [];
        for (let offset = 0; ; offset += PAGE) {
          const { skills: page } = await caller.list({
            workspaceId: input.workspaceId,
            kind,
            status: input.status || "all",
            approved: input.approved,
            limit: PAGE,
            offset,
          });
          rows.push(
            ...page.filter(
              (r: { executionMode?: string | null }) =>
                r.executionMode !== "box"
            )
          );
          if (page.length < PAGE) return rows;
        }
      };
      // THE GENERATED ALWAYS-ON SKILL is read beside the two kinds (it never
      // rejects, `readHowWeWorkHere`): every AI turn waits for this door.
      const [code, instruction, how] = await Promise.all([
        readKind("code"),
        readKind("instruction"),
        generatedSkill(),
      ]);
      // One list, newest first — the order the single query used to return.
      const sorted = [...code, ...instruction].sort(
        (a: Row, b: Row) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      // THE GENERATED ALWAYS-ON SKILL (space contract L2). The IS builds an
      // agent turn's prompt from exactly this read (`approved: true`, active,
      // pinned on the space), so the one skill that tells an agent how this
      // space works is appended HERE: derived from the space's declarations at
      // read time, never stored, never in a listing a person edits (only this
      // IS-only door adds it). `autoLoad` puts it in the IS's core tier.
      if (how && input.workspaceId) {
        const at = new Date().toISOString();
        sorted.push({
          id: `generated:${how.slug}:${input.workspaceId}`,
          slug: how.slug,
          userId: input.userId,
          workspaceId: input.workspaceId,
          kind: "instruction",
          name: how.name,
          description: how.description,
          body: how.body,
          code: "",
          category: "context",
          executionMode: "sync",
          timeoutSeconds: 0,
          status: "active",
          approved: true,
          metadata: {
            skillType: "instruction",
            autoLoad: true,
            generated: true,
          },
          createdAt: at,
          updatedAt: at,
        });
      }
      // Every page was read, so dropping a row the grant does not reach here
      // cannot cost another row its place (as the box filter above).
      return sorted.filter((r) =>
        skillReadableByGrant(
          grant,
          (r.workspaceId as string | null | undefined) ?? null
        )
      );
    }),

  /**
   * Get a single skill by ID
   * Requires: hub-protocol.read scope
   */
  getSkill: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        skillId: z.string().uuid(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || []
      );
      const caller = regularSkillsRouter.createCaller(callerContext);

      // Call regular API's get endpoint
      const result = await caller.get({
        id: input.skillId,
        workspaceId: input.workspaceId,
      });

      // A skill the key's `skill.read` does not reach is absent to it, as a
      // row the floor hides (EXECUTABLE_SKILLS).
      if (
        !skillReadableByGrant(
          getRequestGrant(),
          result.skill.workspaceId ?? null
        )
      ) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Skill not found" });
      }
      return result.skill;
    }),

  /**
   * Create a new skill
   * Requires: hub-protocol.write scope
   */
  createSkill: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        name: z.string().min(1).max(255),
        description: z.string().optional(),
        code: z.string().min(1),
        parameters: z.record(z.string(), z.unknown()).optional(),
        category: z.enum(["action", "context", "utility", "custom"]).optional(),
        workspaceId: z.string().uuid().optional(),
        /** The acting AGENT identity, when this create is agent-initiated —
         *  threaded into skills.create's checkPermissionOrPropose call below
         *  so an agent-initiated create is gated by the agent's role, not
         *  silently evaluated as the human owner (userId above). Mirrors the
         *  fix applied to skillsRouter.create's other REST callers. */
        agentUserId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        undefined,
        undefined,
        undefined,
        agentUserId
      );
      const caller = regularSkillsRouter.createCaller(callerContext);

      const result = await caller.create({
        name: input.name,
        description: input.description,
        code: input.code,
        parameters: input.parameters,
        category: input.category,
        workspaceId: input.workspaceId,
        agentUserId,
      });

      return { id: result.id };
    }),
});
