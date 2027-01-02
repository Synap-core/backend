/**
 * Hosted verbs (plan b647769e §3.2, plan 64072312 U8): a recipe of a tool
 * INSTALLED on one of the person's computers, run there by the host runner
 * (`synap worker`) with nobody at the keyboard, asked through the pod: a
 * person's Run, an agent (through the capability gate), a playbook step.
 *
 *   plan    ← `planRecipeRun`, read-only: choose the computer
 *             (`chooseRecipeComputer`: where the tool is installed and
 *             checked), check the recipe and its values against the
 *             installation's APPROVED manifest, check each input file is one
 *             the person can read. Run when an agent's run is FILED
 *             (`recipeRunRefusalAtFiling`) and again by the queue.
 *   queue   ← `computer.run_recipe` (builtin verb, post-gate): the plan, then
 *             a host job of kind `verb` on that installation. Only that
 *             computer can lease it.
 *   lease   ← `leaseHostJob`: each input file becomes a signed GET minted at
 *             THIS lease for the job's owner (`leaseInputs`); a file gone or no
 *             longer readable fails the run with the reason.
 *   uploads ← `POST /host-jobs/:id/uploads`: each output through the box
 *             runs' lane (`requestAgentUpload`), minted for the REQUESTER.
 *   finish  ← `finishHostJob` → `storeVerbFiles`: each uploaded output is
 *             stored as the requester's file (`finalizeAgentUpload`), and the
 *             job's evidence names it. The asking session hears it.
 *
 * The host job IS the run's record: steps, masked log, files. The capability
 * call answers `{status: "queued", hostJobId}` (`isQueuedHostVerbResult`), so
 * nothing reads a queued run as done.
 *
 * A READ recipe is waited for (Libraries P3, founder decision D4): its answer
 * is what it prints (the runner sends its stdout as the finish's `output`),
 * and `awaitHostVerbRun` waits up to {@link READ_RECIPE_WAIT_MS} for it. Done
 * in time: `{status: "done", output, timing}`. Not yet: the queued answer with
 * `stillRunning`, its `hostJobId` the handle to read it later.
 */

import { refuseInCheck } from "../capabilities/check-scope.js";
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  accountRefusalMessage,
  db,
  readPodChoiceSetting,
  refusesAccountOf,
} from "@synap/database";
import { resolveCeiling } from "@synap/database/agent-governance";
import {
  cpCatalogCache,
  HOST_JOB_STATUSES,
  hostJobs,
  installations,
  users,
  type HostJobRow,
  type HostJobStatus,
} from "@synap/database/schema";
import type {
  HostJobFile,
  HostJobInputFile,
  HostJobStoredFile,
} from "@synap-core/types/host-jobs";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import {
  COMPUTER_FILES_CAPABILITY,
  normalizeRecipeValues,
  recipeEffect,
  type Recipe,
} from "@synap-core/types/capability-manifest";
import { listPersonsComputers } from "../installations/request-installation.js";
import type { ComputerRef } from "../installations/installations.js";
import type { RunStatus, UnifiedRun } from "../runs/types.js";
import { hostJobReadStatus, installationHealth } from "./host-jobs.js";
import {
  chooseRecipeComputer,
  fileIdsOf,
  HOSTED_VERB_INPUT_URL_SECONDS,
  inputFileName,
  manifestRecipes,
  recipeFingerprint,
  recipeReadVerdict,
  recipeValuesProblem,
  RUN_RECIPE_VERB,
  RUNNABLE_HEALTH,
  type RecipeReadRefusal,
  type RecipeRunCandidate,
} from "./hosted-verb-rules.js";
import { rankByTerms } from "../../utils/term-match.js";

const logger = createLogger({ module: "hosted-verbs" });

// ── The queued answer ───────────────────────────────────────────────────────

/** What a queued hosted verb run hands back as the capability run's result. */
export interface HostVerbQueuedResult {
  status: "queued";
  hostJobId: string;
  computer: { id: string; name: string };
  capabilityKey: string;
  recipe: string;
  message: string;
  /** A read recipe waited for and not finished yet: `hostJobId` is the handle. */
  stillRunning?: true;
}

/**
 * How long a READ recipe's run is waited for before the call answers with its
 * handle (founder decision D4, 30 Nov 2026: "waits up to 10 s, then returns a
 * handle").
 */
export const READ_RECIPE_WAIT_MS = 10_000;

/** How often a wait looks at the row without a wake-up (a finish seen by another process). */
const READ_RECIPE_WAIT_TICK_MS = 500;

/** A read recipe's run that finished inside the wait (or was read later by its handle). */
export interface HostVerbDoneResult {
  status: "done";
  hostJobId: string;
  computer: { id: string; name: string };
  capabilityKey: string;
  recipe: string;
  /**
   * What the recipe printed: its JSON when it printed one JSON value, else
   * the text. `null` when it printed nothing (or the runner predates read
   * answers: synap-cli sends stdout from feat/read-recipe-output on).
   */
  output: unknown;
  /** The runner cut what was printed at its cap: `output` is the text, not JSON. */
  truncated?: true;
  /**
   * Measured on the job: `pickupMs` = queued → leased (how long the
   * computer took to take it), `runMs` = leased → finished.
   */
  timing: { pickupMs: number | null; runMs: number | null };
}

