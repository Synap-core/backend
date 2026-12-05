/**
 * `library.add`: the ONE door that adds an item to a library (Libraries design
 * b6ad886c, L2 of the library-recording wave). The verb, its governance and
 * its arguments are described where it is declared (`ensure-synap-core.ts`);
 * this module is what runs AFTER the capability gate, and it never asks that
 * gate again (no `computer.run_recipe` call: the same add would be gated, and
 * proposed, twice).
 *
 * The write floor: the caller must be able to EDIT the library's `library`
 * facet (`canWriteFacet`: its author, an editor+ of its space, a pod admin for
 * a pod-wide one), checked before anything is queued or linked, at filing too
 * (`libraryAddRefusal`), and again when the job closes, before the count.
 *
 * What it guarantees about the recipe: the one queued is the one this run's
 * plan checked as a write on that computer (`expectRecipe`). An approval
 * approves the call (library, path, meta), not a recipe version: a recipe
 * updated between filing and approval is planned and checked again then.
 *
 * Path containment: `incomingPathProblem` refuses what could name a file
 * outside `_incoming/` by its spelling; a symlink inside it pointing out is
 * the engine's to refuse when it resolves the path (screenlib does).
 */
import {
  and,
  db,
  drizzleSql,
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
import { canWriteFacet } from "../../utils/facet-write-gate.js";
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

/**
 * Why an add did not happen. The plan's own codes (`planRecipeRun`:
 * NOT_INSTALLED, UNKNOWN_RECIPE, BAD_PARAMS, …) pass through; the verb maps
 * every code to its retry class.
 */
export type AddRefusalCode =
  | "INVALID"
  | "NO_LIBRARY"
  | "NO_ITEM"
  | "NOT_EDITABLE"
  | "PROVIDER_LIBRARY"
  | "NO_ENGINE"
  | "BAD_LOCATION"
  | "NOT_A_WRITE"
  | "NO_JSON_ANSWER"
  | "RECIPE_FAILED"
  | "ENGINE_REFUSED"
  | "NO_ANSWER"
  | (string & {});

export interface AddRefusal {
  ok: false;
  code: AddRefusalCode;
  error: string;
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
      /**
       * Already in the library: a pod item already linked, or the same bytes
       * the engine already holds (its existing `row`). Nothing was counted.
       */
      already?: true;
      hostJobId?: string;
      timing?: { pickupMs: number | null; runMs: number | null };
    }
  | {
      /**
       * Not added, and not a failure: still running (`hostJobId`, read it
       * with `library.add_status`), the engine already holds it, or the link
       * waits for the person's review.
       */
      ok: true;
      added: false;
      library: AddedLibrary;
      reason: string;
      hostJobId?: string;
    }
  | AddRefusal;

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

const refuse = (code: AddRefusalCode, error: string): AddRefusal => ({
  ok: false,
  code,
  error,
});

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
 * Why `path` cannot name a file under `_incoming/` by its spelling, or null:
 * relative, forward slashes, no `..` segment, no home or drive prefix, no
 * leading `-` (an engine's command line would read it as an option), no
 * control character.
 */
export function incomingPathProblem(path: string): string | null {
  if (path.trim() === "") return "path is empty";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path))
    return "path holds a control character";
  if (path.includes("\\"))
    return "path uses a backslash: write it with forward slashes";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path))
    return `path must be relative to ${LIBRARY_INCOMING_DIR}/, not absolute`;
  if (path.startsWith("~")) return "path must not start with ~";
  if (path.startsWith("-")) return "path must not start with -";
  if (path.split("/").some((seg) => seg === ".."))
    return `path must not leave ${LIBRARY_INCOMING_DIR}/ (no .. segment)`;
  return null;
}

