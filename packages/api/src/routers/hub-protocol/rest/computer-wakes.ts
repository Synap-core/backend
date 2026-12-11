/**
 * Hub Protocol REST — a computer's WAKER (plan v2 slice 4; finding 252fef7b).
 *
 *   GET /computers/me/wakes   → { computer, wakesAgents, leaseMs, agents[], unreadable[] }
 *                             | 426 { code: "cli_outdated", minimum, current, computer }
 *
 * WHO MAY CALL: a COMPUTER (`users.agent_type = 'machine'`, the device-flow
 * key) of its own person, like `/box-runs/*`. Any other caller is refused
 * before a row is read.
 *
 * THE CALL IS THE LEASE: every read stamps the computer's key as its waker
 * (`X-Synap-Runner: synap-waker/<v>`, the per-key stamp `worker-served.ts`
 * owns), BEFORE the roster is read, so the answer already counts this waker
 * `online` (`computer-waker.ts`, {@link WAKE_LEASE_MS}).
 *
 * WHAT IT ANSWERS: the agents on THIS computer that THE wake rule reads
 * `can_wake` (the hand-off roster, `readAgentsForHandoff`, no second
 * derivation) AND that have work handed to them (orient's `handedToYou`, the
 * same read an agent's own orient makes). The waker starts each one's worker;
 * it decides nothing here. With the "Wakes agents" switch off the list is
 * empty and says so (`wakesAgents: false`): the switch is the person's.
 * Each session says whether a run of THAT agent is on it now (`running`: a
 * live `session_runners` row of the agent, 0497), so the waker skips a
 * session already being run and starts the others: dedupe per session, not
 * per agent.
 * A waker whose CLI is below the pod's minimum (`X-Synap-Runner:
 * synap-waker/<v>`, `cliOutdatedRefusal`, plan d8d386c6 §2) is answered 426
 * `cli_outdated` AFTER its lease is stamped: its computer reads online and
 * out of date (the wake rule's `cli_outdated`), never offline. The answer
 * still carries `computer`, so a computer set to "Update automatically"
 * updates itself.
 * Every answer says how its person set the computer (`computer.autoUpdate`,
 * `computer.trustedFolders`: the folders added to what its worker trusts
 * beside its own folder and work root, `[]` = none; plan d8d386c6 §3).
 * It also says what the computer TAKES (`takes`, its `agentMetadata.takes`,
 * every work protocol when absent; decision a47cab7b) and leaves out each
 * session whose work protocol the agent may not be handed there (its
 * template's `accepts` ∩ the computer's `takes`, `work-fit.ts`): the waker
 * never starts a run the worker would refuse.
 *
 * Checks a hub scope (`hub-protocol.read`, every computer key holds it) and,
 * because the poll stamps the key (`apiKeys.workerServedAt`), refuses a
 * stale device session like every Hub door that writes a key row. A scoped
 * (grant) key is refused by the fence (`grant-door-fence.ts`): no grant makes
 * a key a computer's waker. Described in the OpenAPI reference
 * ({@link ComputerWakesSchema}): a machine protocol, not an agent-facing tool.
 */

import { and, db, eq } from "@synap/database";
import { users } from "@synap/database/schema";
import {
  CLI_OUTDATED,
  MACHINE_AGENT_TYPE,
  WORK_PROTOCOLS,
  computerAutoUpdateOf,
  computerTakesOf,
  computerTrustedFoldersOf,
} from "@synap-core/types/agents";
import { cliOutdatedRefusal } from "../../../services/cli-minimum.js";
import { readSessionWorkProtocols } from "../../../services/agent-dispatch/work-fit.js";
import {
  hasScope,
  logger,
  refuseStaleDeviceSession,
  type HubHono,
} from "./_shared.js";
import { z } from "@hono/zod-openapi";
import { registerOpenApi } from "./_codecs/_register.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { readAgentsForHandoff } from "../../../services/agent-dispatch/agents-for-handoff.js";
import { loadInstalledAgentTemplates } from "../../../services/agent-templates/installed.js";
import { readHandedToYou } from "../../../services/discover/start-here.js";
import {
  WAKE_LEASE_MS,
  wakesAgentsOf,
} from "../../../services/computer-waker.js";
import {
  RUNNER_HEADER,
  WAKER_RUNNER,
  recordWorkerServed,
  workerRunnerVersion,
} from "../../../services/worker-served.js";
import { recordDeviceReport } from "../../../services/fleet/devices.js";
import { loadSessionRunnersFor } from "../../../services/focus-sessions/session-runners.js";