/** True for the result of a read recipe's run that finished in the wait. */
export function isDoneHostVerbResult(
  result: unknown
): result is HostVerbDoneResult {
  return (
    !!result &&
    typeof result === "object" &&
    (result as { status?: unknown }).status === "done" &&
    typeof (result as { hostJobId?: unknown }).hostJobId === "string"
  );
}

/** True for the result a queued hosted verb run hands back (not yet performed). */
export function isQueuedHostVerbResult(
  result: unknown
): result is HostVerbQueuedResult {
  return (
    !!result &&
    typeof result === "object" &&
    (result as { status?: unknown }).status === "queued" &&
    typeof (result as { hostJobId?: unknown }).hostJobId === "string"
  );
}

/** One room line in the asking session; never fails the run. */
async function roomNotice(
  sessionId: string | null,
  content: string,
  key: string
): Promise<void> {
  if (!sessionId) return;
  try {
    const { postSessionNotice } =
      await import("../agent-dispatch/binding-call.js");
    await postSessionNotice(sessionId, content, key);
  } catch (err) {
    logger.warn({ err, sessionId }, "hosted verb: room notice not posted");
  }
}

// ── Queue ───────────────────────────────────────────────────────────────────

export interface QueueRecipeRunInput {
  /** The person: owner of the computer, the files and the run. */
  userId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  workspaceId?: string | null;
  proposalId?: string | null;
  /** The verb that asked (`computer.run_recipe`'s skill row), when known. */
  skillId?: string | null;
  capabilityKey: string;
  recipe: string;
  values: Record<string, unknown>;
  /** A computer as the caller names it ("mac", its name or id). */
  computer?: string | null;
  /**
   * Set when the run was let through WITHOUT the person's approval because
   * it is a read (`recipeRunRead`): the fingerprint of the recipe that was
   * checked. The recipe queued must be that one, or nothing is queued: a
   * recipe the person updated in between is checked again by asking again.
   */
  expectRecipe?: string | null;
  /**
   * The library this run ADDS a file to (`library.add`, services/libraries/
   * add.ts): kept on the job's spec, so the finish counts the add on that
   * library once (`recordLibraryAdd`).
   */
  libraryAdd?: string | null;
  /**
   * A TEMPORARY pod file this add relays to the computer (`library.add`
   * with `source: { fileId, temporary: true }`): kept on the job's spec, so
   * the finish deletes it once the engine confirmed the row
   * (`releaseRelayFile`), and the expiry sweep finds it otherwise.
   */
  relayFile?: string | null;
}

export type QueueRecipeRunResult =
  | { ok: true; job: HostJobRow; result: HostVerbQueuedResult }
  | { ok: false; code: string; error: string };

/** What a plan reads: the person, the tool, the recipe, its values, the computer, the space. */
export type PlanRecipeRunInput = Pick<
  QueueRecipeRunInput,
  "userId" | "workspaceId" | "capabilityKey" | "recipe" | "values" | "computer"
>;

/** A run that can be queued now: where, which recipe, with which values. */
export interface RecipeRunPlan {
  candidate: RecipeRunCandidate;
  computer: ComputerRef;
  recipe: Recipe;
  /** The values in the form stored on the job (`normalizeRecipeValues`). */
  values: Record<string, unknown>;
  workspaceId: string | null;
}

export type PlanRecipeRunResult =
  | { ok: true; plan: RecipeRunPlan }
  | {
      ok: false;
      code: string;
      error: string;
      /**
       * With no computer named: another installation the run could still be
       * sent to (whatever its health now) has the recipe and takes these
       * values. Set on `UNKNOWN_RECIPE` and `BAD_PARAMS` only.
       */
      fitsAnotherComputer?: boolean;
    };

/** This approved manifest has the recipe, and the values fill it. */
function recipeFits(
  manifest: Record<string, unknown>,
  name: string,
  values: Record<string, unknown>
): boolean {
  const recipe = manifestRecipes(manifest).find((r) => r.name === name);
  return (
    !!recipe &&
    recipeValuesProblem(recipe, normalizeRecipeValues(recipe, values)) === null
  );
}

/**
 * Everything `queueRecipeRun` checks before it queues, and nothing it writes:
 * the ONE check of a recipe run, called by the queue (the approval of an
 * agent's run, a person's Run) and by `recipeRunRefusalAtFiling` when an
 * agent's run is FILED, so a run that cannot apply is refused to the agent
 * instead of failing after the person's yes (proposals 768f3e27, recipe
 * "range-cut" absent from the approved media-ffmpeg; 3a1876af, a value of the
 * wrong type; 10-11 Nov). One function, so the two can never disagree:
 * `filing-and-approval-share-the-check.test.ts`.
 *
 * A refusal is a fact read (`{ ok: false, code }`); a read that fails throws,
 * and the filing door files as before on a throw.
 */
