/**
 * The IoC slot through which an output step reaches the door report
 * (@synap/api `access/step-door-report.ts`): it counts what the step's rule
 * would have answered beside what the step did, and refuses nothing.
 *
 * WHY A SLOT: `@synap/api` depends on `@synap/jobs`, so jobs never imports
 * api (the `session-outcome-door.ts` inversion). apps/api fills it at boot.
 *
 * Unfilled, the step just runs: a report is never a reason to stop a write.
 */

export interface StepAtDoor {
  outputType: string;
  /** The step's config, its templates resolved. */
  input: Record<string, unknown>;
  // ── Who the run is judged for (`resolveAutomationPrincipal`) ──
  ownerId: string;
  /** The agent whose ladder judges the run's writes; absent: the owner's. */
  agentUserId?: string | null;
  sessionId?: string | null;
  /** The automation asks before it writes (`automationAsksFirst`). */
  asksFirst: boolean;
}

type StepOutput = Record<string, unknown>;

/** Runs the step once, and returns or throws exactly what it did. */
export type DoorReporter = (
  step: StepAtDoor,
  run: () => Promise<StepOutput>
) => Promise<StepOutput>;

let reporter: DoorReporter | null = null;

export function registerDoorReporter(r: DoorReporter): void {
  reporter = r;
}

/** Test seam: forget the registered reporter. */
export function resetDoorReporterForTests(): void {
  reporter = null;
}

export function throughDoorReporter(
  step: StepAtDoor,
  run: () => Promise<StepOutput>
): Promise<StepOutput> {
  return reporter ? reporter(step, run) : run();
}
