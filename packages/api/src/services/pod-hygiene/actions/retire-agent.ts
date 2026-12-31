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
 * Four measured reasons, each said as the item's `why` fact:
 *   `same_place`    another, OLDER agent of the same person and program runs
 *                   in its place (the same computer and OS user): a second
 *                   agent 0395 made for a role (0530: one agent per program
 *                   per computer). On a pod that has such places, 0530 keeps
 *                   0395's identity index and the place index waits for
 *                   none to remain (`ensureAgentPlaceIndex`). Every finder
 *                   takes the oldest, so this one is the extra; the item
 *                   names the one kept (`keptName`) and tells its person to
 *                   remove it from its page once paused. What that costs is
 *                   said before approval: used in the last day
 *                   (`usedWithinDay`, risk medium), and a role it holds that
 *                   the one kept does not wear yet (`role`, `keptWearsRole`:
 *                   removing it loses its history and the CLI's saved key for
 *                   that role). The cron files it (`cleanup-pack.ts`,
 *                   `samePlaceCandidates`);
 *   `host_revoked`  the computer it runs on was revoked (every key of it is
 *                   revoked): the agent cannot work, whatever it did before;
 *   `never_served`  a pull agent no runner ever served (`worker_served_at`
 *                   null on all its keys) whose keys were not used for
 *                   AGENT_IDLE_DAYS: nothing will ever pick its work up;
 *   `idle`          idleness, each fact said: its last call through a key,
 *                   its last request (proposal), its last session it was
 *                   attached to, its last playbook run. An agent active in
 *                   the last AGENT_IDLE_DAYS, or made less than that ago, is
 *                   not offered.
 */

import { createHash } from "node:crypto";
import {
  db,
  and,
  asc,
  eq,
  isNull,
  max,
  drizzleSql,
  users,
  proposals,
  sessionRunners,
  playbookRuns,
  personalRequestSql,
} from "@synap/database";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { loadAgentPresence } from "../../agent-presence.js";
import { resolveAgentReachMany } from "../../agent-dispatch/agent-binding.js";
import { isMachineRevoked, loadMachineNames } from "../../machine-roster.js";
import { setAgentPaused } from "../../agent-dispatch/agent-assignment.js";
import { agentWearsRole } from "../../personalities/agent-personalities.js";
import { registerCleanupAction, type CleanupInspection } from "./registry.js";

/** An agent with any activity in this many days is not idle. */
export const AGENT_IDLE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (v: Date | string): string => new Date(v).toISOString();

const fingerprintOf = (parts: unknown[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

/** What the undo reads back. */
interface RetireAgentMaterialized {
  agentUserId: string;
  pausedAt: string;
}

/**
 * The OLDER agent that shares `agentUserId`'s place (0530): the same person
 * and program, on the same computer (or none) as the same OS user (or none),
 * under the place index's own predicates; the oldest of the place, the one
 * every finder takes. Null when this agent is the oldest or alone.
 */
export async function olderAgentInPlace(
  agentUserId: string
): Promise<{ id: string; name: string } | null> {
  const [self] = await db
    .select({
      owner: users.createdByUserId,
      agentType: users.agentType,
      hostUserId: users.hostUserId,
      hostSeat: users.hostSeat,
      agentTemplate: users.agentTemplate,
      isPersonalAgent: users.isPersonalAgent,
    })
    .from(users)
    .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
    .limit(1);
  if (
    !self?.owner ||
    !self.agentType ||
    self.agentType === MACHINE_AGENT_TYPE ||
    self.agentTemplate !== null ||
    self.isPersonalAgent === true
  )
    return null;
  const [first] = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        eq(users.createdByUserId, self.owner),
        eq(users.agentType, self.agentType),
        isNull(users.agentTemplate),
        drizzleSql`COALESCE(${users.isPersonalAgent}, false) = false`,
        drizzleSql`COALESCE(${users.hostUserId}, '') = ${self.hostUserId ?? ""}`,
        drizzleSql`COALESCE(${users.hostSeat}, '') = ${self.hostSeat ?? ""}`
      )
    )
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(1);
  if (!first || first.id === agentUserId) return null;
  return { id: first.id, name: first.name?.trim() || first.email };
}

/**
 * A duty's name; its slug when the pod no longer lists it. A failed read
 * throws (the item is then not measured), never a guessed name.
 */
async function dutyLabelOf(
  role: string,
  owner: string | null
): Promise<string> {
  const { resolveAgentDuty, UnknownAgentDutyError } =
    await import("../../agent-duties.js");
  try {
    return (
      (await resolveAgentDuty({ role, ownerUserId: owner }))?.label ?? role
    );
  } catch (err) {
    if (err instanceof UnknownAgentDutyError) return role;
    throw err;
  }
}