export async function planRecipeRun(
  input: PlanRecipeRunInput
): Promise<PlanRecipeRunResult> {
  // A computer is a person's own account too (`refusesAccountOf`).
  if (refusesAccountOf(input.userId))
    return {
      ok: false,
      code: "ACCOUNT_OF_ANOTHER",
      error: accountRefusalMessage(),
    };
  const rows = await db
    .select()
    .from(installations)
    .where(
      and(
        eq(installations.userId, input.userId),
        eq(installations.capabilityKey, input.capabilityKey),
        ne(installations.status, "removed")
      )
    );
  const now = new Date();
  const candidates: RecipeRunCandidate[] = rows.map((r) => {
    const h = installationHealth(r, now);
    return {
      installationId: r.id,
      machineUserId: r.machineUserId,
      status: r.status,
      health: h.health,
      healthDetail: h.detail,
      verifiedAt: r.verifiedAt,
      manifest: r.manifest ?? {},
    };
  });
  const computers = await listPersonsComputers(input.userId);
  const choice = chooseRecipeComputer({
    capabilityKey: input.capabilityKey,
    candidates,
    computers,
    ref: input.computer ?? null,
  });
  if (!choice.ok) return choice;
  const { candidate, computer } = choice;
  // The computer is chosen by health NOW; with none named, the approval may
  // choose another, whose approved version can differ.
  const fitsAnotherComputer =
    !input.computer?.trim() &&
    candidates.some(
      (c) =>
        c.installationId !== candidate.installationId &&
        computers.some((k) => k.id === c.machineUserId) &&
        recipeFits(c.manifest, input.recipe, input.values)
    );

  const recipes = manifestRecipes(candidate.manifest);
  const recipe = recipes.find((r) => r.name === input.recipe);
  if (!recipe) {
    // The recipes are the APPROVED version's (the manifest snapshot), never
    // the pod's today. A recipe the pod's current definition has needs that
    // update approved first (an update moves the snapshot, and asks); one it
    // does not have is not there to update to. The fix comes first, the list
    // last: an approval keeps ~180 characters of a reason.
    const { loadInstallableCapability } =
      await import("../installations/installations.js");
    const onPod = await loadInstallableCapability(input.capabilityKey);
    const podHasIt =
      !!onPod &&
      manifestRecipes(onPod.manifest).some((r) => r.name === input.recipe);
    const list =
      recipes.length > 0
        ? `Its recipes: ${recipes.map((r) => r.name).join(", ")}.`
        : "It declares no recipes.";
    return {
      ok: false,
      code: "UNKNOWN_RECIPE",
      fitsAnotherComputer,
      error: podHasIt
        ? `${input.capabilityKey} on ${computer.name}: its approved version has no recipe "${input.recipe}", the pod's current one has it. Ask for the update (synap_request_installation, action "update") and approve it. ${list}`
        : `${input.capabilityKey} on ${computer.name} has no recipe "${input.recipe}", and neither has the pod's ${input.capabilityKey}. ${list}`,
    };
  }
  // The values in the form the recipe is filled with (a time given as a
  // number of seconds is its string): what is checked here is what is stored
  // on the job, so the computer's runner receives what it renders.
  const values = normalizeRecipeValues(recipe, input.values);
  const problem = recipeValuesProblem(recipe, values);
  if (problem)
    return {
      ok: false,
      code: "BAD_PARAMS",
      error: problem,
      fitsAnotherComputer,
    };

  // The files a run makes land in a space (the upload door needs one): the
  // ask's, else the installation's.
  const workspaceId =
    input.workspaceId ??
    rows.find((r) => r.id === candidate.installationId)?.workspaceId ??
    null;
  const makesFiles = Object.values(recipe.params).some(
    (p) => p.type === "output"
  );
  if (makesFiles && !workspaceId) {
    return {
      ok: false,
      code: "NO_SPACE",
      error: `“${recipe.name}” makes files, and they need a space: pass workspaceId (the space the files go to).`,
    };
  }

  // Each input file must be one the person can read, with bytes, now; the
  // lease reads it again (it may be gone by then).
  const { readableFileEntity } = await import("../../routers/file-upload.js");
  for (const [param, ids] of Object.entries(fileIdsOf(recipe, values))) {
    for (const id of ids) {
      const readable = await readableFileEntity(input.userId, id);
      if (!readable.ok) {
        return {
          ok: false,
          code: "FILE_NOT_READABLE",
          error: `${param}: the file ${id} is ${readable.status === 404 ? "not found" : "not one you can read"}.`,
        };
      }
      if (!readable.entity.storageKey) {
        return {
          ok: false,
          code: "FILE_NOT_READABLE",
          error: `${param}: the file ${id} has no stored bytes.`,
        };
      }
    }
  }

  return {
    ok: true,
    plan: { candidate, computer, recipe, values, workspaceId },
  };
}

