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
 * WHAT IT ANSWERS: the agents on THIS computer that have work handed to
 * them (orient's `handedToYou`, the same read an agent's own orient makes)
 * and that the waker can start: THE wake rule (the hand-off roster,
 * `readAgentsForHandoff`, no second derivation) reads them `can_wake`, or
 * `awake` through a runner ({@link wakerMayStart}). The waker starts each
 * one's worker; it decides nothing here. With the "Wakes agents" switch off
 * the list is empty and says so (`wakesAgents: false`): the switch is the
 * person's.
 * THE LIST DECIDES BY SESSION, never by the agent's served stamp (finding
 * be72c0ea): a runner's stamp keeps an agent `awake` for
 * `PULL_LIVE_WINDOW_MS` after the process that made it is gone, and work
 * handed in that window waited for the stamp to lapse (16 Dec 2026: 13
 * minutes). Each session says whether a run of THAT agent is on it now
 * (`running`: a live `session_runners` row of the agent, 0497), so the waker
 * skips a session already being run and starts the others: dedupe per
 * session, not per agent. An agent `awake` through a runner that a run is
 * on now, on ANY session, is left out: it is busy, not gone, and its worker
 * (one the waker did not start, a service worker) takes the next session
 * after; a `--once` worker started per hand would only exit
 * (`agentsWithLiveRun`, the rule "nobody is running it" reads). Nothing
 * starts twice from synap-cli 1.13.1 on: the waker never starts a second
 * worker of an agent it already runs, and a `--once` worker exits when
 * another worker of the agent runs on the computer (`planWakes`,
 * `holdAgentWorker`). The pod's minimum CLI (`CLI_MIN_VERSION`, 1.13.0 on
 * 16 Dec 2026) is what refuses an older waker once it is raised past 1.13.1.
 * Each session also says when the agent was last put on it (`handedAt`) and,
 * for a session to resume, since when it is quiet (`quietSince`), as orient
 * gives them to the worker: the waker sees a re-hand (finding caf1e9cf).
 * And when the newest input for the agent reached it (`signalAt`: an answer,
 * the owner's words, a hand-off post, a decided proposal): the waker wakes
 * an agent whose run there ended when it moves (finding f426e7ef).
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
 *   GET /computers/me/wakes/wait?waitSeconds=<1-90>&since=<iso>
 *                             → the same list + { wait }
 *
 * THE LONG-POLL (plan c9b5b7ac D2a), on its own path like
 * `/focus-sessions/:id/answers/wait` so only it is untimed by the request
 * guard (`long_poll`): the change feed's third scope, `computer`
 * (`waitForComputerWakes`, the loop `synap_wait_for_answer` runs). The same
 * list, answered as soon as it has news for the waker after `since` (new
 * input or a new hand on a session nobody runs, an event THE wake rule rings
 * for its agent, or the list itself changing), else at the timeout, with
 * `wait` {status, nextSince, waitedSeconds}. Same key check, same list, same
 * floor: the set is this list's sessions, read as the computer's person.
 * Each list read of the wait renews the lease (throttled per key) and
 * re-reads the computer's row, so the computer reads online while it waits
 * and a "Wakes agents" switch turned off is news, never missed.
 *
 * Checks a hub scope (`hub-protocol.read`, every computer key holds it) and,
 * because the poll stamps the key (`apiKeys.workerServedAt`), refuses a
 * stale device session like every Hub door that writes a key row. A scoped
 * (grant) key is refused by the fence (`grant-door-fence.ts`): no grant makes
 * a key a computer's waker. Described in the OpenAPI reference
 * ({@link ComputerWakesSchema}): a machine protocol, not an agent-facing tool.
 */

import { and, db, eq, isSeenOnlyRunner } from "@synap/database";
import { users } from "@synap/database/schema";
import {
  MACHINE_AGENT_TYPE,
  WORK_PROTOCOLS,
  computerTakesOf,
} from "@synap-core/types/agents";
import { cliOutdatedRefusal } from "../../../services/cli-minimum.js";
import { readSessionWorkProtocols } from "../../../services/agent-dispatch/work-fit.js";
import {
  hasScope,
  logger,
  refuseStaleDeviceSession,
  type HubHono,
  type HubVariables,
} from "./_shared.js";
import type { Context } from "hono";
import { z } from "@hono/zod-openapi";
import { registerOpenApi } from "./_codecs/_register.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  CliOutdatedSchema,
  ComputerWakeViewSchema,
} from "./_codecs/computer.js";
import { computerWakeView } from "../../../services/machine-roster.js";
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
import { agentsWithLiveRun } from "../../../services/agent-dispatch/nobody-running.js";
import {
  WAIT_MAX_SECONDS,
  waitForComputerWakes,
  type ComputerWakeRead,
} from "../../../services/focus-sessions/wait-for-answers.js";

