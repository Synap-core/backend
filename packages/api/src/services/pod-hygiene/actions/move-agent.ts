/**
 * `move_agent` (cleanup pack, roster cleanup): an agent that runs on NO
 * computer, whose keys were last labelled with the name of exactly ONE of its
 * person's computers, is moved onto that computer. It is the computer-less
 * twin of the agent that connect would otherwise mint "<engine> on <computer>"
 * for; moving the same agent keeps its history, rules and keys.
 *
 * Door: `moveAgentToComputer` (`agent-move.ts`), the ONE re-host door behind
 * `agentUsers.move`, as the person who approved the pack: its own checks
 * (same person, free place, never a Synap-account agent) refuse what cannot
 * move. Eligibility and the free place are read through the same door's own
 * readers (`computerlessAgentsOf`, `agentMoveTargets`).
 *
 *   inspect  the agent is one of the person's computer-less agents; its live
 *            keys' host labels (`api_keys.instance_label`) name exactly one
 *            computer, by name or hostname; that computer is not revoked and
 *            holds no agent in the same place (else the twin is retired, not
 *            moved).
 *   apply    moves it. A move already done is `moved: false`: idempotent.
 *   revert   none: no door takes an agent off a computer again.
 */

import { createHash } from "node:crypto";
import { db, and, eq, inArray, isNull, apiKeys, users } from "@synap/database";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { loadAgentPresence } from "../../agent-presence.js";
import {
  agentMoveTargets,
  computerlessAgentsOf,
  moveAgentToComputer,
} from "../../agent-move.js";
import { isMachineRevoked } from "../../machine-roster.js";
import { registerCleanupAction } from "./registry.js";

const iso = (v: Date | string): string => new Date(v).toISOString();
const norm = (v: string): string => v.trim().toLowerCase();

registerCleanupAction({
  action: "move_agent",

  async inspect({ ownerUserId, subjectId }) {
    const [agent] = await db
      .select({
        name: users.name,
        email: users.email,
        agentType: users.agentType,
        role: users.agentRole,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.id, subjectId));
    if (!agent?.agentType) return { ok: false, reason: "No such agent" };
    const [twin] = (
      await computerlessAgentsOf({
        creatorId: ownerUserId,
        agentTypes: [agent.agentType],
        role: agent.role,
      })
    ).filter((a) => a.id === subjectId);
    if (!twin) {
      return { ok: false, reason: "Not a computer-less agent of this person" };
    }

    const [labelRows, targets] = await Promise.all([
      db
        .select({ label: apiKeys.instanceLabel })
        .from(apiKeys)
        .where(and(eq(apiKeys.userId, subjectId), isNull(apiKeys.revokedAt))),
      agentMoveTargets({ callerId: ownerUserId, agentUserId: subjectId }),
    ]);
    const labels = new Set(
      labelRows.map((r) => norm(r.label ?? "")).filter((l) => l !== "")
    );
    if (labels.size === 0) {
      return { ok: false, reason: "Its keys name no computer" };
    }
    const computers = targets?.computers ?? [];
    const metas = computers.length
      ? await db
          .select({ id: users.id, meta: users.agentMetadata })
          .from(users)
          .where(
            and(
              inArray(
                users.id,
                computers.map((c) => c.id)
              ),
              eq(users.agentType, MACHINE_AGENT_TYPE)
            )
          )
      : [];
    const hostnameOf = new Map(
      metas.map((m) => {
        const h = (m.meta as { hostname?: unknown } | null)?.hostname;
        return [m.id, typeof h === "string" ? norm(h) : ""] as const;
      })
    );
    // A label names a computer by its name or its hostname ("MacBook.local").
    const named = computers.filter((c) => {
      const host = hostnameOf.get(c.id) ?? "";
      return [...labels].some(
        (l) =>
          l === norm(c.name) ||
          (host !== "" && (l === host || l === host.split(".")[0]))
      );
    });
    if (named.length !== 1) {
      return {
        ok: false,
        reason:
          named.length === 0
            ? "No computer of this person has that name"
            : "Its keys name more than one computer",
      };
    }
    const computer = named[0]!;
    if (computer.holder) {
      return {
        ok: false,
        reason: `Another agent already runs there: ${computer.holder.name?.trim() || computer.holder.id}`,
      };
    }
    if (await isMachineRevoked(computer.id)) {
      return { ok: false, reason: "That computer was revoked" };
    }

    const presence = (await loadAgentPresence([subjectId])).get(subjectId);
    return {
      ok: true,
      subjectName: agent.name?.trim() || agent.email,
      evidence: {
        createdAt: iso(agent.createdAt),
        lastActivityAt: presence?.lastSeenAt ?? null,
        facts: [
          { key: "why", value: "label_names_one_computer" },
          { key: "computerName", value: computer.name },
        ],
      },
      snapshot: {
        updatedAt: iso(agent.updatedAt),
        fingerprint: createHash("sha256")
          .update(JSON.stringify([subjectId, computer.id, [...labels].sort()]))
          .digest("hex")
          .slice(0, 16),
      },
      params: { computerId: computer.id, computerName: computer.name },
    };
  },

  async apply(item, ctx) {
    const moved = await moveAgentToComputer({
      machineUserId: item.params.computerId,
      agentUserId: item.subject.id,
      door: { kind: "person", callerId: ctx.approverUserId },
    });
    // The door's own sentence is the reason the reviewer reads.
    if (!moved.ok) throw new Error(moved.message);
  },
});