export async function queueRecipeRun(
  input: QueueRecipeRunInput
): Promise<QueueRecipeRunResult> {
  refuseInCheck("a job on a computer");
  const planned = await planRecipeRun(input);
  if (!planned.ok) return planned;
  const { candidate, computer, recipe, values, workspaceId } = planned.plan;
  if (input.expectRecipe && recipeFingerprint(recipe) !== input.expectRecipe) {
    return {
      ok: false,
      code: "RECIPE_CHANGED",
      error: `“${recipe.name}” (${input.capabilityKey}) on ${computer.name} changed after it was checked as a read, so it was not queued: run it again.`,
    };
  }

  const [job] = await db
    .insert(hostJobs)
    .values({
      kind: "verb",
      installationId: candidate.installationId,
      userId: input.userId,
      machineUserId: candidate.machineUserId,
      agentUserId: input.agentUserId ?? null,
      sessionId: input.sessionId ?? null,
      workspaceId,
      proposalId: input.proposalId ?? null,
      skillId: input.skillId ?? null,
      spec: {
        op: "verb",
        capabilityKey: input.capabilityKey,
        recipe: recipe.name,
        // What the approved recipe declares, for the runner (which may
        // confine a read) and for the read ceiling (`recipeRunRead`).
        ...(recipeEffect(recipe) === "read" ? { effect: "read" } : {}),
        // The runner sends the printed JSON back only when the recipe says so.
        ...(recipe.answer === "json" ? { answer: "json" } : {}),
        ...(input.libraryAdd ? { libraryAdd: input.libraryAdd } : {}),
        ...(input.relayFile ? { relayFile: input.relayFile } : {}),
      },
      parameters: values,
    })
    .returning();
  // An empty lease this computer holds open takes it now (long poll).
  const { signalHostJobQueued } = await import("./host-job-signals.js");
  signalHostJobQueued(candidate.machineUserId);
  const label = `“${recipe.name}” (${input.capabilityKey})`;
  await roomNotice(
    job!.sessionId,
    `Queued ${label} to run on ${computer.name}.`,
    `host-verb:${job!.id}:queued`
  );
  return {
    ok: true,
    job: job!,
    result: {
      status: "queued",
      hostJobId: job!.id,
      computer: { id: computer.id, name: computer.name },
      capabilityKey: input.capabilityKey,
      recipe: recipe.name,
      message: `Queued ${label} to run on ${computer.name}. It starts when ${computer.name} picks it up; its log and files come back on the run (host job ${job!.id}).`,
    },
  };
}

// ── Reads: the answer, waited for ──────────────────────────────────────────

/** What a finished read recipe's job printed, as its answer. */
export function readRecipeOutput(evidence: HostJobRow["evidence"]): {
  output: unknown;
  truncated?: true;
} {
  const out = (evidence as { output?: unknown } | null)?.output;
  const stdout =
    out && typeof out === "object"
      ? (out as { stdout?: unknown }).stdout
      : undefined;
  if (typeof stdout !== "string" || stdout.trim() === "")
    return { output: null };
  if ((out as { truncated?: unknown }).truncated === true)
    return { output: stdout, truncated: true };
  try {
    return { output: JSON.parse(stdout) };
  } catch {
    return { output: stdout };
  }
}

const msBetween = (a: Date | null, b: Date | null): number | null =>
  a && b ? Math.max(0, b.getTime() - a.getTime()) : null;

/**
 * The answer of the person's hosted verb run `hostJobId`, as it stands:
 * done (with what it printed), failed (with why), or still queued/running.
 * Null when it is not theirs or not a verb run.
 */
export async function readHostVerbAnswer(
  userId: string,
  hostJobId: string
): Promise<
  | { state: "done"; result: HostVerbDoneResult; job: HostJobRow }
  | { state: "failed"; error: string; job: HostJobRow }
  | { state: "open"; job: HostJobRow }
  | null
> {
  if (!isUuid(hostJobId)) return null;
  const [job] = await db
    .select()
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.id, hostJobId),
        eq(hostJobs.userId, userId),
        eq(hostJobs.kind, "verb")
      )
    )
    .limit(1);
  if (!job) return null;
  if (job.status === "done") {
    const [computer] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, job.machineUserId))
      .limit(1);
    const spec = job.spec as { recipe?: string; capabilityKey?: string };
    return {
      state: "done",
      result: {
        status: "done",
        hostJobId: job.id,
        computer: { id: job.machineUserId, name: computer?.name ?? "" },
        capabilityKey: spec.capabilityKey ?? "",
        recipe: spec.recipe ?? "",
        ...readRecipeOutput(job.evidence),
        timing: {
          pickupMs: msBetween(job.queuedAt, job.leasedAt),
          runMs: msBetween(job.leasedAt, job.finishedAt),
        },
      },
      job,
    };
  }
  if (job.status === "failed" || job.status === "stopped")
    return {
      state: "failed",
      error:
        job.status === "stopped"
          ? "The run was stopped."
          : (job.error ?? "The run failed (see its log)."),
      job,
    };
  return { state: "open", job };
}

/**
 * Wait for the person's hosted verb run to close, at most `ms`: a finish in
 * this process wakes it at once (`signalHostJobFinished`), and it looks at the
 * row every {@link READ_RECIPE_WAIT_TICK_MS} for one closed elsewhere. Answers
 * the run as it stands when the wait ends (`readHostVerbAnswer`).
 */
