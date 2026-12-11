/**
 * "Who can take my work, and on which computer?" — the roster an AI reads
 * before handing work to an agent ("start this session on my devbox").
 *
 * Nothing here is a second derivation. Every fact is read from the door that
 * already owns it:
 *   - WHO is visible   `queryAgentUsers` (the `agentUsers.list` floor; app
 *                      agents are already excluded there);
 *   - last seen        `loadAgentPresence` (the newest key use, and the
 *                      computer label on that same key; `servedAt`, the
 *                      newest call a process running the agent made);
 *   - reach + binding  `loadAgentDispatchSummaries` (THE reach rule, a broken
 *                      binding as `error`, never as "not bound");
 *   - may it take it   `namedVerdicts` — `route()`'s selector rung, batched,
 *                      with `HAND_OFF_ACCEPT`. So `canTakeYourWork` is exactly
 *                      what a hand-off naming this agent would be told;
 *   - template + wake  `resolveAgentTemplate` (the one template seam: the
 *                      agent's link, else its type, to an installed agent
 *                      template, else the built-in registry) and
 *                      `deriveAgentWake` (THE wake rule) over the facts above.
 *
 * `handOff` previews what a hand-off FROM THE CALLING AGENT would do right now:
 * the route's answer first (`blocked` when it cannot take the work), then the
 * ONE governance resolver's dry run for the gate's own write
 * (`focus_session.assign_agent`, door "chat" — what `gateAgentHandOff` asks
 * `checkPermissionOrPropose`): auto → `direct`, propose → `asks_you`, deny →
 * `blocked`. When it would propose, the calling agent's PROPOSAL LIMIT is read
 * with the gate's own pair (`countPendingAgentProposals` + `agentProposalCap`,
 * what `createProposal` checks): at the limit the hand-off is refused, so it
 * reads `blocked` with the refusal's own sentence. What the preview cannot
 * see: the session's space (it previews pod-wide, `workspaceId: null` — a
 * space-scoped rule may answer differently).
 *
 * Computers are not rows: an agent of type `machine` is the computer itself.
 * They are listed once under `computers`, with how many listed agents run on
 * each. An agent's computer is its `host_user_id` (the machine it runs on),
 * and only that: the label of the key it was last seen on ("MacBook-Pro")
 * has no principal behind it, so it is the agent's `lastSeenOn`, never a
 * computer row (29 Nov 2026). An agent on no computer is moved onto one
 * (`agentUsers.move`, `POST /computers/me/agents/move`).
 *
 * A failed read throws — "nobody can take it" and "could not tell" are
 * different answers.
 */

import { db, inArray, users } from "@synap/database";
import { dryRunAgentGovernanceDecision } from "@synap/database/agent-governance";
import {
  agentProposalCap,
  agentProposalLimitLine,
  countPendingAgentProposals,
} from "../../utils/permission-check.js";
import {
  MACHINE_AGENT_TYPE,
  resolveAgentLaunch,
  type AgentLaunchRef,
  type AgentReach,
  type AgentTemplateRef,
  type AgentWake,
  type WorkProtocol,
} from "@synap-core/types/agents";
import {
  plainComputerName,
  type ComputerBelongsTo,
} from "@synap-core/types/computers";
import { queryAgentUsers } from "../../routers/agent-users.js";
import { loadAgentPresence, nobodyRunsOf } from "../agent-presence.js";
import { machineName } from "../machine-roster.js";
import { actorComputer } from "../actor-computer.js";
import { loadAgentDispatchSummaries } from "./agent-binding.js";
import { deriveAgentWake, resolveAgentTemplate } from "./agent-wake.js";
import {
  loadInstalledAgentTemplates,
  type InstalledAgentTemplate,
} from "../agent-templates/installed.js";
import { listAgentDuties } from "../agent-duties.js";
import { readAllowedWork } from "./work-fit.js";
import type { AgentDuty } from "@synap-core/types/agents";
import {
  computerWakerOf,
  loadWakerSeenAt,
  wakesAgentsOf,
} from "../computer-waker.js";
import {
  HAND_OFF_ACCEPT,
  namedVerdicts,
  routeRefusalLine,
  type RouteRefusal,
} from "./route.js";

export { PULL_LIVE_WINDOW_MS } from "../agent-presence.js";

export interface HandoffComputer {
  /**
   * The computer's own principal. Always set since 29 Nov 2026: a key
   * label is no computer (it is the agent's `lastSeenOn`). Kept nullable
   * for the readers typed against the older shape.
   */
  agentUserId: string | null;
  name: string;
  /**
   * Whose computer it is (`users.computer_belongs_to`, 0388): `person`,
   * `agent` or `shared`. `null` on a row written before 0388.
   */
  belongsTo: ComputerBelongsTo | null;
}

