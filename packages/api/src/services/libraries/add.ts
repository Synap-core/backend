/**
 * `library.add` — the ONE door that adds an item to a library (Libraries
 * design b6ad886c, L2 of the library-recording wave). Its verb is a WRITE
 * (not in READ_ONLY_BUILTIN_VERBS): the capability door governs it like any
 * write, so a person's own key runs at once and an agent's call becomes one
 * proposal. This module runs AFTER that gate and never asks it again: a
 * computer library's write recipe is queued here (`queueRecipeRun`, the
 * door `computer.run_recipe`'s handler queues through), never through
 * `executeCapability` for `computer.run_recipe`, which would gate the same
 * add a second time and file a second proposal after the first approval.
 *
 *   - COMPUTER storage: the library's engine (a capability installed on the
 *     computer its `location` names) adds a file that is already on that
 *     computer, under `<location>/_incoming/`. Its recipe is the role's
 *     `addVerb`, else `library-add`; the plan must show it declares itself a
 *     write (`recipeEffect`), anything else is refused with why. The recipe
 *     receives `{location, path, meta}`: `path` relative to `_incoming/` (no
 *     `..`, no absolute path, no backslash), `meta` a JSON object as a string.
 *     The door waits up to 10 s; past that it answers `added: false` with the
 *     `hostJobId` that `library.add_status` reads.
 *   - POD storage: an existing entity the caller can read becomes an item of
 *     the library (`part_of`), through the governed relation door as the
 *     person (the outer gate already decided the add). No file bytes here:
 *     a file reaches the pod through `store_file` first.
 *   - PROVIDER storage: not added (`added: false` and why).
 *
 * What the engine printed: one JSON object, `{row: {key, title, kind, values,
 * location: {path}}, itemCount?, added?}` or the row itself; `{error}` on
 * failure; `added: false` when it added nothing. A done job that sent back no
 * answer (a runner that predates write answers) is `added: false`, never a
 * success. A computer row's location is its PATH only, never a URL
 * (`rowsFromEngine`).
 *
 * COUNT: when an add's job closes done, `recordLibraryAdd` (called by the
 * finish, `host-jobs.ts`, which closes a job once under its lease) sets the
 * library's `itemCount` to the count the engine printed, else the declared
 * count + 1, and `indexedAt` to now. Reading the answer twice never counts it
 * twice: no read writes.
 *
 * An empty answer and a failed add are different facts: an add that did not
 * happen is `added: false` with its reason, a caller mistake is `{ok: false,
 * error}` (the verb throws it as a refusal), never a silent success.
 */
import {
  and,
  db,
  entities,
  entityFacets,
  eq,
  eventRepository,
  FacetRepository,
  getDb,
  isNull,
  profiles,
  LIBRARY_ITEM_RELATION,
  LIBRARY_ROLE_SLUG,
} from "@synap/database";
import type { HostJobRow } from "@synap/database/schema";
import type { readHostVerbAnswer } from "../host-jobs/hosted-verbs.js";
import { createLogger } from "@synap-core/core";
import {
  libraryItemWhere,
  readableItemWhere,
  readLibraries,
  type LibraryRow,
} from "./read.js";
import {
  computerLocation,
  POD_ENGINES,
  rowsFromEngine,
  type LibraryResultRow,
} from "./search.js";

const logger = createLogger({ module: "library-add" });

/** The write recipe a computer library adds a file with, unless its role names another. */
export const LIBRARY_ADD_RECIPE = "library-add";

/** The folder under a computer library's location that a new file waits in. */
export const LIBRARY_INCOMING_DIR = "_incoming";

/** `meta`, as JSON, at most (it is a recipe value, not a payload). */
export const LIBRARY_ADD_META_MAX = 4000;

/** The library as an add answers it: what it now holds. */
export interface AddedLibrary {
  id: string;
  title: string;
  storage: string;
  itemCount: number | null;
  indexedAt: string | null;
}

export type AddToLibraryResult =
  | {
      ok: true;
      added: true;
      library: AddedLibrary;
      /** A computer add: the row the engine printed. */
      row?: LibraryResultRow;
      /** A pod add: the item that is now part of the library. */
      itemId?: string;
      /** A pod add of an item already in the library: nothing new was linked. */
      already?: true;
      hostJobId?: string;
      timing?: { pickupMs: number | null; runMs: number | null };
    }
  | {
      ok: true;
      added: false;
      library: AddedLibrary;
      reason: string;
      /** Still running when the wait ended: `library.add_status` reads it. */
      hostJobId?: string;
    }
  | { ok: false; error: string };

