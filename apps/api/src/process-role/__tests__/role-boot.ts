/**
 * Boot one process role's background starters and move an entity in it
 * (finding 89d03b7b). Shared by `split-reactors-{api,worker,all}.test.ts`:
 * the reactor registry is process-global, so each role boots in its own test
 * file (vitest gives each file a fresh module graph).
 *
 * Each test file installs, before anything loads (vi.hoisted):
 *   - a fake pg-boss on the global slot @synap/events reads
 *     (`__synap_pg_boss__`), whose `send` it spies on;
 *   - @synap/jobs with its pg-boss doors (start, queues, workers, crons)
 *     replaced by spies, the rest real;
 *   - the startup hooks, update read and heal watch replaced, so no starter
 *     touches a database, a file or a timer.
 * What runs for real: the starters table, @synap/api, @synap/events'
 * registry and fan-out, and every reactor's registration.
 */
import type { ProcessRole } from "@synap/jobs";
import { scanReactorRegistrations } from "./reactor-registrations.js";

/** The reactors the finding is about: @synap/jobs', registered by api. */
export const JOBS_REACTORS = ["hold-resume", "reactions", "waits"] as const;

export interface BootResult {
  started: string[];
  errors: unknown[];
}

/** Run the role's listening phase, as index.ts does in serve()'s callback. */
export async function bootListening(role: ProcessRole): Promise<BootResult> {
  const { startBackground } = await import("../background-starters.js");
  const errors: unknown[] = [];
  const log = {
    info() {},
    warn() {},
    debug() {},
    error(obj: unknown) {
      errors.push(obj);
    },
  };
  const started = await startBackground(
    { role, localMode: false, log, boss: { started: false } },
    "listening"
  );
  return { started, errors };
}

/** The reactor ids registered in THIS process, in registration order. */
export async function registeredReactorIds(): Promise<string[]> {
  const { getReactors } = await import("@synap/events");
  return getReactors().map((r) => r.id);
}

/** Every reactor id the source defines (derived, deduplicated). */
export function reactorIdsInSource(): string[] {
  return [
    ...new Set(scanReactorRegistrations().registrations.map((r) => r.id)),
  ];
}

/**
 * An entity status move, delivered in this process through the ONE emitter
 * a move's dispatch calls (`emitLifecycleTransition`). Its log row counts as
 * written (`progress.eventId`), and every reactor but the jobs ones counts
 * as delivered, so nothing here reads or writes a database.
 */
export async function moveEntityInThisProcess() {
  const { emitLifecycleTransition, getReactors } =
    await import("@synap/events");
  const transitionId = "7f1c2a40-0000-4000-8000-000000000001";
  const others = getReactors()
    .map((r) => r.id)
    .filter((id) => !(JOBS_REACTORS as readonly string[]).includes(id));
  const now = new Date().toISOString();
  return emitLifecycleTransition(
    {
      transitionId,
      subjectType: "entity",
      subjectId: "7f1c2a40-0000-4000-8000-000000000002",
      entityId: "7f1c2a40-0000-4000-8000-000000000002",
      profileSlug: "task",
      role: null,
      facetId: null,
      property: "status",
      from: "todo",
      to: "doing",
      fromCategory: "open",
      category: "active",
      actorKind: "human",
      actorClass: "human",
      appId: null,
      userId: "7f1c2a40-0000-4000-8000-000000000003",
      agentUserId: null,
      sessionId: null,
      reason: null,
      staleExpected: false,
      proposalId: null,
      workspaceId: "7f1c2a40-0000-4000-8000-000000000004",
      occurredAt: now,
      recordedAt: now,
      backdated: false,
      hold: null,
    },
    {},
    {
      eventId: transitionId,
      delivered: others.flatMap((id) => [`transition:${id}`, `update:${id}`]),
    }
  );
}