/** What a hand-off from the calling agent would do right now. */
export type HandOffPreview = "direct" | "asks_you" | "blocked";

export interface HandoffAgent {
  agentUserId: string;
  name: string | null;
  agentType: string | null;
  /**
   * What it is FOR: its duty (`users.agent_role`, a slug of the pod's duty
   * catalog, 0469) with the catalog's name and sentence, so another agent
   * can hand work "to my reviewer" without guessing from names. `null` =
   * General, the engine's own agent. A value the catalog no longer lists
   * shows its slug, never null.
   */
  duty: { slug: string; label: string; sentence: string | null } | null;
  /** The computer it runs on (`host_user_id`); null = it runs on none. */
  computer: HandoffComputer | null;
  /**
   * Where its key was last seen: the computer name that key carries
   * (`api_keys.instance_label`, without `.local`). Something a client sent,
   * not where it runs — never a computer of the roster. null = never seen,
   * or the key named no computer.
   */
  lastSeenOn: string | null;
  reach: AgentReach;
  /** What `route()` admits when a hand-off NAMES this agent for you. */
  canTakeYourWork: boolean;
  /** Why not, in `route()`'s words; `null` when it can. */
  whyNot: RouteRefusal | null;
  /**
   * pull: a runner served it within `PULL_LIVE_WINDOW_MS` (`nobodyRuns ===
   * false`; a key used by a conversation is not a runner); dispatch: its
   * binding resolves without an error; pod: the pod runs it itself.
   */
  live: boolean;
  paused: boolean;
  lastSeenAt: string | null;
  /**
   * The newest call a process RUNNING this agent made (`X-Synap-Runner`,
   * 0385); `null` = no runner ever said so. A pull agent's `live` reads it.
   */
  servedAt: string | null;
  /**
   * A pull agent on a computer that nothing runs now: `true` = a runner served
   * it, but not within `PULL_LIVE_WINDOW_MS`; `false` = served within it;
   * `null` = not measured (no runner ever stamped any of its keys) or not
   * applicable (a dispatch or pod agent, or a pull agent on no computer):
   * `false` is never said of an agent nobody measured. A presence fact, never
   * a route refusal.
   */
  nobodyRuns: boolean | null;
  /**
   * The command that opens this agent on its `computer`, rendered by the pod
   * from its harness's launch template, the installed template's over the
   * floor's (`resolveAgentLaunch`); `null` when
   * its harness has none. Never a command an agent wrote.
   */
  open: AgentLaunchRef | null;
  /**
   * The agent template it is an instance of (`resolveAgentTemplate`); `null`
   * when its type names none. `version: null` = built in, not from the catalog.
   */
  template: AgentTemplateRef | null;
  /**
   * Can the pod get it working now (`deriveAgentWake`, THE wake rule): awake,
   * can_wake (with `how`), or cant_wake with the one reason. A pull agent
   * nothing runs reads `can_wake` only when its computer's waker holds the
   * wake lease and its "Wakes agents" switch is on (`computer-waker.ts`).
   */
  wake: AgentWake;
  /**
   * The work it may be handed (`readAllowedWork`: its template's `accepts` ∩
   * its computer's `takes`, decision a47cab7b): a session hand-off fits when
   * the session's protocol (`sessionWorkProtocol`) is in it, else the
   * hand-off is refused `wrong_work`.
   */
  allowedWork: WorkProtocol[];
  /** direct = lands on the roster now; asks_you = the person approves first. */
  handOff: HandOffPreview;
  /** Why it asks or is blocked (the resolver's or the route's words). */
  handOffReason: string | null;
}

export interface HandoffRoster {
  agents: HandoffAgent[];
  computers: Array<HandoffComputer & { agents: number }>;
}