export interface AddToLibraryInput {
  userId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  workspaceId?: string | null;
  proposalId?: string | null;
  /** The verb's skill row, recorded on the host job. */
  skillId?: string | null;
  library: string;
  /** Computer storage: the file, relative to `<location>/_incoming/`. */
  path?: string;
  /** Computer storage: what the engine records with the file. */
  meta?: Record<string, unknown>;
  /** Pod storage: the entity that becomes an item of the library. */
  itemId?: string;
}

function libraryOf(lib: LibraryRow): AddedLibrary {
  return {
    id: lib.id,
    title: lib.title,
    storage: lib.storage,
    itemCount: lib.declaredItemCount,
    indexedAt: lib.indexedAt,
  };
}

/**
 * Why `path` cannot name a file under `_incoming/`, or null. Relative, forward
 * slashes, no `..` segment, no home or drive prefix: the engine joins it to
 * `<location>/_incoming/` and must never be led out of it.
 */
export function incomingPathProblem(path: string): string | null {
  if (path.trim() === "") return "path is empty";
  if (path.includes("\0")) return "path holds a NUL character";
  if (path.includes("\\"))
    return "path uses a backslash: write it with forward slashes";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path))
    return `path must be relative to ${LIBRARY_INCOMING_DIR}/, not absolute`;
  if (path.startsWith("~")) return "path must not start with ~";
  if (path.split("/").some((seg) => seg === ".."))
    return `path must not leave ${LIBRARY_INCOMING_DIR}/ (no .. segment)`;
  return null;
}

/** What the engine printed for an add, read leniently: added (its row and count), or why not. */
export function readEngineAdd(
  output: unknown
):
  | { added: true; row: unknown; itemCount: number | null }
  | { added: false; reason: string } {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return {
      added: false,
      reason:
        typeof output === "string"
          ? `Its engine printed no JSON answer: ${output.slice(0, 200)}`
          : "The computer sent back no answer: its runner predates write answers (update synap-cli there). Nothing is counted as added.",
    };
  }
  const o = output as Record<string, unknown>;
  if (typeof o.error === "string" && o.error.trim() !== "")
    return { added: false, reason: `Its engine refused: ${o.error.trim()}` };
  // The engine says it added nothing (screenlib prints `added: false`, e.g.
  // a file it already holds): not an add, and nothing is counted.
  if (o.added === false)
    return {
      added: false,
      reason:
        typeof o.note === "string" && o.note.trim() !== ""
          ? `Its engine added nothing: ${o.note.trim()}`
          : "Its engine added nothing (added: false).",
    };
  const row =
    o.row && typeof o.row === "object" && !Array.isArray(o.row) ? o.row : o;
  const n = Number(o.itemCount);
  const itemCount =
    typeof o.itemCount === "number" && Number.isFinite(n) && n >= 0
      ? Math.floor(n)
      : null;
  return { added: true, row, itemCount };
}

// ── Seams (injected by tests; the defaults are the real doors) ─────────────

/** The plan of the add recipe on its computer: a write there, or why not. */
export type AddPlanCheck = (req: {
  userId: string;
  workspaceId: string | null;
  capabilityKey: string;
  recipe: string;
  computer: string;
  values: Record<string, unknown>;
}) => Promise<
  { ok: true; fingerprint: string } | { ok: false; reason: string }
>;

const defaultPlanCheck: AddPlanCheck = async (req) => {
  const [{ planRecipeRun }, { recipeEffect }, { recipeFingerprint }] =
    await Promise.all([
      import("../host-jobs/hosted-verbs.js"),
      import("@synap-core/types/capability-manifest"),
      import("../host-jobs/hosted-verb-rules.js"),
    ]);
  const plan = await planRecipeRun({
    userId: req.userId,
    workspaceId: req.workspaceId,
    capabilityKey: req.capabilityKey,
    recipe: req.recipe,
    values: req.values,
    computer: req.computer,
  });
  if (!plan.ok) return { ok: false, reason: plan.error };
  if (recipeEffect(plan.plan.recipe) !== "write")
    return {
      ok: false,
      reason: `“${req.recipe}” (${req.capabilityKey}) on ${req.computer} declares itself a read (effect: "read"), and an add runs a write recipe only.`,
    };
  return { ok: true, fingerprint: recipeFingerprint(plan.plan.recipe) };
};