/**
 * Whether this computer's waker may start an agent of the roster: THE wake
 * rule reads it `can_wake`, or `awake` through a runner (`how: "runner"`)
 * whose template can start it. The second is a runner's stamp, not a process
 * running now: the stamp outlives the run that made it, so it never hides
 * handed work from the waker. The sessions decide (`running`), not the stamp;
 * the route then leaves out such an agent while a run of it is live anywhere
 * (`agentsWithLiveRun`).
 */
export function wakerMayStart(a: {
  wake: { state: string; how: string | null };
  template: { wake: unknown } | null;
}): boolean {
  if (a.wake.state === "can_wake") return true;
  return (
    a.wake.state === "awake" && a.wake.how === "runner" && !!a.template?.wake
  );
}

/** What `GET /computers/me/wakes` answers (200). */
const ComputerWakesSchema = z
  .object({
    computer: ComputerWakeViewSchema,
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
        wake: z.object({ state: z.enum(["can_wake", "awake"]) }).passthrough(),
        sessions: z.array(
          z.object({
            id: z.string(),
            resume: z.literal(true).optional(),
            running: z.boolean(),
            /** When the agent was last put on the session (ISO, pod clock). */
            handedAt: z.string().optional(),
            /** A session to resume: its newest activity, else when it went quiet. */
            quietSince: z.string().nullable().optional(),
            /**
             * When the newest input for the agent reached the session (an
             * answer, the owner's words, a hand-off post, a decided proposal;
             * ISO, pod clock), null when none: a run that ended before it is
             * woken again.
             */
            signalAt: z.string().nullable().optional(),
          })
        ),
      })
    ),
    unreadable: z.array(z.string()),
    why: z.string().optional(),
  })
  .openapi("ComputerWakes");

/**
 * What `GET /computers/me/wakes/wait` answers (200): the same list, and how
 * the wait ended. `changed` = it has news for the waker; `timeout` = nothing
 * new. Pass `nextSince` back as `since`.
 */
const ComputerWakesWaitSchema = ComputerWakesSchema.extend({
  wait: z.object({
    status: z.enum(["changed", "timeout"]),
    nextSince: z.string(),
    waitedSeconds: z.number().int(),
  }),
}).openapi("ComputerWakesWait");

/** The long-poll's query (no `waitSeconds`: the default wait, 50 s). */
const ComputerWakesWaitQuerySchema = z.object({
  waitSeconds: z.coerce.number().int().min(1).max(WAIT_MAX_SECONDS).optional(),
  since: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "since must be an ISO date")
    .optional(),
});

type HubContext = Context<{ Variables: HubVariables }>;

/** The calling computer's row (both routes): its person and its settings. */
async function readMachine(machineUserId: string) {
  const [machine] = await db
    .select({
      id: users.id,
      name: users.name,
      owner: users.createdByUserId,
      meta: users.agentMetadata,
    })
    .from(users)
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    )
    .limit(1);
  return machine;
}
type MachineRow = NonNullable<Awaited<ReturnType<typeof readMachine>>>;