export async function awaitHostVerbRun(
  userId: string,
  hostJobId: string,
  ms: number = READ_RECIPE_WAIT_MS,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof readHostVerbAnswer>>> {
  const { waitForHostJobFinished } = await import("./host-job-signals.js");
  const deadline = Date.now() + ms;
  for (;;) {
    const now = await readHostVerbAnswer(userId, hostJobId);
    if (!now || now.state !== "open") return now;
    const left = deadline - Date.now();
    if (left <= 0 || signal?.aborted) return now;
    await waitForHostJobFinished(
      hostJobId,
      Math.min(left, READ_RECIPE_WAIT_TICK_MS),
      signal
    );
  }
}

/** The queued answer of a read still running when its wait ended: the handle. */
export function stillRunningResult(
  queued: HostVerbQueuedResult,
  waitedMs: number
): HostVerbQueuedResult {
  return {
    ...queued,
    stillRunning: true,
    message: `“${queued.recipe}” (${queued.capabilityKey}) is still running on ${queued.computer.name} after ${Math.round(waitedMs / 1000)} s. Its answer comes back on host job ${queued.hostJobId} (the run's page) and in the session room.`,
  };
}

// ── Reads: an agent's run that needs nobody's approval ─────────────────────

/** A run older than this is not counted as open by the read ceiling (a stalled run is never stored). */
const READ_RECIPE_OPEN_WINDOW_MS = 2 * 60 * 60 * 1000;

/** What `recipeRunRead` answers: run it now (this recipe, on this computer), or ask. */
export type RecipeRunRead =
  | { read: true; fingerprint: string; computerId: string }
  | { read: false; why: RecipeReadRefusal };

/**
 * Synap's own catalog recipe of this name for this capability, or null: the
 * OFFICIAL source's cached row only (a source the person added is never read
 * here), never a retired one, never a live fetch.
 */
async function officialRecipe(
  capabilityKey: string,
  name: string
): Promise<Recipe | null> {
  const [{ officialCatalogCondition }, { capabilityElementOf }] =
    await Promise.all([
      import("../capabilities/catalog-cache-query.js"),
      import("../capabilities/package-element.js"),
    ]);
  const [row] = await db
    .select({
      definition: cpCatalogCache.definition,
      retiredAt: cpCatalogCache.retiredAt,
    })
    .from(cpCatalogCache)
    .where(
      and(
        officialCatalogCondition(),
        eq(cpCatalogCache.kind, "capability"),
        eq(cpCatalogCache.slug, capabilityKey)
      )
    )
    .limit(1);
  if (!row?.definition || row.retiredAt) return null;
  const element = capabilityElementOf(row.definition);
  if (!element || typeof element !== "object") return null;
  return (
    manifestRecipes(element as Record<string, unknown>).find(
      (r) => r.name === name
    ) ?? null
  );
}

/**
 * May this AGENT's run, as planned (`planRecipeRun`), run at once without the
 * person's approval? The one rule is `recipeReadVerdict`; this reads what it
 * needs: Synap's catalog recipe, who approved the installed copy, the pod's
 * `governance.read_recipe_trust` setting, the agent's `read_recipe_open_runs`
 * limit and its read runs still open. A recipe that does not declare a read
 * is answered without a read.
 *
 * The answer pins what was checked: the computer, and the recipe's
 * fingerprint, which the queue checks again (`expectRecipe`).
 */
export async function recipeRunRead(input: {
  plan: RecipeRunPlan;
  capabilityKey: string;
  userId: string;
  agentUserId: string;
}): Promise<RecipeRunRead> {
  const { recipe, values, computer } = input.plan;
  if (recipeEffect(recipe) !== "read")
    return { read: false, why: "declared-write" };
  const [official, trust, ceiling, [installation]] = await Promise.all([
    officialRecipe(input.capabilityKey, recipe.name),
    readPodChoiceSetting(db, "governance.read_recipe_trust"),
    resolveCeiling({
      db,
      axis: "read_recipe_open_runs",
      agentUserId: input.agentUserId,
      workspaceId: input.plan.workspaceId,
    }),
    db
      .select({
        approvedAt: installations.approvedAt,
        approvedBy: installations.approvedBy,
      })
      .from(installations)
      .where(eq(installations.id, input.plan.candidate.installationId))
      .limit(1),
  ]);
  const open = await db
    .select({ id: hostJobs.id })
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.userId, input.userId),
        eq(hostJobs.agentUserId, input.agentUserId),
        eq(hostJobs.kind, "verb"),
        isNull(hostJobs.proposalId),
        inArray(hostJobs.status, ["queued", "leased", "running"]),
        sql`${hostJobs.spec}->>'effect' = 'read'`,
        gt(hostJobs.queuedAt, new Date(Date.now() - READ_RECIPE_OPEN_WINDOW_MS))
      )
    )
    .limit(Math.max(ceiling.value, 0));
  const verdict = recipeReadVerdict({
    recipe,
    values,
    official,
    trust,
    // The copy the run uses is the installation's snapshot, written with
    // its approval (`applyInstallationRequest`): approved there, by the
    // person whose computer it is, or it is not theirs.
    approvedByPerson:
      !!installation?.approvedAt && installation.approvedBy === input.userId,
    openReadRuns: open.length,
    ceiling: ceiling.value,
  });
  if (!verdict.read) return verdict;
  return {
    read: true,
    fingerprint: recipeFingerprint(recipe),
    computerId: computer.id,
  };
}

// ── Discovery: the recipes installed on the person's computers ─────────────

/** One recipe of a tool installed on one of the person's computers, ready to run. */
export interface InstalledRecipeMatch {
  /** "<recipe> on <computer>". */
  label: string;
  capability: string;
  recipe: string;
  description: string;
  computer: { id: string; name: string };
  /** The recipe's params as declared (type, required, default, description). */
  params: Record<string, unknown>;
  /** What to run: `synap_run_capability` with this verb and these parameters (fill `params`). */
  run: {
    verbId: typeof RUN_RECIPE_VERB;
    parameters: { capability: string; recipe: string; computer: string };
  };
  score: number;
}