/** Queue the add on its computer: the job id, or why it was not queued. */
export type AddQueue = (req: {
  userId: string;
  agentUserId: string | null;
  sessionId: string | null;
  workspaceId: string | null;
  proposalId: string | null;
  skillId: string | null;
  capabilityKey: string;
  recipe: string;
  computer: string;
  values: Record<string, unknown>;
  libraryId: string;
  fingerprint: string;
}) => Promise<
  | { ok: true; hostJobId: string; computerName: string }
  | { ok: false; reason: string }
>;

const defaultQueue: AddQueue = async (req) => {
  const { queueRecipeRun } = await import("../host-jobs/hosted-verbs.js");
  const out = await queueRecipeRun({
    userId: req.userId,
    agentUserId: req.agentUserId,
    sessionId: req.sessionId,
    workspaceId: req.workspaceId,
    proposalId: req.proposalId,
    skillId: req.skillId,
    capabilityKey: req.capabilityKey,
    recipe: req.recipe,
    values: req.values,
    computer: req.computer,
    // The recipe queued is the one checked as a write above, or nothing is.
    expectRecipe: req.fingerprint,
    libraryAdd: req.libraryId,
  });
  if (!out.ok) return { ok: false, reason: out.error };
  return {
    ok: true,
    hostJobId: out.job.id,
    computerName: out.result.computer.name,
  };
};

/** Wait for a queued add (default: 10 s, `awaitHostVerbRun`). */
export type AddWait = (
  userId: string,
  hostJobId: string
) => Promise<HostVerbAnswer>;

type HostVerbAnswer = Awaited<ReturnType<typeof readHostVerbAnswer>>;

const defaultWait: AddWait = async (userId, hostJobId) => {
  const { awaitHostVerbRun } = await import("../host-jobs/hosted-verbs.js");
  return awaitHostVerbRun(userId, hostJobId);
};

/** Link an item to the library, as the person: `{linked}`, `{proposed}` or a refusal. */
export type AddLink = (req: {
  userId: string;
  itemId: string;
  libraryId: string;
  workspaceId: string | null;
}) => Promise<
  | { linked: true }
  | { proposed: true; proposalId: string }
  | { refused: string }
>;

/**
 * The governed relation door (`relations.create`), as `graph.link` calls it:
 * the person's own caller, so the outer gate's decision is not asked again
 * (an agent's add was already the proposal the person approved).
 */
const defaultLink: AddLink = async (req) => {
  const { relationsRouter } = await import("../../routers/relations.js");
  const caller = relationsRouter.createCaller({
    db,
    authenticated: true as const,
    userId: req.userId,
    workspaceId: req.workspaceId,
  } as never);
  try {
    const out = (await caller.create({
      sourceEntityId: req.itemId,
      targetEntityId: req.libraryId,
      type: LIBRARY_ITEM_RELATION,
    })) as unknown as { status?: string; proposalId?: string };
    if (out?.status === "proposed" && out.proposalId)
      return { proposed: true, proposalId: out.proposalId };
    return { linked: true };
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }
};

export interface AddDeps {
  plan?: AddPlanCheck;
  queue?: AddQueue;
  wait?: AddWait;
  link?: AddLink;
}

// ── The door ───────────────────────────────────────────────────────────────

async function readOneLibrary(
  userId: string,
  id: string
): Promise<LibraryRow | null> {
  const [lib] = await readLibraries({ userId, ids: [id] });
  return lib ?? null;
}

const noLibrary = (id: string) =>
  `No library ${id} that you can read: it is not an entity wearing the library role, or it is not visible to you. List libraries with synap_find({intent, catalogs: ["libraries"]}).`;