/** The computer, as every answer of the poll names it. */
const WakesComputerSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  /** "Update automatically": update the CLI itself when it is out of date. */
  autoUpdate: z.boolean(),
  /** The folders its person added to what it trusts (`[]` = none added). */
  trustedFolders: z.array(z.string()),
});

/** What a waker below the minimum CLI is answered (426). */
const CliOutdatedSchema = z
  .object({
    code: z.literal(CLI_OUTDATED),
    error: z.string(),
    minimum: z.string(),
    current: z.string(),
    computer: WakesComputerSchema,
  })
  .openapi("CliOutdated");

/** What `GET /computers/me/wakes` answers (200). */
const ComputerWakesSchema = z
  .object({
    computer: WakesComputerSchema,
    wakesAgents: z.boolean(),
    /** The work protocols this computer takes (every one when it sets none). */
    takes: z.array(z.enum(WORK_PROTOCOLS)),
    leaseMs: z.number().int(),
    agents: z.array(
      z.object({
        agentUserId: z.string(),
        name: z.string().nullable(),
        agentType: z.string().nullable(),
        template: z.unknown().nullable(),
        wake: z.object({ state: z.literal("can_wake") }).passthrough(),
        sessions: z.array(
          z.object({
            id: z.string(),
            resume: z.literal(true).optional(),
            running: z.boolean(),
          })
        ),
      })
    ),
    unreadable: z.array(z.string()),
    why: z.string().optional(),
  })
  .openapi("ComputerWakes");