const notAComputer = (c: HubContext) =>
  c.json(
    {
      code: "NOT_A_COMPUTER",
      error: "Only a connected computer's own key reads which agents to wake.",
    },
    403
  );

const unavailable = (c: HubContext) =>
  c.json(
    {
      code: "ROSTER_UNAVAILABLE",
      error: "The agents could not be read. Try again.",
    },
    503
  );

/**
 * Who may call either route, then the lease: a computer's own key of its own
 * person, refused before a row is read otherwise. The lease stamp and the
 * device report come first; a CLI below the minimum is refused AFTER them.
 * Each handler refuses a stale device session itself, before this (the
 * credential-doors tripwire reads that call in the handler).
 */
async function admitWaker(c: HubContext): Promise<
  | Response
  | {
      machine: MachineRow;
      owner: string;
      keyId: string;
      said: string;
    }
> {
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
  const machine = agentUserId ? await readMachine(agentUserId) : undefined;
  if (!machine || !machine.owner || machine.owner !== userId) {
    return notAComputer(c);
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

  // Below the minimum: refused AFTER the lease (online and out of date).
  const outdated = cliOutdatedRefusal(header);
  if (outdated) {
    const computer = computerWakeView({
      id: machine.id,
      name: machine.name,
      agentMetadata: machine.meta,
    });
    return c.json({ ...outdated, computer }, 426);
  }
  return { machine, owner: machine.owner, keyId, said };
}

/** One read of the list: the plain poll's answer, and each list read of a wait. */
async function readWakeList(
  c: HubContext,
  machine: MachineRow,
  owner: string
): Promise<ComputerWakeRead<object, Response>> {
  const computer = computerWakeView({
    id: machine.id,
    name: machine.name,
    agentMetadata: machine.meta,
  });
  const wakesAgents = wakesAgentsOf(machine.meta);
  const takes = computerTakesOf(machine.meta) ?? [...WORK_PROTOCOLS];
  if (!wakesAgents) {
    return {
      ok: true,
      wakesAgents: false,
      sessions: [],
      list: {
        computer,
        wakesAgents: false,
        takes,
        leaseMs: WAKE_LEASE_MS,
        agents: [],
        unreadable: [],
        why: 'Turn on "Wakes agents" for this computer in pod admin › Computers.',
      },
    };
  }

  // The installed templates are read ONCE per poll: the roster (its wake
  // rule and what each agent may be handed) and the runners' reopen door
  // below both read them.
  let roster, installed;
  try {
    installed = await loadInstalledAgentTemplates();
    roster = await readAgentsForHandoff(owner, {
      installedTemplates: installed,
    });
  } catch (err) {
    logger.warn(
      { err, machineId: machine.id },
      "computer wakes: roster unreadable"
    );
    return { ok: false, failure: unavailable(c) };
  }
  const mine = roster.agents.filter(
    (a) => a.computer?.agentUserId === machine.id && wakerMayStart(a)
  );
  const handedTo = [];
  const unreadable: string[] = [];
  // Each agent's handed read is its own (orient's, one per agent of this
  // computer), and the agents `awake` through a runner that a run is on
  // now, anywhere, are ONE grouped read: all read together, never one after
  // another. A busy one is left out (its worker takes the next session); a
  // failed busy read fails the poll (503), never "nobody is busy".
  const awake = mine
    .filter((a) => a.wake.state === "awake")
    .map((a) => a.agentUserId);
  const [handedReads, busy] = await Promise.all([
    Promise.all(mine.map((a) => readHandedToYou(owner, a.agentUserId))),
    agentsWithLiveRun(awake).catch((err: unknown) => {
      logger.warn(
        { err, machineId: machine.id },
        "computer wakes: live runs unreadable"
      );
      return null;
    }),
  ]);
  if (!busy) {
    return { ok: false, failure: unavailable(c) };
  }
  for (const [i, a] of mine.entries()) {
    if (busy.has(a.agentUserId)) continue;
    const handed = handedReads[i]!;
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
    return { ok: false, failure: unavailable(c) };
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
          (r) =>
            r.live && !isSeenOnlyRunner(r) && r.agentUserId === a.agentUserId
        ),
        ...(s.handedAt ? { handedAt: s.handedAt } : {}),
        ...(s.resume ? { quietSince: s.quietSince ?? null } : {}),
        ...(s.signalAt !== undefined ? { signalAt: s.signalAt } : {}),
      })),
    }));
  return {
    ok: true,
    wakesAgents: true,
    sessions: agents.flatMap((a) =>
      a.sessions.map((s) => ({ ...s, agentUserId: a.agentUserId }))
    ),
    list: {
      computer,
      wakesAgents: true,
      takes,
      leaseMs: WAKE_LEASE_MS,
      agents,
      unreadable,
    },
  };
}