/**
 * The recipes an intent's capabilities can run NOW on the person's computers.
 * `matches`: the recipes the query's words hit (name, then description),
 * ranked; `unmatched`: per tool and computer, the names of the other recipes
 * (an intent like edit_video holds 20 of them, and words are not the only way
 * to pick one). `error`: the read failed, never an empty answer.
 */
export type InstalledRecipes =
  | {
      matches: InstalledRecipeMatch[];
      unmatched: Array<{
        capability: string;
        computer: string;
        recipes: string[];
      }>;
    }
  | { error: string };

/**
 * The recipes each of these intents can run NOW on the person's computers.
 * Read from the person's INSTALLED and checked installations only (the same
 * runnable rule a run meets, `RUNNABLE_HEALTH`), never offered from the
 * catalog: a row here can run on that computer now.
 *
 * Which intents an installed tool serves is its capability's `provides`
 * (the intents of its skills, held equal by the catalog validator), read
 * from its catalog definition through the ONE reader (`declaredProvides`).
 * Not the intent index: a media tool's skills are instruction skills, which
 * the registry folds out of verbs on purpose (decision a739e6f6), so the
 * index never names them. A tool installed from a source other than Synap's
 * catalog is not read here (its definition is not in the official cache).
 *
 * Returns intent → recipes, only for the intents some installed tool serves;
 * a failed read answers `{error}` for every intent asked.
 */
export async function installedRecipesFor(input: {
  userId: string;
  intents: readonly string[];
  query: string;
  limit: number;
}): Promise<Map<string, InstalledRecipes>> {
  const out = new Map<string, InstalledRecipes>();
  if (input.intents.length === 0) return out;
  try {
    const rows = await db
      .select()
      .from(installations)
      .where(
        and(
          eq(installations.userId, input.userId),
          eq(installations.status, "installed")
        )
      );
    const now = new Date();
    const runnable = rows.filter((r) => {
      const h = installationHealth(r, now).health;
      return (
        h !== null &&
        RUNNABLE_HEALTH.includes(h) &&
        manifestRecipes(r.manifest ?? {}).length > 0
      );
    });
    if (runnable.length === 0) return out;
    const keys = new Set(runnable.map((r) => r.capabilityKey));
    const { queryCatalogCache } =
      await import("../capabilities/catalog-cache-query.js");
    const { declaredProvides } =
      await import("../capabilities/propose-intent-gap-install.js");
    const provides = new Map<string, string[]>();
    for (const entry of await queryCatalogCache({ kind: "capability" }))
      if (keys.has(entry.slug))
        provides.set(entry.slug, declaredProvides(entry) ?? []);
    const computers = await listPersonsComputers(input.userId);
    const nameOf = new Map(computers.map((c) => [c.id, c.name]));

    for (const intent of input.intents) {
      const candidates: Array<{
        row: (typeof runnable)[number];
        recipe: ReturnType<typeof manifestRecipes>[number];
        computer: string;
      }> = [];
      for (const row of runnable) {
        if (!(provides.get(row.capabilityKey) ?? []).includes(intent)) continue;
        const computer = nameOf.get(row.machineUserId);
        if (!computer) continue;
        for (const recipe of manifestRecipes(row.manifest ?? {}))
          candidates.push({ row, recipe, computer });
      }
      if (candidates.length === 0) continue;
      const ranked = rankByTerms(
        input.query,
        candidates,
        (c) => ({
          primary: c.recipe.name.replace(/-/g, " "),
          tertiary: c.recipe.description,
        }),
        { primary: "recipe", secondary: "-", tertiary: "description" }
      ).slice(0, input.limit);
      const hit = new Set(ranked.map((r) => r.item));
      const unmatched = new Map<
        string,
        { capability: string; computer: string; recipes: string[] }
      >();
      for (const c of candidates) {
        if (hit.has(c)) continue;
        const k = `${c.row.capabilityKey}@${c.row.machineUserId}`;
        const u = unmatched.get(k) ?? {
          capability: c.row.capabilityKey,
          computer: c.computer,
          recipes: [],
        };
        u.recipes.push(c.recipe.name);
        unmatched.set(k, u);
      }
      out.set(intent, {
        matches: ranked.map(({ item: c, score }) => ({
          label: `${c.recipe.name} on ${c.computer}`,
          capability: c.row.capabilityKey,
          recipe: c.recipe.name,
          description: c.recipe.description,
          computer: { id: c.row.machineUserId, name: c.computer },
          params: c.recipe.params,
          run: {
            verbId: RUN_RECIPE_VERB,
            parameters: {
              capability: c.row.capabilityKey,
              recipe: c.recipe.name,
              computer: c.computer,
            },
          },
          score,
        })),
        unmatched: [...unmatched.values()],
      });
    }
    return out;
  } catch (err) {
    logger.warn({ err }, "installed recipes not read");
    for (const intent of input.intents)
      out.set(intent, {
        error: "The recipes installed on your computers could not be read.",
      });
    return out;
  }
}

// ── Lease: the input files ──────────────────────────────────────────────────

/**
 * The input files of a leased `verb` job, as signed GETs minted now for the
 * job's owner. Refused (with the sentence the run fails with) when the recipe
 * is gone from the approved manifest or a file is no longer readable.
 */
export async function leaseInputs(
  job: Pick<HostJobRow, "userId" | "spec" | "parameters">,
  manifest: Record<string, unknown>
): Promise<
  | { ok: true; inputs: Record<string, HostJobInputFile[]> }
  | { ok: false; error: string }