export async function readAgentsForHandoff(
  userId: string,
  opts: {
    /** The agent that would do the handing (the MCP key's agent). */
    callerAgentUserId?: string | null;
    now?: Date;
    /** The installed templates, when the caller already read them (one read per request). */
    installedTemplates?: readonly InstalledAgentTemplate[];
  } = {}
): Promise<HandoffRoster> {
  const now = opts.now ?? new Date();
  const caller = opts.callerAgentUserId ?? null;
  const visible = await queryAgentUsers({ userId }, undefined);
  const ids = visible.map((r) => r.id);
  const identity = ids.length
    ? await db
        .select({
          id: users.id,
          agentType: users.agentType,
          templateSlug: users.agentTemplateSlug,
          hostUserId: users.hostUserId,
          role: users.agentRole,
        })
        .from(users)
        .where(inArray(users.id, ids))
    : [];
  const kindOf = new Map(identity.map((r) => [r.id, r]));
  const isMachine = (id: string) =>
    kindOf.get(id)?.agentType === MACHINE_AGENT_TYPE;

  const agentRows = visible.filter((r) => !isMachine(r.id));
  const agentIds = agentRows.map((r) => r.id);

  // The machines to name: every visible one, plus any machine an agent points
  // at that the roster did not list (its name is already public on the
  // agent: "Claude Code on devbox").
  const hostIds = [
    ...new Set(
      agentIds
        .map((id) => kindOf.get(id)?.hostUserId)
        .filter((h): h is string => !!h)
    ),
  ];
  const machineIds = [
    ...new Set([
      ...visible.filter((r) => isMachine(r.id)).map((r) => r.id),
      ...hostIds,
    ]),
  ];
  const machineRows = machineIds.length
    ? await db
        .select({
          id: users.id,
          name: users.name,
          agentMetadata: users.agentMetadata,
          createdByUserId: users.createdByUserId,
          belongsTo: users.computerBelongsTo,
        })
        .from(users)
        .where(inArray(users.id, machineIds))
    : [];
  const machineNameOf = new Map(
    machineRows.map((m) => [m.id, machineName(m)] as const)
  );
  const belongsToOf = new Map(
    machineRows.map((m) => [m.id, m.belongsTo ?? null] as const)
  );
  const wakesAgentsOfMachine = new Map(
    machineRows.map((m) => [m.id, wakesAgentsOf(m.agentMetadata)] as const)
  );

  // The installed templates, read ONCE: the wake rule and the work fit below
  // both read them.
  const installedRead = opts.installedTemplates
    ? Promise.resolve(opts.installedTemplates)
    : loadInstalledAgentTemplates();
  const [
    presence,
    dispatch,
    verdicts,
    gate,
    installedTemplates,
    wakerSeenAt,
    duties,
    allowedWork,
  ] = await Promise.all([
    loadAgentPresence(agentIds, now),
    loadAgentDispatchSummaries(agentIds),
    namedVerdicts({ ownerId: userId, accept: HAND_OFF_ACCEPT }, agentIds),
    // A person staffing their own session is never gated (agent-hand-off.ts).
    caller
      ? dryRunAgentGovernanceDecision({
          db,
          userId,
          agentUserId: caller,
          workspaceId: null,
          subjectType: "focus_session",
          action: "assign_agent",
          door: "chat",
        })
      : null,
    installedRead,
    loadWakerSeenAt(machineIds),
    // The duty catalog names each agent's duty — its default personality,
    // a pod-wide one or its person's own (0504); a failed read never costs
    // the roster (the slug still shows).
    agentRows.some((r) => kindOf.get(r.id)?.role)
      ? listAgentDuties(undefined, { ownerUserId: userId }).catch(
          (): AgentDuty[] => []
        )
      : Promise.resolve<AgentDuty[]>([]),
    // What each may be handed, from the templates above and the computers
    // already read (every agent's host is among `machineRows`): no second read.
    installedRead.then((installed) =>
      readAllowedWork(agentIds, {
        installed,
        hostMeta: new Map(machineRows.map((m) => [m.id, m.agentMetadata])),
      })
    ),
  ]);
  const dutyOf = (role: string | null | undefined) => {
    if (!role) return null;
    const d = duties.find((x) => x.slug === role);
    return d
      ? { slug: d.slug, label: d.label, sentence: d.sentence }
      : { slug: role, label: role, sentence: null };
  };

  // At its proposal limit the caller's proposed hand-off is REFUSED, not
  // asked — the gate's own pair, read only when the gate would propose.
  const atLimit =
    caller && gate?.outcome === "propose"
      ? await Promise.all([
          countPendingAgentProposals(caller),
          agentProposalCap(caller),
        ]).then(([pending, cap]) =>
          pending >= cap
            ? `${agentProposalLimitLine(cap, null)} Handing off now files a request to raise this limit for the person's review.`
            : null
        )
      : null;

  const agents: HandoffAgent[] = agentRows.map((r) => {
    const seen = presence.get(r.id);
    const hostId = kindOf.get(r.id)?.hostUserId ?? null;
    // THE attribution order: its host computer, else where its key was last
    // seen — which is `lastSeenOn`, never a computer (29 Nov 2026: a key
    // label listed as a computer showed one Mac twice and linked agents to
    // computers they do not run on).
    const named = actorComputer({
      hostName: hostId ? machineNameOf.get(hostId) : null,
      keyLabel: seen?.hostLabel,
    });
    const computer: HandoffComputer | null =
      named?.source === "host" && hostId
        ? {
            agentUserId: hostId,
            name: named.name,
            belongsTo: belongsToOf.get(hostId) ?? null,
          }
        : null;
    const lastSeenOn = plainComputerName(seen?.hostLabel) || null;
    const summary = dispatch.get(r.id);
    const reach = summary?.reach ?? "pull";
    const lastSeenAt = seen?.lastSeenAt ?? null;
    const servedAt = seen?.servedAt ?? null;
    // Presence reads where it RAN: its computer, else the computer its key
    // was last seen on. The wake rule reads only its HOST computer: a key's
    // label is not a computer, and nothing there can start it (an agent on no
    // computer is `no_computer`: its fix is moving it onto one).
    const ranSomewhere = !!computer || !!lastSeenOn;
    const nobodyRuns = nobodyRunsOf({
      reach,
      onComputer: ranSomewhere,
      servedAt,
      now,
    });
    // pull: a RUNNER serves it (decision 99fec634: live = a runner serves
    // it), never "its key was used": an interactive conversation on the same
    // identity takes no handed work.
    const live =
      reach === "dispatch"
        ? !!summary?.binding && !summary.binding.error
        : reach === "pull"
          ? nobodyRuns === false
          : true;
    const whyNot = verdicts.get(r.id)?.refusal ?? null;
    const resolved = resolveAgentTemplate(
      {
        agentType: kindOf.get(r.id)?.agentType,
        templateSlug: kindOf.get(r.id)?.templateSlug,
      },
      installedTemplates
    );
    const template: AgentTemplateRef | null = resolved
      ? {
          slug: resolved.slug,
          label: resolved.label,
          version: resolved.version,
          wake: resolved.wake,
          run: resolved.run,
        }
      : null;
    const paused = r.pausedAt != null;
    const wake = deriveAgentWake({
      reach,
      paused,
      // The same health `live` reads for a dispatch agent.
      bindingBroken: reach === "dispatch" && !live,
      nobodyRuns,
      template: resolved,
      onComputer: !!hostId,
      // What can start it: its host computer's waker (plan v2 slice 4), the
      // wake lease + the "Wakes agents" switch; `null` = no waker ever ran there.
      waker: hostId
        ? computerWakerOf(
            {
              wakerSeenAt: wakerSeenAt.get(hostId) ?? null,
              wakesAgents: wakesAgentsOfMachine.get(hostId) ?? false,
            },
            now
          )
        : null,
    });
    // An agent adding ITSELF is joining, not a hand-off: never gated.
    const preview: { handOff: HandOffPreview; handOffReason: string | null } =
      whyNot
        ? { handOff: "blocked", handOffReason: routeRefusalLine(whyNot, "It") }
        : !gate || r.id === caller || gate.outcome === "auto"
          ? { handOff: "direct", handOffReason: null }
          : atLimit
            ? { handOff: "blocked", handOffReason: atLimit }
            : {
                handOff: gate.outcome === "propose" ? "asks_you" : "blocked",
                handOffReason: gate.reason,
              };
    return {
      agentUserId: r.id,
      name: r.name,
      agentType: kindOf.get(r.id)?.agentType ?? null,
      duty: dutyOf(kindOf.get(r.id)?.role),
      computer,
      lastSeenOn,
      reach,
      canTakeYourWork: whyNot === null,
      whyNot,
      live,
      paused,
      lastSeenAt,
      servedAt,
      nobodyRuns,
      open: resolveAgentLaunch({
        agentType: kindOf.get(r.id)?.agentType,
        templates: installedTemplates,
      }),
      template,
      wake,
      allowedWork: allowedWork.get(r.id) ?? [],
      ...preview,
    };
  });

  // Ready first (can take it AND live), then can take it, then the rest;
  // most recently seen first inside each.
  const rank = (a: HandoffAgent) => (a.canTakeYourWork ? (a.live ? 0 : 1) : 2);
  agents.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "")
  );

  // YOUR computers — the machines you approved (`listMachines`' floor), so
  // "my devbox" never matches a teammate's — each with how many listed
  // agents run on it. A key's label is no computer (29 Nov 2026): it is the
  // agent's `lastSeenOn`, and an agent on no computer counts on none.
  const computers = new Map<string, HandoffComputer & { agents: number }>();
  for (const m of machineRows) {
    if (m.createdByUserId !== userId) continue;
    computers.set(m.id, {
      agentUserId: m.id,
      name: machineNameOf.get(m.id)!,
      belongsTo: m.belongsTo ?? null,
      agents: 0,
    });
  }
  for (const a of agents) {
    // An agent on a machine that is not yours: not one of your computers.
    const c = a.computer?.agentUserId
      ? computers.get(a.computer.agentUserId)
      : undefined;
    if (c) c.agents += 1;
  }

  return { agents, computers: [...computers.values()] };
}