/** What the engine printed for an add: added (its row and count), not added (why), or refused. */
export function readEngineAdd(
  output: unknown
):
  | { added: true; row: unknown; itemCount: number | null }
  | { added: false; reason: string; row: unknown | null }
  | { refused: AddRefusal } {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return {
      refused: refuse(
        "NO_ANSWER",
        typeof output === "string"
          ? `Its engine printed no JSON answer: ${output.slice(0, 200)}`
          : "The computer sent back no answer: its runner predates write answers (update synap-cli there). Nothing is counted as added."
      ),
    };
  }
  const o = output as Record<string, unknown>;
  if (typeof o.error === "string" && o.error.trim() !== "")
    return {
      refused: refuse(
        "ENGINE_REFUSED",
        `Its engine refused: ${o.error.trim()}`
      ),
    };
  const row =
    o.row && typeof o.row === "object" && !Array.isArray(o.row) ? o.row : o;
  // The engine says it added nothing: screenlib prints `added: false` WITH
  // the row it already holds for the same bytes (sha256). Nothing is
  // counted; the caller gets that row as an existing item (`already`).
  if (o.added === false)
    return {
      added: false,
      reason:
        typeof o.note === "string" && o.note.trim() !== ""
          ? `Its engine added nothing: ${o.note.trim()}`
          : "Its engine added nothing (added: false).",
      row:
        o.row && typeof o.row === "object" && !Array.isArray(o.row)
          ? o.row
          : null,
    };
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
}) => Promise<{ ok: true; fingerprint: string } | AddRefusal>;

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
  if (!plan.ok) return refuse(plan.code, plan.error);
  if (recipeEffect(plan.plan.recipe) !== "write")
    return refuse(
      "NOT_A_WRITE",
      `“${req.recipe}” (${req.capabilityKey}) on ${req.computer} declares itself a read (effect: "read"), and an add runs a write recipe only.`
    );
  // The add is confirmed only by the row the engine prints: a recipe that
  // does not send its printed JSON back could never confirm one.
  if (plan.plan.recipe.answer !== "json")
    return refuse(
      "NO_JSON_ANSWER",
      `“${req.recipe}” (${req.capabilityKey}) on ${req.computer} does not send back what it prints (answer: "json"), so an add through it could never be confirmed. Update the tool so the recipe declares answer: "json".`
    );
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
  { ok: true; hostJobId: string; computerName: string } | AddRefusal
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
    // The recipe queued is the one this run's plan checked as a write.
    expectRecipe: req.fingerprint,
    libraryAdd: req.libraryId,
  });
  if (!out.ok) return refuse(out.code, out.error);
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

// ── The library and its write floor ────────────────────────────────────────

async function readOneLibrary(
  userId: string,
  id: string
): Promise<LibraryRow | null> {
  const [lib] = await readLibraries({ userId, ids: [id] });
  return lib ?? null;
}

interface LibraryFacet {
  id: string;
  userId: string;
  workspaceId: string | null;
  properties: Record<string, unknown>;
}