/** Add one item to a library. Never throws for a caller mistake. */
export async function addToLibrary(
  input: AddToLibraryInput,
  deps: AddDeps = {}
): Promise<AddToLibraryResult> {
  const lib = await readOneLibrary(input.userId, input.library);
  if (!lib) return { ok: false, error: noLibrary(input.library) };

  if (lib.storage === "provider") {
    return {
      ok: true,
      added: false,
      library: libraryOf(lib),
      reason: `"${lib.title}" is held by a provider: items are added there, not through the pod.`,
    };
  }
  if (lib.storage === "pod") {
    if (input.path !== undefined || input.meta !== undefined)
      return {
        ok: false,
        error: `"${lib.title}" is held in the pod: add an entity to it with itemId (store a file first with store_file), not a path.`,
      };
    if (!input.itemId)
      return {
        ok: false,
        error: `"${lib.title}" is held in the pod: name the entity to add with itemId.`,
      };
    return addPodItem(lib, input, deps.link ?? defaultLink);
  }

  // Computer storage.
  if (input.itemId !== undefined)
    return {
      ok: false,
      error: `"${lib.title}" is on a computer: name the file with path (relative to ${LIBRARY_INCOMING_DIR}/ under its location), not an itemId.`,
    };
  if (input.path === undefined)
    return {
      ok: false,
      error: `"${lib.title}" is on a computer: name the file with path (relative to ${LIBRARY_INCOMING_DIR}/ under its location).`,
    };
  const pathProblem = incomingPathProblem(input.path);
  if (pathProblem) return { ok: false, error: `${pathProblem}.` };
  const meta = JSON.stringify(input.meta ?? {});
  if (meta.length > LIBRARY_ADD_META_MAX)
    return {
      ok: false,
      error: `meta is ${meta.length} characters as JSON; at most ${LIBRARY_ADD_META_MAX}.`,
    };

  const notAdded = (
    reason: string,
    hostJobId?: string
  ): AddToLibraryResult => ({
    ok: true,
    added: false,
    library: libraryOf(lib),
    reason,
    ...(hostJobId ? { hostJobId } : {}),
  });
  const capabilityKey =
    lib.engine && !POD_ENGINES.has(lib.engine) ? lib.engine : null;
  if (!capabilityKey)
    return notAdded(
      `"${lib.title}" is on a computer but names no engine (its library role's engine is the capability that indexes the files there, e.g. soundlib).`
    );
  const where = computerLocation(lib.location);
  if (!where)
    return notAdded(
      `"${lib.title}" is on a computer, but its location (${lib.location ?? "empty"}) does not say which: write it <computer>:/path (studio-mac:/data/media-library/sfx).`
    );
  const recipe = lib.addVerb ?? LIBRARY_ADD_RECIPE;
  const values = { location: lib.location!, path: input.path, meta };

  const planned = await (deps.plan ?? defaultPlanCheck)({
    userId: input.userId,
    workspaceId: input.workspaceId ?? null,
    capabilityKey,
    recipe,
    computer: where.computer,
    values,
  });
  if (!planned.ok) return notAdded(planned.reason);

  const queued = await (deps.queue ?? defaultQueue)({
    userId: input.userId,
    agentUserId: input.agentUserId ?? null,
    sessionId: input.sessionId ?? null,
    workspaceId: input.workspaceId ?? null,
    proposalId: input.proposalId ?? null,
    skillId: input.skillId ?? null,
    capabilityKey,
    recipe,
    computer: where.computer,
    values,
    libraryId: lib.id,
    fingerprint: planned.fingerprint,
  });
  if (!queued.ok) return notAdded(queued.reason);

  const answer = await (deps.wait ?? defaultWait)(
    input.userId,
    queued.hostJobId
  );
  return answerOf(lib, input.userId, queued.hostJobId, answer, {
    stillRunning: `Still adding on ${queued.computerName} after 10 s. Read it with library.add_status({library: "${lib.id}", hostJobId: "${queued.hostJobId}"}).`,
  });
}

/** A host job's answer → the add's outcome (the library re-read: the finish counted it). */
async function answerOf(
  lib: LibraryRow,
  userId: string,
  hostJobId: string,
  answer: HostVerbAnswer,
  words: { stillRunning: string }
): Promise<AddToLibraryResult> {
  const notAdded = (reason: string, handle?: string): AddToLibraryResult => ({
    ok: true,
    added: false,
    library: libraryOf(lib),
    reason,
    ...(handle ? { hostJobId: handle } : {}),
  });
  if (!answer)
    return notAdded(`No add ${hostJobId} of "${lib.title}" that is yours.`);
  if (answer.state === "failed")
    return notAdded(`Its add failed: ${answer.error}`);
  if (answer.state === "open") return notAdded(words.stillRunning, hostJobId);
  const read = readEngineAdd(
    answer.result.truncated
      ? String(answer.result.output)
      : answer.result.output
  );
  if (!read.added) return notAdded(read.reason);
  // The finish counted it before the wait woke (`recordLibraryAdd`).
  const now = (await readOneLibrary(userId, lib.id)) ?? lib;
  const row = rowsFromEngine(lib, [read.row], 1, "computer")[0];
  return {
    ok: true,
    added: true,
    library: libraryOf(now),
    ...(row ? { row } : {}),
    hostJobId,
    timing: answer.result.timing,
  };
}

