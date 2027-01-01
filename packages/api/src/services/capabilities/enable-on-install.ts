/**
 * What a capability install turns ON (founder, 13 Dec 2026, card
 * "tools-on-by-default" on session 97983dfa: "Person install: all on; agent
 * install: reads only").
 *
 * The applier (`createCapabilityFromDefinition`) still lands every tool and
 * definition-sourced skill OFF, for every door (security review 2026-07-12:
 * catalog refresh, package updates, template apply, Nango materialize,
 * ensure-synap-core and any key caller get nothing turned on). Only the
 * marketplace install path calls this, after the applier, for the rows that
 * install created or re-applied:
 *
 *   - `all`: a PERSON clicked Install in pod admin (a signed-in session, no
 *     key, no acting agent: `installEnableMode`). The click is their presence:
 *     every tool and every non-code skill goes on.
 *   - `reads`: a person APPROVED an agent's install. Their approval is the
 *     presence for the reads only: the skills whose definition declares
 *     `metadata.readOnly: true`, and the tools those reads require. Writes stay
 *     off until the person turns them on.
 *   - `none` (every other caller): nothing.
 *
 * A CODE skill (`kind: "code"`, untrusted JS) is never turned on here: it waits
 * for its own review in both cases. Governance is untouched: an approved
 * write still asks before it runs.
 *
 * Each item goes through the SAME body as its single door (`setSkillApproved`,
 * `setToolApproved`), so the owner checks, the audit line and the follow-up are
 * the ones every enable runs. An item the installer may not turn on (a member,
 * not the space's owner; a pod-wide row and no pod admin) is reported and
 * stays off; the install itself never fails for it.
 */
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { db, inArray, getActingAgentUserId } from "@synap/database";
import {
  skills as skillsTable,
  tools as toolsTable,
} from "@synap/database/schema";
import type { CreateCapabilityResult } from "./create-from-definition.js";
import { declaredReadOnly } from "./capability-drift.js";
import type { EnableManyItemResult } from "./enable-many.js";
import { requiredToolIdsOf } from "./file-parameters.js";
import { setSkillApproved } from "./set-skill-approved.js";
import { setToolApproved } from "./set-tool-approved.js";

const logger = createLogger({ module: "enable-on-install" });

export type EnableOnInstall = "all" | "reads" | "none";

/**
 * Is the caller of `marketplace.install` a person with presence? The rule
 * `enableMany` refuses on (`refuseAgentApprover`: no acting agent) plus the
 * person-session rule of the install door: a signed-in session, no key, no
 * Hub caller. Read from the server context only, never from the input.
 */
export function installEnableMode(ctx: {
  agentUserId?: string | null;
  session?: unknown;
  keyType?: string | null;
  isHubProtocol?: boolean;
}): EnableOnInstall {
  if (ctx.agentUserId || getActingAgentUserId()) return "none";
  if (!ctx.session || ctx.keyType || ctx.isHubProtocol) return "none";
  return "all";
}

/** The rows of `created` this mode turns on, read from the stored rows. */
async function rowsToTurnOn(
  mode: Exclude<EnableOnInstall, "none">,
  created: Pick<CreateCapabilityResult["created"], "tools" | "skills">
): Promise<{ skillIds: string[]; toolIds: string[] }> {
  const installedSkillIds = [
    ...new Set(
      (created.skills ?? [])
        .map((s) => s.skillId)
        .filter((id): id is string => !!id)
    ),
  ];
  const installedToolIds = [
    ...new Set(
      (created.tools ?? [])
        .map((t) => t.toolId)
        .filter((id): id is string => !!id)
    ),
  ];
  const skillRows =
    installedSkillIds.length > 0
      ? await db
          .select({
            id: skillsTable.id,
            kind: skillsTable.kind,
            metadata: skillsTable.metadata,
            approved: skillsTable.approved,
          })
          .from(skillsTable)
          .where(inArray(skillsTable.id, installedSkillIds))
      : [];
  // A code skill waits for its own review, whoever installs.
  const eligible = skillRows.filter(
    (s) =>
      s.kind !== "code" &&
      (mode === "all" || declaredReadOnly(s.metadata) === true)
  );

  let toolIds: string[];
  if (mode === "all") {
    toolIds = installedToolIds;
  } else {
    // Only the tools a read requires, and only this install's own rows.
    const installed = new Set(installedToolIds);
    const needed = new Set<string>();
    for (const s of eligible) {
      for (const id of await requiredToolIdsOf(s.id)) {
        if (installed.has(id)) needed.add(id);
      }
    }
    toolIds = [...needed];
  }
  const toolRows =
    toolIds.length > 0
      ? await db
          .select({ id: toolsTable.id, approved: toolsTable.approved })
          .from(toolsTable)
          .where(inArray(toolsTable.id, toolIds))
      : [];
  return {
    skillIds: eligible.filter((s) => s.approved !== true).map((s) => s.id),
    toolIds: toolRows.filter((t) => t.approved !== true).map((t) => t.id),
  };
}

/**
 * Turn on what this install's mode allows (see the module doc). Returns one
 * result per item it tried; `none`, or an acting agent, tries nothing.
 */
export async function enableInstalledActions(input: {
  userId: string;
  mode: EnableOnInstall;
  created: Pick<CreateCapabilityResult["created"], "tools" | "skills">;
  door: string;
}): Promise<EnableManyItemResult[]> {
  if (input.mode === "none") return [];
  // Approval is the human step: an acting agent never turns anything on.
  if (getActingAgentUserId()) return [];
  const { skillIds, toolIds } = await rowsToTurnOn(input.mode, input.created);

  const results: EnableManyItemResult[] = [];
  // Tools first, so a verb that goes on finds its tool already on.
  // Nobody was shown where they send their key, so nobody stands behind it here:
  // the installer already does for what their package brought.
  for (const id of toolIds) {
    results.push(
      await one("tool", id, () =>
        setToolApproved({ userId: input.userId, toolId: id, approved: true })
      )
    );
  }
  for (const id of skillIds) {
    results.push(
      await one("skill", id, () =>
        setSkillApproved({
          userId: input.userId,
          skillId: id,
          approved: true,
          presenceChecked: "marketInstall",
          door: input.door,
        })
      )
    );
  }
  const refused = results.filter((r) => !r.ok);
  if (refused.length > 0) {
    logger.warn(
      { userId: input.userId, mode: input.mode, refused },
      "installed, but some of its actions could not be turned on: they stay off"
    );
  }
  return results;
}

async function one(
  kind: "skill" | "tool",
  id: string,
  run: () => Promise<unknown>
): Promise<EnableManyItemResult> {
  try {
    await run();
    return { kind, id, ok: true };
  } catch (err) {
    if (err instanceof TRPCError) {
      return { kind, id, ok: false, error: err.message };
    }
    logger.error({ err, kind, id }, "turning an installed action on failed");
    return {
      kind,
      id,
      ok: false,
      error: "The pod couldn’t turn this one on.",
    };
  }
}
