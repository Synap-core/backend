/**
 * `retire_agent` (cleanup pack v3, pod health W2 D3): an agent nobody has
 * used for a while is PAUSED, never disconnected or deleted. A paused agent
 * is never picked for anyone's work and is refused when named; its keys keep
 * working, and resuming it brings it back as it was.
 *
 * Door: `setAgentPaused` (`agent-dispatch/agent-assignment.ts`), the act
 * behind `agentUsers.setPaused`: it checks the caller is the agent's owner or
 * a pod admin and writes the audit entry. It runs as the person who approved
 * the pack (apply) or who undoes the item (revert), so a person who may not
 * pause this agent is refused by the door itself.
 *
 * Idleness is measured, each fact said: its last call through a key, its
 * last request (proposal), its last session it was attached to, its last
 * playbook run. An agent active in the last AGENT_IDLE_DAYS, or made less
 * than that ago, is not offered.
 */

import { createHash } from "node:crypto";
import {
  db,
  and,
  eq,
  max,
  users,
  proposals,
  sessionRunners,
  playbookRuns,
} from "@synap/database";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { loadAgentPresence } from "../../agent-presence.js";
import { setAgentPaused } from "../../agent-dispatch/agent-assignment.js";
import { registerCleanupAction } from "./registry.js";

/** An agent with any activity in this many days is not idle. */
export const AGENT_IDLE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (v: Date | string): string => new Date(v).toISOString();

/** What the undo reads back. */
interface RetireAgentMaterialized {
  agentUserId: string;
  pausedAt: string;
}

registerCleanupAction({
  action: "retire_agent",

  async inspect({ ownerUserId, subjectId }) {
    const [agent] = await db
      .select({
        name: users.name,
        email: users.email,
        userType: users.userType,
        agentType: users.agentType,
        owner: users.createdByUserId,
        pausedAt: users.agentPausedAt,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.id, subjectId));
    if (!agent || agent.userType !== "agent") {
      return { ok: false, reason: "No such agent" };
    }
    if (agent.agentType === MACHINE_AGENT_TYPE) {
      return { ok: false, reason: "A computer is not retired here" };
    }
    if (agent.pausedAt) return { ok: false, reason: "Already paused" };
    // The person's own agent, or one nobody owns when they run the pod.
    const theirs =
      agent.owner === ownerUserId ||
      (agent.owner === null && (await isPodAdmin(ownerUserId)));
    if (!theirs) return { ok: false, reason: "Not this person's agent" };

    const now = Date.now();
    if (now - new Date(agent.createdAt).getTime() < AGENT_IDLE_DAYS * DAY_MS) {
      return {
        ok: false,
        reason: `Made less than ${AGENT_IDLE_DAYS} days ago`,
      };
    }

    // Independent reads, together. A failed read throws: never "idle".
    const [presence, [proposal], [session], [run]] = await Promise.all([
      loadAgentPresence([subjectId]),
      db
        .select({ at: max(proposals.createdAt) })
        .from(proposals)
        .where(eq(proposals.agentUserId, subjectId)),
      db
        .select({ at: max(sessionRunners.lastSeenAt) })
        .from(sessionRunners)
        .where(eq(sessionRunners.agentUserId, subjectId)),
      db
        .select({ at: max(playbookRuns.startedAt) })
        .from(playbookRuns)
        .where(eq(playbookRuns.agentUserId, subjectId)),
    ]);
    const lastCall = presence.get(subjectId)?.lastSeenAt ?? null;
    const seen = [lastCall, proposal?.at, session?.at, run?.at]
      .filter((v): v is Date | string => v !== null && v !== undefined)
      .map(iso)
      .sort();
    const lastActivity = seen.length > 0 ? seen[seen.length - 1]! : null;
    if (
      lastActivity &&
      now - Date.parse(lastActivity) < AGENT_IDLE_DAYS * DAY_MS
    ) {
      return {
        ok: false,
        reason: `Active in the last ${AGENT_IDLE_DAYS} days`,
      };
    }
    const idleSince = lastActivity ?? iso(agent.createdAt);
    const at = (v: Date | string | null | undefined) => (v ? iso(v) : "never");
    return {
      ok: true,
      subjectName: agent.name?.trim() || agent.email,
      evidence: {
        createdAt: iso(agent.createdAt),
        lastActivityAt: lastActivity,
        facts: [
          {
            key: "daysIdle",
            value: Math.floor((now - Date.parse(idleSince)) / DAY_MS),
          },
          { key: "lastCallAt", value: at(lastCall) },
          { key: "lastRequestAt", value: at(proposal?.at) },
          { key: "lastSessionAt", value: at(session?.at) },
          { key: "lastRunAt", value: at(run?.at) },
          { key: "idleThresholdDays", value: AGENT_IDLE_DAYS },
        ],
      },
      snapshot: {
        updatedAt: iso(agent.updatedAt),
        // A pause, a resume, a new owner or any new activity moves it.
        fingerprint: createHash("sha256")
          .update(JSON.stringify([agent.owner, agent.pausedAt, lastActivity]))
          .digest("hex")
          .slice(0, 16),
      },
      params: {},
    };
  },

  async apply(item, ctx) {
    const { pausedAt } = await setAgentPaused({
      callerId: ctx.approverUserId,
      agentUserId: item.subject.id,
      paused: true,
    });
    if (!pausedAt) throw new Error("The agent was not paused");
    const materialized: RetireAgentMaterialized = {
      agentUserId: item.subject.id,
      pausedAt,
    };
    return { materialized };
  },

  async revert(item, materialized, ctx) {
    const stored = materialized as Partial<RetireAgentMaterialized> | null;
    if (!stored?.pausedAt || stored.agentUserId !== item.subject.id) {
      throw new Error("This pause left no record to undo");
    }
    const [agent] = await db
      .select({ pausedAt: users.agentPausedAt })
      .from(users)
      .where(and(eq(users.id, item.subject.id), eq(users.userType, "agent")));
    if (!agent) throw new Error("The agent is gone");
    if (!agent.pausedAt) throw new Error("It was already resumed");
    // Paused again by someone since: that pause is theirs, not this pack's.
    if (iso(agent.pausedAt) !== iso(stored.pausedAt)) {
      throw new Error("Paused again since; resume it on the agent's page");
    }
    await setAgentPaused({
      callerId: ctx.approverUserId,
      agentUserId: item.subject.id,
      paused: false,
    });
  },
});