registerCleanupAction({
  action: "retire_agent",

  async inspect({
    ownerUserId,
    subjectId,
  }): Promise<CleanupInspection<"retire_agent">> {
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
        hostUserId: users.hostUserId,
        agentRole: users.agentRole,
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

    // A second agent in its place (0530): it needs no idle window either.
    // What pausing and removing it costs is said: used in the last day (the
    // risk is then medium), and the role it holds that the one kept does
    // not wear yet (its person gives that duty to the one kept first).
    const kept = await olderAgentInPlace(subjectId);
    if (kept) {
      const role = agent.agentRole;
      const [presence, keptWearsRole, roleLabel] = await Promise.all([
        loadAgentPresence([subjectId]),
        role ? agentWearsRole(kept.id, role) : Promise.resolve(true),
        role ? dutyLabelOf(role, agent.owner) : Promise.resolve(null),
      ]);
      const lastCall = presence.get(subjectId)?.lastSeenAt ?? null;
      const usedWithinDay =
        lastCall !== null && now - Date.parse(lastCall) < DAY_MS;
      return {
        ok: true,
        subjectName: agent.name?.trim() || agent.email,
        evidence: {
          createdAt: iso(agent.createdAt),
          lastActivityAt: lastCall,
          facts: [
            { key: "why", value: "same_place" },
            { key: "keptName", value: kept.name },
            ...(role
              ? [
                  { key: "role", value: role },
                  { key: "roleLabel", value: roleLabel ?? role },
                  { key: "keptWearsRole", value: keptWearsRole ? "yes" : "no" },
                ]
              : []),
            { key: "usedWithinDay", value: usedWithinDay ? "yes" : "no" },
          ],
        },
        snapshot: {
          updatedAt: iso(agent.updatedAt),
          // Giving the one kept its duty changes what the item says.
          fingerprint: fingerprintOf([
            agent.owner,
            agent.pausedAt,
            "same_place",
            kept.id,
            keptWearsRole,
          ]),
        },
        params: {},
        ...(usedWithinDay ? { risk: "medium" as const } : {}),
      };
    }

    // Its computer was revoked: it cannot work, so it needs no idle window.
    let revokedHost: { name: string } | null = null;
    if (agent.hostUserId && (await isMachineRevoked(agent.hostUserId, now))) {
      revokedHost =
        (await loadMachineNames([agent.hostUserId])).get(agent.hostUserId) ??
        null;
    }
    if (revokedHost) {
      return {
        ok: true,
        subjectName: agent.name?.trim() || agent.email,
        evidence: {
          createdAt: iso(agent.createdAt),
          lastActivityAt: null,
          facts: [
            { key: "why", value: "host_revoked" },
            { key: "hostName", value: revokedHost.name },
          ],
        },
        snapshot: {
          updatedAt: iso(agent.updatedAt),
          fingerprint: fingerprintOf([
            agent.owner,
            agent.pausedAt,
            "host_revoked",
            agent.hostUserId,
          ]),
        },
        params: {},
      };
    }

    if (now - new Date(agent.createdAt).getTime() < AGENT_IDLE_DAYS * DAY_MS) {
      return {
        ok: false,
        reason: `Made less than ${AGENT_IDLE_DAYS} days ago`,
      };
    }

    // Independent reads, together. A failed read throws: never "idle".
    const [presence, reach, [proposal], [session], [run]] = await Promise.all([
      loadAgentPresence([subjectId]),
      resolveAgentReachMany([subjectId]),
      db
        .select({
          at: max(proposals.createdAt),
          // Shown: a personal request counts as activity and is not named.
          shown: drizzleSql<
            string | null
          >`max(${proposals.createdAt}) FILTER (WHERE NOT ${personalRequestSql()})`,
        })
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
    // A pull agent no runner ever served, its keys unused for the window.
    const neverServed =
      reach.get(subjectId) === "pull" &&
      !presence.get(subjectId)?.servedAt &&
      (lastCall === null ||
        now - Date.parse(lastCall) >= AGENT_IDLE_DAYS * DAY_MS);
    const seen = [lastCall, proposal?.at, session?.at, run?.at]
      .filter((v): v is Date | string => v !== null && v !== undefined)
      .map(iso)
      .sort();
    const lastActivity = seen.length > 0 ? seen[seen.length - 1]! : null;
    if (
      !neverServed &&
      lastActivity &&
      now - Date.parse(lastActivity) < AGENT_IDLE_DAYS * DAY_MS
    ) {
      return {
        ok: false,
        reason: `Active in the last ${AGENT_IDLE_DAYS} days`,
      };
    }
    const why = neverServed ? "never_served" : "idle";
    // Never served: the days are since its last call, not other activity.
    const idleSince =
      (neverServed ? lastCall : lastActivity) ?? iso(agent.createdAt);
    const at = (v: Date | string | null | undefined) => (v ? iso(v) : "never");
    return {
      ok: true,
      subjectName: agent.name?.trim() || agent.email,
      evidence: {
        createdAt: iso(agent.createdAt),
        lastActivityAt: lastActivity,
        facts: [
          { key: "why", value: why },
          {
            key: "daysIdle",
            value: Math.floor((now - Date.parse(iso(idleSince))) / DAY_MS),
          },
          { key: "lastCallAt", value: at(lastCall) },
          { key: "lastRequestAt", value: at(proposal?.shown) },
          { key: "lastSessionAt", value: at(session?.at) },
          { key: "lastRunAt", value: at(run?.at) },
          { key: "idleThresholdDays", value: AGENT_IDLE_DAYS },
        ],
      },
      snapshot: {
        updatedAt: iso(agent.updatedAt),
        // A pause, a resume, a new owner or any new activity moves it.
        fingerprint: fingerprintOf([
          agent.owner,
          agent.pausedAt,
          lastActivity,
          why,
        ]),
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