> {
  // A built-in `computer-files` run (a location's folder) has no recipe in
  // the manifest and takes no pod file: the runner runs it itself.
  if ((job.spec as { builtin?: unknown }).builtin === COMPUTER_FILES_CAPABILITY)
    return { ok: true, inputs: {} };
  const name = (job.spec as { recipe?: unknown }).recipe;
  const recipe = manifestRecipes(manifest).find((r) => r.name === name);
  if (!recipe) {
    return {
      ok: false,
      error: `The approved manifest no longer declares the recipe "${String(name)}".`,
    };
  }
  const { signFileEntityUrl } = await import("../../routers/file-upload.js");
  const inputs: Record<string, HostJobInputFile[]> = {};
  for (const [param, ids] of Object.entries(
    fileIdsOf(recipe, job.parameters)
  )) {
    inputs[param] = [];
    for (const [i, id] of ids.entries()) {
      const signed = await signFileEntityUrl(job.userId, id, {
        expiresInSeconds: HOSTED_VERB_INPUT_URL_SECONDS,
      });
      if (!signed.ok) {
        return {
          ok: false,
          error: `${param}: the file ${id} can no longer be read (${signed.error}).`,
        };
      }
      inputs[param]!.push({
        fileEntityId: id,
        url: signed.body.url,
        expiresAt: signed.body.expiresAt,
        name: inputFileName(signed.entity.title, param, i),
        mimeType: signed.body.mimeType,
        size: signed.entity.size ?? null,
      });
    }
  }
  return { ok: true, inputs };
}

// ── Finish: the output files ────────────────────────────────────────────────

/**
 * Store the files a `verb` job's runner uploaded, as the REQUESTER's files
 * (the token was minted for them, `requestAgentUpload`). A file the runner
 * could not upload, or the door refused, is recorded with why: the evidence
 * never says "stored" for a file that is not.
 */
export async function storeVerbFiles(
  job: Pick<HostJobRow, "userId" | "agentUserId" | "sessionId" | "workspaceId">,
  files: readonly HostJobFile[]
): Promise<HostJobStoredFile[]> {
  const out: HostJobStoredFile[] = [];
  if (files.length === 0) return out;
  const { finalizeAgentUpload } = await import("../files/agent-upload.js");
  for (const f of files) {
    if (!f.uploadToken) {
      out.push({
        param: f.param,
        name: f.name,
        status: "missing",
        error: f.error ?? "The runner did not upload this file.",
      });
      continue;
    }
    try {
      // The scopes a box run's files are stored with (box-runs.ts): the
      // requester's own write, governed as theirs (an agent's may propose).
      const fin = await finalizeAgentUpload({
        userId: job.userId,
        ...(job.agentUserId ? { agentUserId: job.agentUserId } : {}),
        scopes: ["hub-protocol.read", "hub-protocol.write"],
        uploadToken: f.uploadToken,
        ...(job.sessionId ? { sessionId: job.sessionId } : {}),
        title: f.name,
      });
      const base = { param: f.param, name: f.name };
      out.push(
        !fin.ok
          ? { ...base, status: "refused", error: fin.error }
          : fin.status === "created"
            ? {
                ...base,
                status: "stored",
                fileEntityId: fin.fileEntityId,
                documentId: fin.documentId,
              }
            : fin.status === "proposed"
              ? {
                  ...base,
                  status: "proposed",
                  documentId: fin.documentId,
                  ...(fin.proposalId ? { proposalId: fin.proposalId } : {}),
                }
              : {
                  ...base,
                  status: "stored",
                  fileEntityId: fin.entityId,
                  documentId: fin.documentId,
                }
      );
    } catch (err) {
      logger.warn({ err, file: f.name }, "hosted verb file not stored");
      out.push({
        param: f.param,
        name: f.name,
        status: "refused",
        error: "The file door failed to store this file.",
      });
    }
  }
  return out;
}

/** The asking session hears how the run ended, with the files it made. */
export async function noticeVerbFinished(
  job: HostJobRow,
  computerName: string | null,
  files: readonly HostJobStoredFile[]
): Promise<void> {
  const spec = job.spec as { recipe?: string; capabilityKey?: string };
  const label = `“${spec.recipe ?? "recipe"}” (${spec.capabilityKey ?? "tool"})`;
  const where = computerName ? ` on ${computerName}` : "";
  const made = files
    .map((f) =>
      f.status === "stored"
        ? `${f.name} (file ${f.fileEntityId})`
        : f.status === "proposed"
          ? `${f.name} (waiting for your review${f.proposalId ? `, proposal ${f.proposalId}` : ""})`
          : `${f.name} NOT stored: ${f.error ?? f.status}`
    )
    .join(", ");
  const content =
    job.status === "done"
      ? `${label} finished${where}${made ? `: ${made}` : ""}.`
      : job.status === "stopped"
        ? `${label} was stopped${where}.`
        : `${label} failed${where}: ${job.error ?? "see the run's log"}.`;
  await roomNotice(job.sessionId, content, `host-verb:${job.id}:finished`);
}

// ── Runs: the hosted verb runs in the ONE runs read layer ───────────────────