/** Pod storage: the entity becomes an item (`part_of`) of the library. */
async function addPodItem(
  lib: LibraryRow,
  input: AddToLibraryInput,
  link: AddLink
): Promise<AddToLibraryResult> {
  const itemId = input.itemId!;
  const [item] = await db
    .select({ id: entities.id, type: entities.type })
    .from(entities)
    .where(and(eq(entities.id, itemId), readableItemWhere(input.userId)))
    .limit(1);
  if (!item)
    return {
      ok: false,
      error: `No entity ${itemId} that you can read.`,
    };
  if (lib.itemKind && item.type !== lib.itemKind)
    return {
      ok: false,
      error: `${itemId} is a ${item.type}, and "${lib.title}" holds ${lib.itemKind} items.`,
    };
  if (itemId === lib.id)
    return { ok: false, error: "A library cannot be an item of itself." };
  const [already] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, itemId), libraryItemWhere(lib.id)))
    .limit(1);
  if (already)
    return {
      ok: true,
      added: true,
      library: libraryOf(lib),
      itemId,
      already: true,
    };
  const out = await link({
    userId: input.userId,
    itemId,
    libraryId: lib.id,
    workspaceId: lib.workspaceId ?? input.workspaceId ?? null,
  });
  if ("refused" in out) return { ok: false, error: out.refused };
  if ("proposed" in out)
    return {
      ok: true,
      added: false,
      library: libraryOf(lib),
      reason: `Linking it needs the person's review: proposal ${out.proposalId}.`,
    };
  return { ok: true, added: true, library: libraryOf(lib), itemId };
}

/**
 * Read a computer add still running when `library.add` answered: the same
 * answer the add gives once it is done. Reads only (the count was taken when
 * the job closed), under the caller's own floor: the job is theirs, and it
 * adds to this library.
 */
export async function readLibraryAdd(input: {
  userId: string;
  library: string;
  hostJobId: string;
}): Promise<AddToLibraryResult> {
  const lib = await readOneLibrary(input.userId, input.library);
  if (!lib) return { ok: false, error: noLibrary(input.library) };
  const hosted = await import("../host-jobs/hosted-verbs.js");
  const found = await hosted.readHostVerbAnswer(input.userId, input.hostJobId);
  // Another job of the person's (a search, another library's add) is not this add.
  const answer =
    found && (found.job.spec as { libraryAdd?: unknown }).libraryAdd === lib.id
      ? found
      : null;
  return answerOf(lib, input.userId, input.hostJobId, answer, {
    stillRunning: `Still adding. Read it again with hostJobId "${input.hostJobId}" in a few seconds.`,
  });
}

/**
 * Count a computer add that just closed done (called once per job, by the
 * finish that closed it under its lease): `itemCount` = what the engine
 * printed, else the declared count + 1 (none declared: left as it is), and
 * `indexedAt` = now, on the library's facet through the facet door. An add
 * the engine refused counts nothing. Never throws: the job is closed either
 * way, and a count that could not be written is logged.
 */
export async function recordLibraryAdd(job: HostJobRow): Promise<void> {
  const libraryId = (job.spec as { libraryAdd?: unknown }).libraryAdd;
  if (typeof libraryId !== "string" || job.status !== "done") return;
  try {
    const { readRecipeOutput } = await import("../host-jobs/hosted-verbs.js");
    const out = readRecipeOutput(job.evidence);
    const [facet] = await db
      .select({
        id: entityFacets.id,
        userId: entityFacets.userId,
        properties: entityFacets.properties,
      })
      .from(entityFacets)
      .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
      .where(
        and(
          eq(entityFacets.entityId, libraryId),
          isNull(entityFacets.deletedAt),
          eq(profiles.slug, LIBRARY_ROLE_SLUG),
          eq(profiles.profileKind, "role")
        )
      )
      .limit(1);
    if (!facet) return;
    const props = (facet.properties ?? {}) as Record<string, unknown>;
    const read = readEngineAdd(out.truncated ? String(out.output) : out.output);
    if (!read.added) return;
    const declared = Number(props.itemCount);
    const hasDeclared =
      props.itemCount !== undefined &&
      props.itemCount !== null &&
      Number.isFinite(declared);
    const itemCount =
      read.itemCount ?? (hasDeclared ? Math.floor(declared) + 1 : null);
    await new FacetRepository(await getDb(), eventRepository).update(
      facet.id,
      {
        properties: {
          ...(itemCount !== null ? { itemCount } : {}),
          indexedAt: new Date().toISOString(),
        },
      },
      job.userId,
      facet.userId
    );
  } catch (err) {
    logger.warn(
      { err, hostJobId: job.id, libraryId },
      "library add: the count was not recorded"
    );
  }
}