/** The library's live `library` facet: what an add writes (its count). */
async function libraryFacetOf(libraryId: string): Promise<LibraryFacet | null> {
  const [facet] = await db
    .select({
      id: entityFacets.id,
      userId: entityFacets.userId,
      workspaceId: entityFacets.workspaceId,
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
  return facet
    ? {
        ...facet,
        workspaceId: facet.workspaceId ?? null,
        properties: (facet.properties ?? {}) as Record<string, unknown>,
      }
    : null;
}

const noLibrary = (id: string) =>
  refuse(
    "NO_LIBRARY",
    `No library ${id} that you can read: it is not an entity wearing the library role, or it is not visible to you. List libraries with synap_find({intent, catalogs: ["libraries"]}).`
  );

/** The library, if the caller may read it AND edit its library facet. */
async function editableLibrary(
  userId: string,
  id: string
): Promise<{ lib: LibraryRow } | AddRefusal> {
  const lib = await readOneLibrary(userId, id);
  if (!lib) return noLibrary(id);
  const facet = await libraryFacetOf(lib.id);
  if (!facet || !(await canWriteFacet(facet, userId)))
    return refuse(
      "NOT_EDITABLE",
      `You can read "${lib.title}" but not add to it: adding needs an editor of its space (or its owner, or a pod admin for a pod-wide library).`
    );
  return { lib };
}

// ── The door ───────────────────────────────────────────────────────────────

/** An add that can go ahead: everything checked, nothing written. */
type PreparedAdd =
  | {
      kind: "computer";
      lib: LibraryRow;
      capabilityKey: string;
      recipe: string;
      computer: string;
      values: Record<string, unknown>;
      fingerprint: string;
    }
  | { kind: "pod"; lib: LibraryRow; itemId: string };

/**
 * Every check an add makes before it writes anything, in order: the library
 * (readable, editable), its storage, the call's shape, and for a computer
 * library the plan of its write recipe there. Shared by the run and by the
 * filing check (`libraryAddRefusal`), so they cannot disagree.
 */
async function prepareAdd(
  input: AddToLibraryInput,
  plan: AddPlanCheck
): Promise<PreparedAdd | AddRefusal> {
  const found = await editableLibrary(input.userId, input.library);
  if ("ok" in found) return found;
  const { lib } = found;

  if (lib.storage === "provider")
    return refuse(
      "PROVIDER_LIBRARY",
      `"${lib.title}" is held by a provider: items are added there, not through the pod.`
    );
  if (lib.storage === "pod") {
    if (input.path !== undefined || input.meta !== undefined)
      return refuse(
        "INVALID",
        `"${lib.title}" is held in the pod: add an entity to it with itemId (store a file first with store_file), not a path.`
      );
    if (!input.itemId)
      return refuse(
        "INVALID",
        `"${lib.title}" is held in the pod: name the entity to add with itemId.`
      );
    if (input.itemId === lib.id)
      return refuse("INVALID", "A library cannot be an item of itself.");
    const [item] = await db
      .select({ id: entities.id, type: entities.type })
      .from(entities)
      .where(
        and(eq(entities.id, input.itemId), readableItemWhere(input.userId))
      )
      .limit(1);
    if (!item)
      return refuse("NO_ITEM", `No entity ${input.itemId} that you can read.`);
    if (lib.itemKind && item.type !== lib.itemKind)
      return refuse(
        "INVALID",
        `${input.itemId} is a ${item.type}, and "${lib.title}" holds ${lib.itemKind} items.`
      );
    return { kind: "pod", lib, itemId: input.itemId };
  }

  // Computer storage.
  if (input.itemId !== undefined)
    return refuse(
      "INVALID",
      `"${lib.title}" is on a computer: name the file with path (relative to ${LIBRARY_INCOMING_DIR}/ under its location), not an itemId.`
    );
  if (input.path === undefined)
    return refuse(
      "INVALID",
      `"${lib.title}" is on a computer: name the file with path (relative to ${LIBRARY_INCOMING_DIR}/ under its location).`
    );
  const pathProblem = incomingPathProblem(input.path);
  if (pathProblem) return refuse("INVALID", `${pathProblem}.`);
  const meta = JSON.stringify(input.meta ?? {});
  if (meta.length > LIBRARY_ADD_META_MAX)
    return refuse(
      "INVALID",
      `meta is ${meta.length} characters as JSON; at most ${LIBRARY_ADD_META_MAX}.`
    );
  const capabilityKey =
    lib.engine && !POD_ENGINES.has(lib.engine) ? lib.engine : null;
  if (!capabilityKey)
    return refuse(
      "NO_ENGINE",
      `"${lib.title}" is on a computer but names no engine (its library role's engine is the capability that indexes the files there, e.g. soundlib).`
    );
  const where = computerLocation(lib.location);
  if (!where)
    return refuse(
      "BAD_LOCATION",
      `"${lib.title}" is on a computer, but its location (${lib.location ?? "empty"}) does not say which: write it <computer>:/path (studio-mac:/data/media-library/sfx).`
    );
  const recipe = lib.addVerb ?? LIBRARY_ADD_RECIPE;
  const values = { location: lib.location!, path: input.path, meta };
  const planned = await plan({
    userId: input.userId,
    workspaceId: input.workspaceId ?? null,
    capabilityKey,
    recipe,
    computer: where.computer,
    values,
  });
  if (!planned.ok) return planned;
  return {
    kind: "computer",
    lib,
    capabilityKey,
    recipe,
    computer: where.computer,
    values,
    fingerprint: planned.fingerprint,
  };
}

/**
 * The FILING check of an agent's `library.add`: the same checks its run makes
 * (`prepareAdd`), read-only. A refusal = refuse it to the caller, nothing
 * filed; null = file it. A read that fails THROWS: the filing door then files
 * as before, never refusing on a fact it did not read.
 */
export async function libraryAddRefusal(
  input: AddToLibraryInput,
  deps: Pick<AddDeps, "plan"> = {}
): Promise<AddRefusal | null> {
  const prepared = await prepareAdd(input, deps.plan ?? defaultPlanCheck);
  return "ok" in prepared ? prepared : null;
}

/** Add one item to a library. Never throws for a refusal: it answers `{ok: false, code, error}`. */
export async function addToLibrary(
  input: AddToLibraryInput,
  deps: AddDeps = {}
): Promise<AddToLibraryResult> {
  const prepared = await prepareAdd(input, deps.plan ?? defaultPlanCheck);
  if ("ok" in prepared) return prepared;
  if (prepared.kind === "pod")
    return addPodItem(prepared.lib, prepared.itemId, input, deps.link);

  const { lib } = prepared;
  const queued = await (deps.queue ?? defaultQueue)({
    userId: input.userId,
    agentUserId: input.agentUserId ?? null,
    sessionId: input.sessionId ?? null,
    workspaceId: input.workspaceId ?? null,
    proposalId: input.proposalId ?? null,
    skillId: input.skillId ?? null,
    capabilityKey: prepared.capabilityKey,
    recipe: prepared.recipe,
    computer: prepared.computer,
    values: prepared.values,
    libraryId: lib.id,
    fingerprint: prepared.fingerprint,
  });
  if (!queued.ok) return queued;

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
  if (!answer)
    return refuse(
      "NO_ADD",
      `No add ${hostJobId} of "${lib.title}" that is yours.`
    );
  if (answer.state === "failed")
    return refuse("RECIPE_FAILED", `Its add failed: ${answer.error}`);
  if (answer.state === "open")
    return {
      ok: true,
      added: false,
      library: libraryOf(lib),
      reason: words.stillRunning,
      hostJobId,
    };
  const read = readEngineAdd(
    answer.result.truncated
      ? String(answer.result.output)
      : answer.result.output
  );
  if ("refused" in read) return read.refused;
  if (!read.added) {
    // The same bytes again: the engine's existing row, a success.
    const held = read.row
      ? rowsFromEngine(lib, [read.row], 1, "computer")[0]
      : undefined;
    if (held)
      return {
        ok: true,
        added: true,
        already: true,
        library: libraryOf(lib),
        row: held,
        hostJobId,
        timing: answer.result.timing,
      };
    return {
      ok: true,
      added: false,
      library: libraryOf(lib),
      reason: read.reason,
    };
  }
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
  itemId: string,
  input: AddToLibraryInput,
  link: AddLink = defaultLink
): Promise<AddToLibraryResult> {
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
  if ("refused" in out) return refuse("LINK_REFUSED", out.refused);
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
 * the job closed): the caller's own job, adding to this library.
 */
export async function readLibraryAdd(input: {
  userId: string;
  library: string;
  hostJobId: string;
}): Promise<AddToLibraryResult> {
  const lib = await readOneLibrary(input.userId, input.library);
  if (!lib) return noLibrary(input.library);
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
 * finish that closed it under its lease), on the library's facet, only when
 * the job's person may still edit that facet (`canWriteFacet`):
 *   - the engine printed its count: `itemCount` = that count, `indexedAt` =
 *     now, through the facet door (`FacetRepository.update`);
 *   - it printed none: `itemCount` + 1 (when the facet holds a number) and
 *     `indexedAt` = now, in ONE statement, so two adds closing together
 *     cannot both read N and write N + 1. That statement emits no facet
 *     change event: the facet door's read-merge-write could not make it.
 * An add the engine refused or did not make counts nothing. Never throws: the
 * job is closed either way.
 */
export async function recordLibraryAdd(job: HostJobRow): Promise<void> {
  const libraryId = (job.spec as { libraryAdd?: unknown }).libraryAdd;
  if (typeof libraryId !== "string" || job.status !== "done") return;
  let facet: LibraryFacet | null = null;
  try {
    facet = await libraryFacetOf(libraryId);
    if (!facet) return;
    if (!(await canWriteFacet(facet, job.userId))) {
      logger.warn(
        { hostJobId: job.id, libraryId },
        "library add: the job's person may no longer edit the library: not counted"
      );
      return;
    }
    const { readRecipeOutput } = await import("../host-jobs/hosted-verbs.js");
    const out = readRecipeOutput(job.evidence);
    const read = readEngineAdd(out.truncated ? String(out.output) : out.output);
    if (!("added" in read) || !read.added) return;
    const indexedAt = new Date().toISOString();
    if (read.itemCount !== null) {
      await new FacetRepository(await getDb(), eventRepository).update(
        facet.id,
        { properties: { itemCount: read.itemCount, indexedAt } },
        job.userId,
        facet.userId
      );
      return;
    }
    const p = entityFacets.properties;
    await db
      .update(entityFacets)
      .set({
        properties: drizzleSql`(CASE WHEN (${p} ->> 'itemCount') ~ '^[0-9]+(\\.[0-9]+)?$'
          THEN jsonb_set(${p}, '{itemCount}', to_jsonb(floor((${p} ->> 'itemCount')::numeric)::bigint + 1))
          ELSE ${p} END) || jsonb_build_object('indexedAt', ${indexedAt}::text)`,
        updatedAt: new Date(),
      })
      .where(eq(entityFacets.id, facet.id));
  } catch (err) {
    // The facet door writes, then emits its change event: a failure after
    // the write is the event's, and the count stands.
    const now = facet
      ? await libraryFacetOf(libraryId).catch(() => null)
      : null;
    const landed =
      !!now && now.properties.indexedAt !== facet?.properties.indexedAt;
    logger.warn(
      { err, hostJobId: job.id, libraryId },
      landed
        ? "library add: the count was written; its change event was not"
        : "library add: the count write failed"
    );
  }
}