export function registerComputerWakesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/computers/me/wakes",
    tags: ["Computers"],
    summary: "Which agents this computer's waker starts now",
    description:
      "A connected computer's own key only (the device-flow key). Each call is the waker's poll and stamps its lease. Answers the agents on this computer that it can start (can wake, or awake through a runner) and that have work handed to them, each session saying whether a run of that agent is on it now; an empty list with `wakesAgents: false` while the person's \"Wakes agents\" switch is off.",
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
    const caller = await admitWaker(c);
    if (caller instanceof Response) return caller;
    const read = await readWakeList(c, caller.machine, caller.owner);
    return read.ok ? c.json(read.list) : read.failure;
  });

  registerOpenApi(app, {
    method: "get",
    path: "/computers/me/wakes/wait",
    tags: ["Computers"],
    summary: "Wait until this computer's waker has news",
    description:
      'The long-poll of `GET /computers/me/wakes`: the same caller (a connected computer\'s own key only), the same lease, the same list. Answers as soon as there is news for the waker after `since` (new input or a new hand on a session nobody runs, an event the wake rule rings for its agent, the list itself changing, the "Wakes agents" switch turned), else after `waitSeconds` (1-90, default 50). The lease is renewed while it waits; `wait.nextSince` is the next `since`.',
    request: { query: ComputerWakesWaitQuerySchema },
    responses: {
      200: {
        description: "The agents to start, and how the wait ended",
        schema: ComputerWakesWaitSchema,
      },
      400: { description: "Invalid query", schema: ErrorSchema },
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
  app.get("/computers/me/wakes/wait", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    const caller = await admitWaker(c);
    if (caller instanceof Response) return caller;
    const q = ComputerWakesWaitQuerySchema.safeParse({
      waitSeconds: c.req.query("waitSeconds"),
      since: c.req.query("since"),
    });
    if (!q.success) {
      return c.json(
        {
          code: "BAD_REQUEST",
          error: "Invalid query",
          details: q.error.flatten(),
        },
        400
      );
    }
    const out = await waitForComputerWakes<object, Response>({
      userId: caller.owner,
      since: q.data.since ? new Date(q.data.since) : null,
      timeoutSeconds: q.data.waitSeconds,
      signal: c.req.raw.signal,
      // Each list read renews the lease and re-reads the computer's row: its
      // switch and what it takes may change during the wait.
      read: async () => {
        await recordWorkerServed(caller.keyId, caller.said);
        const machine = await readMachine(caller.machine.id);
        if (!machine || machine.owner !== caller.owner) {
          return { ok: false, failure: notAComputer(c) };
        }
        return readWakeList(c, machine, caller.owner);
      },
    });
    if (out.status === "failed") return out.failure;
    return c.json({
      ...out.list,
      wait: {
        status: out.status,
        nextSince: out.nextSince,
        waitedSeconds: out.waitedSeconds,
      },
    });
  });
}