function unifiedStatus(
  status: ReturnType<typeof hostJobReadStatus>
): RunStatus {
  switch (status) {
    case "done":
      return "completed";
    case "failed":
      return "failed";
    case "stopped":
      return "cancelled";
    default:
      return "running";
  }
}

function storedStatusesFor(status: RunStatus): HostJobStatus[] {
  return HOST_JOB_STATUSES.filter((s) => unifiedStatus(s) === status);
}

/** Where a hosted verb run stands, in one sentence. */
export function hostVerbRunSummary(
  row: Pick<HostJobRow, "status" | "leaseExpiresAt" | "evidence" | "error">,
  computerName: string | null,
  now: Date = new Date()
): string {
  const computer = computerName ?? "your computer";
  const status = hostJobReadStatus(row, now);
  switch (status) {
    case "queued":
      return `Waiting for ${computer} to pick it up`;
    case "leased":
      return `Starting on ${computer}`;
    case "running":
      return `Running on ${computer}`;
    case "stalled":
      return `Stalled: ${computer} stopped answering while it ran`;
    case "stopped":
      return "Stopped";
    case "done": {
      const files = (row.evidence?.files ?? []).filter(
        (f) => f.status === "stored" || f.status === "proposed"
      ).length;
      return files > 0
        ? `Finished on ${computer} · ${files} file${files === 1 ? "" : "s"}`
        : `Finished on ${computer}`;
    }
    case "failed":
      return row.error ?? "Failed";
  }
}

export function hostVerbRunAsUnifiedRun(
  row: HostJobRow,
  computerName: string | null,
  now: Date = new Date()
): UnifiedRun {
  const spec = row.spec as { recipe?: string; capabilityKey?: string };
  return {
    id: row.id,
    flowType: "capability",
    flowId: null,
    flowName: `${spec.recipe ?? "recipe"} (${spec.capabilityKey ?? "tool"})`,
    status: unifiedStatus(hostJobReadStatus(row, now)),
    startedAt: row.queuedAt,
    completedAt: row.finishedAt,
    lastActivityAt:
      row.status === "leased" || row.status === "running"
        ? row.lastHeartbeatAt
        : null,
    workspaceId: row.workspaceId,
    projectId: null,
    subjectEntityId: null,
    channelId: null,
    correlationId: null,
    replayOf: null,
    summary: hostVerbRunSummary(row, computerName, now),
    error: row.status === "failed" ? row.error : null,
    stopReason: null,
    triggeredBy: row.agentUserId ?? row.userId,
    stepsCompleted: null,
    stepsFailed: null,
    definitionVersion: null,
  };
}

async function computerNames(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name ?? ""]));
}

export interface HostVerbRunLens {
  workspaceId?: string;
  projectId?: string;
  subjectEntityId?: string;
  sessionId?: string;
  skillIds?: readonly string[];
  startedBefore?: Date;
}

/**
 * The person's hosted verb runs under the feed's lens, newest first. Read
 * floor = the owner (`host_jobs.user_id`). A project or subject lens
 * contributes nothing (a host job carries neither); a skill lens matches the
 * verb that queued the run.
 */
export async function listHostVerbRunsForFeed(
  userId: string,
  lens: HostVerbRunLens,
  limit: number,
  status?: RunStatus,
  exactRunId?: string
): Promise<UnifiedRun[]> {
  if (lens.projectId || lens.subjectEntityId) return [];
  if (lens.skillIds && lens.skillIds.length === 0) return [];
  if (exactRunId !== undefined && !isUuid(exactRunId)) return [];
  const stored = status ? storedStatusesFor(status) : null;
  if (stored && stored.length === 0) return [];
  const where: Array<SQL | undefined> = [
    eq(hostJobs.userId, userId),
    eq(hostJobs.kind, "verb"),
    exactRunId ? eq(hostJobs.id, exactRunId) : undefined,
    lens.workspaceId ? eq(hostJobs.workspaceId, lens.workspaceId) : undefined,
    lens.sessionId ? eq(hostJobs.sessionId, lens.sessionId) : undefined,
    lens.skillIds ? inArray(hostJobs.skillId, [...lens.skillIds]) : undefined,
    lens.startedBefore ? lt(hostJobs.queuedAt, lens.startedBefore) : undefined,
    stored ? inArray(hostJobs.status, stored) : undefined,
  ];
  const rows = await db
    .select()
    .from(hostJobs)
    .where(and(...where))
    .orderBy(desc(hostJobs.queuedAt))
    .limit(limit);
  const names = await computerNames(rows.map((r) => r.machineUserId));
  const now = new Date();
  return rows.map((r) =>
    hostVerbRunAsUnifiedRun(r, names.get(r.machineUserId) ?? null, now)
  );
}

/** One hosted verb run for the run page, or null when it is not the reader's. */
export async function loadHostVerbRunDetail(
  userId: string,
  id: string
): Promise<{
  run: UnifiedRun;
  job: HostJobRow;
  computerName: string | null;
} | null> {
  if (!isUuid(id)) return null;
  const [row] = await db
    .select()
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.id, id),
        eq(hostJobs.userId, userId),
        eq(hostJobs.kind, "verb")
      )
    )
    .limit(1);
  if (!row) return null;
  const names = await computerNames([row.machineUserId]);
  const computerName = names.get(row.machineUserId) ?? null;
  return {
    run: hostVerbRunAsUnifiedRun(row, computerName),
    job: row,
    computerName,
  };
}