export function registerComputerWakesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/computers/me/wakes",
    tags: ["Computers"],
    summary: "Which agents this computer's waker starts now",
    description:
      "A connected computer's own key only (the device-flow key). Each call is the waker's poll and stamps its lease. Answers the agents on this computer that can wake and have work handed to them; an empty list with `wakesAgents: false` while the person's \"Wakes agents\" switch is off.",
    responses: {
      200: { description: "The agents to start", schema: ComputerWakesSchema },
      401: { description: "Unauthorized", schema: ErrorSchema },
      403: {
        description: "Not this computer's own key, or no hub-protocol.read",
        schema: ErrorSchema,
      },
      426: {
        description:
          "Its Synap CLI is older than this pod takes: run `synap update` on it",
        schema: CliOutdatedSchema,
      },
      503: { description: "The agents could not be read", schema: ErrorSchema },
    },
  });
  app.get("/computers/me/wakes", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        {
          code: "SCOPE_REQUIRED",
          error: "Insufficient scope: hub-protocol.read required",
        },
        403
      );
    }
    const agentUserId = c.get("agentUserId") as string | undefined;
    const userId = c.get("userId") as string | undefined;
    const keyId = c.get("apiKeyId") as string | undefined;
    if (!userId || !keyId) {
      return c.json({ code: "UNAUTHORIZED", error: "Unauthorized" }, 401);
    }
    const [machine] = agentUserId
      ? await db
          .select({
            id: users.id,
            name: users.name,
            owner: users.createdByUserId,
            meta: users.agentMetadata,
          })
          .from(users)
          .where(
            and(
              eq(users.id, agentUserId),
              eq(users.agentType, MACHINE_AGENT_TYPE)
            )
          )
          .limit(1)
      : [];
    if (!machine || !machine.owner || machine.owner !== userId) {
      return c.json(
        {
          code: "NOT_A_COMPUTER",
          error:
            "Only a connected computer's own key reads which agents to wake.",
        },
        403
      );
    }

    // The lease first: this read is the waker's poll. Its own version when
    // it says one; the read itself names it the waker either way.
    const header = c.req.header(RUNNER_HEADER);
    const said =
      header &&
      header.trim().startsWith(`${WAKER_RUNNER}`) &&
      workerRunnerVersion(header) !== undefined
        ? header
        : WAKER_RUNNER;
    await recordWorkerServed(keyId, said);
    // The poll is also the computer reporting: its device's report time
    // moves. Never fails the poll.
    await recordDeviceReport({
      machineUserId: machine.id,
      reporter: "waker",
    });

    const computer = {
      id: machine.id,
      name: machine.name ?? null,
      autoUpdate: computerAutoUpdateOf(machine.meta),
      trustedFolders: computerTrustedFoldersOf(machine.meta),
    };
    // Below the minimum: refused AFTER the lease (online and out of date).
    const outdated = cliOutdatedRefusal(header);
    if (outdated) return c.json({ ...outdated, computer }, 426);

    const wakesAgents = wakesAgentsOf(machine.meta);
    const takes = computerTakesOf(machine.meta) ?? [...WORK_PROTOCOLS];
    if (!wakesAgents) {
      return c.json({
        computer,
        wakesAgents: false,
        takes,
        leaseMs: WAKE_LEASE_MS,
        agents: [],
        unreadable: [],
        why: 'Turn on "Wakes agents" for this computer in pod admin › Computers.',
      });
    }

    // The installed templates are read ONCE per poll: the roster (its wake
    // rule and what each agent may be handed) and the runners' reopen door
    // below both read them.
    let roster, installed;
    try {
      installed = await loadInstalledAgentTemplates();
      roster = await readAgentsForHandoff(machine.owner, {
        installedTemplates: installed,
      });
    } catch (err) {
      logger.warn(
        { err, machineId: machine.id },
        "computer wakes: roster unreadable"
      );
      return c.json(
        {
          code: "ROSTER_UNAVAILABLE",
          error: "The agents could not be read. Try again.",
        },
        503
      );
    }
    const mine = roster.agents.filter(
      (a) =>
        a.computer?.agentUserId === machine.id && a.wake.state === "can_wake"
    );
    const handedTo = [];
    const unreadable: string[] = [];
    for (const a of mine) {
      const handed = await readHandedToYou(machine.owner, a.agentUserId);
      if (!("items" in handed)) {
        // "unavailable" is a failed read, said; "paused" / "bound" cannot be
        // can_wake (the roster already refused them), so they never land here.
        if (handed.status === "unavailable") unreadable.push(a.agentUserId);
        continue;
      }
      if (handed.items.length === 0) continue;
      handedTo.push({ a, items: handed.items });
    }
    // Which of those sessions a run of the agent is on now: ONE read of their
    // runners. And whether each fits the agent here: what it may be handed
    // is the roster's (`allowedWork`: its template's accepts ∩ this
    // computer's takes), so ONE read of the sessions' work keys is all that
    // is left. A failed read fails the poll (503), never "nothing runs" or
    // "it fits".
    const sessionIds = handedTo.flatMap((h) => h.items.map((s) => s.id));
    const reads = await Promise.all([
      loadSessionRunnersFor(sessionIds, { templates: installed }),
      readSessionWorkProtocols(sessionIds),
    ]).catch((err: unknown) => {
      logger.warn(
        { err, machineId: machine.id },
        "computer wakes: runners or work fit unreadable"
      );
      return null;
    });
    if (!reads) {
      return c.json(
        {
          code: "ROSTER_UNAVAILABLE",
          error: "The agents could not be read. Try again.",
        },
        503
      );
    }
    const [runners, protocols] = reads;
    // A session whose protocol the agent may not be handed here is left out;
    // one whose row was not found keeps its place (the worker reads it).
    const fits = (allowed: readonly string[], sessionId: string) => {
      const work = protocols.get(sessionId);
      return !work || allowed.includes(work);
    };
    const agents = handedTo
      .map(({ a, items }) => ({
        a,
        items: items.filter((s) => fits(a.allowedWork, s.id)),
      }))
      .filter(({ items }) => items.length > 0)
      .map(({ a, items }) => ({
        agentUserId: a.agentUserId,
        name: a.name,
        agentType: a.agentType,
        template: a.template,
        wake: a.wake,
        sessions: items.map((s) => ({
          id: s.id,
          ...("resume" in s && s.resume ? { resume: true as const } : {}),
          running: (runners.get(s.id) ?? []).some(
            (r) => r.live && r.agentUserId === a.agentUserId
          ),
        })),
      }));
    return c.json({
      computer,
      wakesAgents: true,
      takes,
      leaseMs: WAKE_LEASE_MS,
      agents,
      unreadable,
    });
  });
}
