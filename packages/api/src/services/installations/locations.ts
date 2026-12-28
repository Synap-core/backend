/**
 * A tool's LOCATION settings (wave d7da2a59, founder decision 0cdd4dff,
 * contract in `@synap-core/types/capability-manifest` `settings.ts`): where
 * its data lives, `{ computerId, path }`, one of the SAME person's computers
 * and an absolute folder on it. The recorder runs on the Mac and keeps its
 * clips on the devbox; the pod carries the bytes between them (`library.add`
 * with a pod file), so no computer ever reaches another.
 *
 * Two rules, each in ONE place:
 *
 *   1. CHECKED (`locationSettingsProblems`), when an install or an update is
 *      asked AND when it is approved: the computer is one of the person's
 *      (another's, or a gone one, is refused as the install door refuses
 *      it: not found, HTTP 404, never naming another person's computer), and
 *      the folder passes the folder rules for THAT computer's system
 *      (`locationPathProblem`). On the installation's own computer, its
 *      engine folder must be that same folder.
 *   2. ENSURED (`ensureLocations`), every time an install, an update or a
 *      repair is applied and when a check is asked (`requestInstallation`
 *      verify), so a step that failed is tried again, under the same
 *      governance and presence as the install itself:
 *        (a) the folder exists and is writable, with its free space: the
 *            built-in `computer-files` recipe `folder-ensure`, queued on the
 *            ENGINE's installation on the storage computer (a job belongs to
 *            an installation on the computer that leases it). An engine
 *            installation ensures its own folder when its setting is set;
 *        (b) the engine is installed there with that folder: this same
 *            capability, its folder setting `engine.setting` = the path.
 *            Missing, or kept in another folder: ONE install or update ask
 *            for it there, filed by the pod for the person (the same card
 *            as a prerequisite, `self-heal-notice.ts`), never filed again
 *            while that ask is pending (`engineAsk`);
 *        (c) the library whose location is `<computer>:<path>`, OWNED by the
 *            person, storage `computer`: linked when there is one (its
 *            engine moved to this capability when it named another, which
 *            the install card says), created when there is none. Linked
 *            ONCE: its id is kept on the installation (`installations.
 *            locations`, 0486) and the lease reads that id, never a name
 *            again (a renamed computer keeps its library).
 *      A step that cannot be done is never silent: it is written on the
 *      installation the person looks at (`statusDetail`), beside what else
 *      is said there, and taken back once done (`setNote`).
 *
 * The folder's answer (`folder-ensure` / `folder-check`, the runner's) is
 * read at the job's finish (`noteFolderJobFinished`). Its free space is read
 * from the last such job (`readFolderStates`) by `installations.forCapability`
 * for the form's `boundBy: "freeSpace"`.
 */

import { dispatchOwed, oweEvent } from "@synap/events";
import {
  commitEntityWrite,
  entityFactReceipt,
  owedOfReceipt,
} from "../entities/entity-fact.js";
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  desc,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  eventRepository,
  EntityRepository,
  FacetRepository,
  getDb,
  gte,
  inArray,
  isNull,
  LIBRARY_ROLE_SLUG,
  profiles,
  proposals,
} from "@synap/database";
import {
  hostJobs,
  installations,
  users,
  type HostJobRow,
  type InstallationRow,
} from "@synap/database/schema";
import {
  asLocation,
  COMPUTER_FILES_CAPABILITY,
  COMPUTER_FILES_EFFECT,
  folderReady,
  FOLDER_ENSURE_RECIPE,
  locationPathProblem,
  readFolderState,
  settingsDeclarationOf,
  type ComputerFilesRecipe,
  type LocationValue,
  type SettingField,
  type SettingsDeclaration,
  type SettingsProblem,
} from "@synap-core/types/capability-manifest";
import type { LeasedLocation } from "@synap-core/types/host-jobs";
import { humanizeToken } from "@synap-core/types/vocabulary";
import type {
  InstallationAsk,
  InstallationAskInput,
} from "./request-installation.js";
import type { ComputerRef } from "./installations.js";

const logger = createLogger({ module: "installation-locations" });

/** The author of the engine asks the pod files for a location. */
export const LOCATION_AUTHOR = "system:installation-location" as const;

/** How far back a folder check is read for a form (a computer's disks change). */
const FOLDER_STATE_DAYS = 30;

/** The location fields of a declaration. */
export function locationFieldsOf(
  decl: SettingsDeclaration | null | undefined
): SettingField[] {
  return (decl?.fields ?? []).filter((f) => f.type === "location");
}

/** The words a refusal says of a computer that is not the person's: never its name. */
const NOT_YOURS = "that computer is not one of yours";

// ── What the installation keeps (`installations.locations`, 0486) ──────────

/** One location as it was ensured. */
interface KeptLocation {
  computerId: string;
  path: string;
  libraryId: string | null;
  /** The engine ask the pod filed for it, while it may still be pending. */
  engineAsk?: string;
}

/** The sentences this rule wrote on `statusDetail`, by slot. */
type KeptNotes = Record<string, string>;

function keptOf(row: Pick<InstallationRow, "locations">): {
  byKey: Record<string, KeptLocation>;
  notes: KeptNotes;
} {
  const raw = (row.locations ?? {}) as Record<string, unknown>;
  const byKey: Record<string, KeptLocation> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "_notes" || !v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (typeof o.computerId !== "string" || typeof o.path !== "string")
      continue;
    byKey[k] = {
      computerId: o.computerId,
      path: o.path,
      libraryId: typeof o.libraryId === "string" ? o.libraryId : null,
      ...(typeof o.engineAsk === "string" ? { engineAsk: o.engineAsk } : {}),
    };
  }
  const notes =
    raw._notes && typeof raw._notes === "object" && !Array.isArray(raw._notes)
      ? (raw._notes as KeptNotes)
      : {};
  return { byKey, notes };
}

/** Keep one location's state on the installation (merged, never the whole map). */
async function keep(
  installationId: string,
  key: string,
  value: KeptLocation
): Promise<void> {
  await db
    .update(installations)
    .set({
      locations: drizzleSql`${installations.locations} || jsonb_build_object(${key}::text, ${JSON.stringify(value)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(installations.id, installationId));
}

/**
 * Say (or take back, `sentence` null) what this rule has to say in one slot
 * of the installation the person looks at: appended to `statusDetail`
 * beside what others wrote there, and taken out of it by the exact
 * sentence it wrote (`locations._notes`), never anything else. Never throws.
 */
async function setNote(
  installationId: string,
  slot: string,
  sentence: string | null
): Promise<void> {
  try {
    const [row] = await db
      .select({
        statusDetail: installations.statusDetail,
        locations: installations.locations,
      })
      .from(installations)
      .where(eq(installations.id, installationId))
      .limit(1);
    if (!row) return;
    const { notes } = keptOf(row);
    const before = notes[slot] ?? null;
    if (before === sentence) return;
    let detail = row.statusDetail ?? "";
    if (before) detail = detail.split(before).join("").replace(/\s+/g, " ");
    detail = detail.trim();
    const next = { ...notes };
    if (sentence) {
      next[slot] = sentence;
      detail = detail ? `${detail} ${sentence}` : sentence;
    } else delete next[slot];
    await db
      .update(installations)
      .set({
        statusDetail: detail || null,
        locations: drizzleSql`${installations.locations} || jsonb_build_object('_notes', ${JSON.stringify(next)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(installations.id, installationId));
  } catch (err) {
    logger.warn({ err, installationId }, "location note not written");
  }
}

// ── 1. Checked ─────────────────────────────────────────────────────────────

export interface LocationCheck {
  problems: SettingsProblem[];
  /** A location names a computer that is not one of the person's: NOT_FOUND. */
  notYours: boolean;
}

/**
 * The problems of the location values an install or an update applies, for
 * the person who owns the installation, on `installedOn` (the computer the
 * tool goes on). `values` are already resolved (`resolveSettings`: every
 * location has its shape). Reads the person's computers through the ONE
 * roster (`loadPersonsComputer`).
 */
export async function locationSettingsProblems(input: {
  personId: string;
  decl: SettingsDeclaration | null;
  values: Record<string, unknown>;
  installedOn: Pick<ComputerRef, "id">;
}): Promise<LocationCheck> {
  const out: LocationCheck = { problems: [], notYours: false };
  const fields = locationFieldsOf(input.decl);
  if (fields.length === 0) return out;
  const { loadPersonsComputer } = await import("./installations.js");
  for (const f of fields) {
    const v = asLocation(input.values[f.key]);
    if (!v) continue;
    const computer = await loadPersonsComputer(input.personId, v.computerId);
    if (!computer) {
      out.notYours = true;
      out.problems.push({ key: f.key, message: `${f.label}: ${NOT_YOURS}` });
      continue;
    }
    const bad = locationPathProblem(v.path, computer.os);
    if (bad) {
      out.problems.push({
        key: f.key,
        message: `${f.label} on ${computer.name} must be ${bad}`,
      });
      continue;
    }
    const engineKey = f.engine?.setting;
    if (engineKey && computer.id === input.installedOn.id) {
      const folder = input.values[engineKey];
      if (folder !== v.path) {
        const label =
          input.decl?.fields.find((x) => x.key === engineKey)?.label ??
          engineKey;
        out.problems.push({
          key: f.key,
          message: `${f.label} is this same computer (${computer.name}): ${label} must then be that folder (${v.path})`,
        });
      }
    }
  }
  return out;
}

// ── The person's library at a location ─────────────────────────────────────

/** `<computer>:<path>`, the library location's spelling, without a trailing slash. */
function libraryLocationOf(computerName: string, path: string): string {
  const bare = path.length > 1 ? path.replace(/(?<!\/)\/+$/, "") : path;
  return `${computerName}:${bare}`;
}

interface OwnedLibrary {
  id: string;
  title: string | null;
  engine: string | null;
  facetId: string;
  facetUserId: string;
}

const libraryRole = () =>
  and(
    eq(entityFacets.entityId, entities.id),
    isNull(entityFacets.deletedAt),
    eq(profiles.slug, LIBRARY_ROLE_SLUG),
    eq(profiles.profileKind, "role")
  );

const libraryColumns = {
  id: entities.id,
  title: entities.title,
  engine: drizzleSql<string | null>`${entityFacets.properties} ->> 'engine'`,
  facetId: entityFacets.id,
  facetUserId: entityFacets.userId,
};

/**
 * The computer library the PERSON OWNS at this location (`entities.user_id`,
 * never another person's library of the same spelling), read directly: one
 * row, never through a capped list.
 */
async function ownedLibraryAt(
  personId: string,
  location: string
): Promise<OwnedLibrary | null> {
  const [lib] = await db
    .select(libraryColumns)
    .from(entities)
    .innerJoin(entityFacets, eq(entityFacets.entityId, entities.id))
    .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
    .where(
      and(
        eq(entities.userId, personId),
        isNull(entities.deletedAt),
        libraryRole(),
        drizzleSql`${entityFacets.properties} ->> 'storage' = 'computer'`,
        inArray(drizzleSql`${entityFacets.properties} ->> 'location'`, [
          location,
          `${location}/`,
        ])
      )
    )
    .orderBy(entities.createdAt)
    .limit(1);
  return lib ?? null;
}

/** A library the person owns, by id (the one kept on the installation), still a library. */
async function ownedLibraryById(
  personId: string,
  id: string
): Promise<OwnedLibrary | null> {
  const [lib] = await db
    .select(libraryColumns)
    .from(entities)
    .innerJoin(entityFacets, eq(entityFacets.entityId, entities.id))
    .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
    .where(
      and(
        eq(entities.id, id),
        eq(entities.userId, personId),
        isNull(entities.deletedAt),
        libraryRole()
      )
    )
    .limit(1);
  return lib ?? null;
}

/**
 * What the install card says about the libraries its locations reach: a
 * library this tool will take over from another engine. One sentence each,
 * read through the same owned-library read the ensure uses. Never throws.
 */
export async function locationLibraryClause(input: {
  personId: string;
  decl: SettingsDeclaration | null;
  values: Record<string, unknown>;
  capabilityKey: string;
  computerNames: ReadonlyMap<string, string>;
}): Promise<string> {
  try {
    const out: string[] = [];
    for (const f of locationFieldsOf(input.decl)) {
      if (!f.engine) continue;
      const v = asLocation(input.values[f.key]);
      const name = v ? input.computerNames.get(v.computerId) : undefined;
      if (!v || !name) continue;
      const lib = await ownedLibraryAt(
        input.personId,
        libraryLocationOf(name, v.path)
      );
      if (lib && lib.engine && lib.engine !== input.capabilityKey)
        out.push(
          ` The library "${lib.title ?? "Untitled library"}" at ${libraryLocationOf(name, v.path)} moves from engine ${lib.engine} to ${input.capabilityKey}.`
        );
    }
    return out.join("");
  } catch (err) {
    logger.warn({ err }, "location library clause not read");
    return "";
  }
}

// ── 2. Ensured ─────────────────────────────────────────────────────────────

/** What ensuring one location did, for the caller and the tests. */
export type LocationStep =
  | {
      step: "folder";
      installationId: string;
      path: string;
      jobId: string | null;
    }
  | { step: "engine-ask"; computerId: string; ask: InstallationAsk["status"] }
  | { step: "library"; libraryId: string; created: boolean }
  | { step: "problem"; key: string | null; message: string };

export interface LocationDeps {
  request(input: InstallationAskInput): Promise<InstallationAsk>;
  /** Create a library host entity wearing the library role; its id. */
  createLibrary(input: {
    userId: string;
    workspaceId: string | null;
    title: string;
    properties: Record<string, unknown>;
  }): Promise<string>;
}

const defaultDeps: LocationDeps = {
  request: async (input) =>
    (await import("./request-installation.js")).requestInstallation(input),
  createLibrary: async (input) => {
    const database = await getDb();
    // The entity and its `entity.create` fact commit together; the echo is
    // the fact's one events row (`entityFactReceipt`).
    const fact = entityFactReceipt({
      workspaceId: input.workspaceId,
      data: { profileSlug: "note", title: input.title },
    });
    const committed = await commitEntityWrite(database, async (tx, events) => {
      const row = await new EntityRepository(tx as never, events).create(
        {
          profileSlug: "note",
          title: input.title,
          userId: input.userId,
          workspaceId: input.workspaceId,
        },
        input.userId,
        fact
      );
      const owed = await oweEvent(tx as never, {
        ...owedOfReceipt(fact),
        subjectType: "entity",
        action: "create",
        subjectId: row.id,
        userId: input.userId,
        workspaceId: input.workspaceId,
        data: { profileSlug: "note", title: input.title },
        delivery: "full",
      });
      return { row, owed };
    });
    await committed.afterCommit();
    await dispatchOwed(committed.result.owed);
    const entity = committed.result.row;
    await new FacetRepository(database, eventRepository).attach(
      {
        entityId: entity.id,
        profileSlug: LIBRARY_ROLE_SLUG,
        userId: input.userId,
        workspaceId: input.workspaceId,
        properties: input.properties,
      },
      input.userId
    );
    return entity.id;
  },
};

/**
 * Queue a built-in `computer-files` recipe for `path` on this installation's
 * computer, once: an open one for the same installation, recipe and path is
 * the one. Returns the job id (the open one's when it was already there).
 */
async function queueFolderJob(input: {
  engine: Pick<
    InstallationRow,
    "id" | "userId" | "machineUserId" | "workspaceId" | "capabilityKey"
  >;
  path: string;
  recipe?: ComputerFilesRecipe;
  /** The installation whose setting needed it (said there when it fails). */
  folderFor: { installationId: string; setting: string };
}): Promise<string | null> {
  const recipe = input.recipe ?? FOLDER_ENSURE_RECIPE;
  const [open] = await db
    .select({ id: hostJobs.id })
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.installationId, input.engine.id),
        eq(hostJobs.kind, "verb"),
        inArray(hostJobs.status, ["queued", "leased", "running"]),
        drizzleSql`${hostJobs.spec} ->> 'builtin' = ${COMPUTER_FILES_CAPABILITY}`,
        drizzleSql`${hostJobs.spec} ->> 'recipe' = ${recipe}`,
        drizzleSql`${hostJobs.parameters} ->> 'path' = ${input.path}`
      )
    )
    .limit(1);
  if (open) return open.id;
  const [job] = await db
    .insert(hostJobs)
    .values({
      kind: "verb",
      installationId: input.engine.id,
      userId: input.engine.userId,
      machineUserId: input.engine.machineUserId,
      workspaceId: input.engine.workspaceId,
      spec: {
        op: "verb",
        builtin: COMPUTER_FILES_CAPABILITY,
        capabilityKey: input.engine.capabilityKey,
        recipe,
        ...(COMPUTER_FILES_EFFECT[recipe] === "read" ? { effect: "read" } : {}),
        answer: "json",
        folderFor: input.folderFor,
      },
      parameters: { path: input.path },
    })
    .returning({ id: hostJobs.id });
  const { signalHostJobQueued } =
    await import("../host-jobs/host-job-signals.js");
  signalHostJobQueued(input.engine.machineUserId);
  return job?.id ?? null;
}

/** Is this proposal still waiting for the person? */
async function stillPending(proposalId: string | undefined): Promise<boolean> {
  if (!proposalId) return false;
  const [p] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  return p?.status === "pending";
}

/**
 * The library at this location (step c): the one kept for the same computer
 * and folder when it is still the person's library; else the person's own
 * library at `<computer>:<path>` (its engine moved to this capability when
 * it names another); else a new one.
 */
async function ensureLocationLibrary(
  row: InstallationRow,
  field: SettingField,
  target: { id: string; name: string },
  path: string,
  kept: KeptLocation | undefined,
  deps: LocationDeps
): Promise<LocationStep> {
  if (kept?.libraryId && kept.computerId === target.id && kept.path === path) {
    const still = await ownedLibraryById(row.userId, kept.libraryId);
    if (still) return { step: "library", libraryId: still.id, created: false };
  }
  const location = libraryLocationOf(target.name, path);
  const found = await ownedLibraryAt(row.userId, location);
  if (found) {
    if (found.engine !== row.capabilityKey)
      await new FacetRepository(await getDb(), eventRepository).update(
        found.facetId,
        { properties: { engine: row.capabilityKey } },
        row.userId,
        found.facetUserId
      );
    return { step: "library", libraryId: found.id, created: false };
  }
  const recipes = Array.isArray(row.manifest.recipes)
    ? (row.manifest.recipes as Array<{ name?: unknown }>).map((r) => r.name)
    : [];
  const id = await deps.createLibrary({
    userId: row.userId,
    workspaceId: row.workspaceId ?? null,
    title: `${humanizeToken(row.capabilityKey)} library (${location})`,
    properties: {
      storage: "computer",
      location,
      engine: row.capabilityKey,
      ...(field.engine?.itemKind ? { itemKind: field.engine.itemKind } : {}),
      ...(recipes.includes("library-search")
        ? { searchVerb: "library-search" }
        : {}),
      itemCount: 0,
    },
  });
  return { step: "library", libraryId: id, created: true };
}

/**
 * Ensure every location of an installation that was just applied or
 * checked (desired installed). Never throws: a step that cannot be done is
 * said on the installation (`statusDetail`, slot `ensure`) and returned; a
 * pass with nothing to say takes back what an earlier pass said.
 */
export async function ensureLocations(
  row: InstallationRow,
  deps: LocationDeps = defaultDeps
): Promise<LocationStep[]> {
  if (row.desiredState !== "installed") return [];
  let decl: SettingsDeclaration | null;
  try {
    decl = settingsDeclarationOf(row.manifest);
  } catch {
    return [];
  }
  const fields = locationFieldsOf(decl);
  if (!decl || fields.length === 0) return [];
  const steps: LocationStep[] = [];
  const values = row.settings ?? {};
  const kept = keptOf(row).byKey;
  try {
    // (a) for the engine side: this installation keeps a location's folder
    // in its own folder setting; when it is SET, that folder is made and
    // measured here.
    const own = new Set<string>();
    for (const f of fields) {
      const key = f.engine?.setting;
      if (!key || own.has(key)) continue;
      own.add(key);
      const path = values[key];
      if (typeof path !== "string" || path === "") continue;
      const jobId = await queueFolderJob({
        engine: row,
        path,
        folderFor: { installationId: row.id, setting: key },
      });
      steps.push({ step: "folder", installationId: row.id, path, jobId });
    }
    // (b) and (c) for each location this installation names.
    const { loadPersonsComputer, loadLiveInstallation } =
      await import("./installations.js");
    for (const f of fields) {
      const v = asLocation(values[f.key]);
      if (!v) continue;
      const target = await loadPersonsComputer(row.userId, v.computerId);
      if (!target) {
        steps.push({
          step: "problem",
          key: f.key,
          message: `${f.label}: ${NOT_YOURS}.`,
        });
        continue;
      }
      const state: KeptLocation = {
        computerId: target.id,
        path: v.path,
        libraryId: null,
        ...(kept[f.key]?.engineAsk
          ? { engineAsk: kept[f.key]!.engineAsk }
          : {}),
      };
      const key = f.engine?.setting;
      if (key && target.id !== row.machineUserId) {
        const engine = await loadLiveInstallation(target.id, row.capabilityKey);
        const keptFolder =
          engine && engine.desiredState === "installed"
            ? (engine.settings ?? {})[key]
            : undefined;
        if (engine && keptFolder === v.path) {
          delete state.engineAsk;
          const jobId = await queueFolderJob({
            engine,
            path: v.path,
            folderFor: { installationId: row.id, setting: f.key },
          });
          steps.push({
            step: "folder",
            installationId: engine.id,
            path: v.path,
            jobId,
          });
        } else if (await stillPending(state.engineAsk)) {
          steps.push({
            step: "engine-ask",
            computerId: target.id,
            ask: "proposed",
          });
        } else {
          const here = await loadPersonsComputer(row.userId, row.machineUserId);
          const from = here?.name ?? "this computer";
          const label = decl.fields.find((x) => x.key === key)?.label ?? key;
          const live = engine && engine.desiredState === "installed";
          // Filed by the pod in its own name (`filedByPod`, always a
          // proposal), never as the origin computer's agent: that agent is
          // not the actor (the install is on another computer), and its
          // action allow-list may not hold installation.request, which
          // refused the ask outright (founder's Mac, 10 Dec 2026).
          const ask = await deps.request({
            userId: row.userId,
            agentUserId: null,
            computer: target,
            capabilityKey: row.capabilityKey,
            action: live ? "update" : "install",
            settings: { [key]: v.path },
            filedByPod: {
              author: LOCATION_AUTHOR,
              reasoning: live
                ? `${row.capabilityKey} on ${from} keeps its data on ${target.name} in ${v.path}. Approve to set ${label} of ${row.capabilityKey} on ${target.name} to that folder (it is ${typeof keptFolder === "string" ? keptFolder : "not set"}); the pod then makes sure the folder exists there.`
                : `${row.capabilityKey} on ${from} keeps its data on ${target.name} in ${v.path}. Approve to install ${row.capabilityKey} on ${target.name} with ${label} ${v.path}, so it stores what ${from} sends; the pod then makes sure the folder exists there.`,
            },
          });
          steps.push({
            step: "engine-ask",
            computerId: target.id,
            ask: ask.status,
          });
          if (ask.status === "proposed") state.engineAsk = ask.proposalId;
          if (ask.status === "refused")
            steps.push({
              step: "problem",
              key: f.key,
              message: `${f.label}: ${row.capabilityKey} could not be asked for on ${target.name}: ${ask.error}`,
            });
        }
      }
      if (f.engine) {
        const lib = await ensureLocationLibrary(
          row,
          f,
          target,
          v.path,
          kept[f.key],
          deps
        );
        steps.push(lib);
        if (lib.step === "library") state.libraryId = lib.libraryId;
      }
      await keep(row.id, f.key, state);
    }
  } catch (err) {
    logger.warn({ err, installationId: row.id }, "location ensure failed");
    steps.push({
      step: "problem",
      key: null,
      message: `Where its data lives could not be prepared: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
  const problems = steps.filter(
    (s): s is Extract<LocationStep, { step: "problem" }> => s.step === "problem"
  );
  await setNote(
    row.id,
    "ensure",
    problems.length > 0 ? problems.map((p) => p.message).join(" ") : null
  );
  return steps;
}

// ── The folder's answer ────────────────────────────────────────────────────

/**
 * At a folder job's finish: a folder that is not ready (the job failed, its
 * answer is not a folder's state, or the folder is missing or not writable)
 * is said on the installation whose setting needed it; a ready one takes
 * that back there and on the installation that keeps it. Never throws.
 */
export async function noteFolderJobFinished(job: HostJobRow): Promise<void> {
  if (
    job.kind !== "verb" ||
    (job.spec as { builtin?: unknown }).builtin !== COMPUTER_FILES_CAPABILITY
  )
    return;
  const folderFor = (job.spec as { folderFor?: { installationId?: unknown } })
    .folderFor;
  const target =
    typeof folderFor?.installationId === "string"
      ? folderFor.installationId
      : job.installationId;
  // Only an `agent_add` or a `cli_update` has no installation (CHECK
  // host_jobs_installation_required, 0498, 0511), and this is a `verb` run: the
  // guard only narrows the type.
  if (!target || !job.installationId) return;
  const path = String((job.parameters as { path?: unknown }).path ?? "");
  const slot = `folder:${job.machineUserId}:${path}`;
  try {
    const [computer] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, job.machineUserId))
      .limit(1);
    const where = `${computer?.name ?? "the computer"}:${path}`;
    if (job.status !== "done") {
      await setNote(
        target,
        slot,
        `The folder ${where} could not be prepared: ${job.error ?? "its job did not finish"}.`
      );
      return;
    }
    const { readRecipeOutput } = await import("../host-jobs/hosted-verbs.js");
    const read = readFolderState(readRecipeOutput(job.evidence).output);
    if (!read.ok) {
      await setNote(
        target,
        slot,
        `The folder ${where} could not be checked: ${read.problem}. Update the Synap runner there.`
      );
      return;
    }
    if (!folderReady(read.state)) {
      await setNote(
        target,
        slot,
        `The folder ${where} is not ready: ${read.state.error ?? (read.state.exists ? "it cannot be written" : "it does not exist")}.`
      );
      return;
    }
    for (const id of new Set([target, job.installationId]))
      await setNote(id, slot, null);
  } catch (err) {
    logger.warn({ err, hostJobId: job.id }, "folder job finish not noted");
  }
}

/** A folder's last known state on one computer, for a form. */
export interface KnownFolder {
  computerId: string;
  path: string;
  ready: boolean;
  freeBytes: number | null;
  totalBytes: number | null;
  checkedAt: string;
}

/**
 * The last folder state each of these computers reported in the last
 * {@link FOLDER_STATE_DAYS} days (the newest done `computer-files` job per
 * computer and folder): one bounded read, its printed answer only (never the
 * whole evidence), newest first.
 */
async function readFolderStates(
  machineUserIds: readonly string[],
  now: Date,
  limit = 200
): Promise<KnownFolder[]> {
  if (machineUserIds.length === 0) return [];
  const since = new Date(now.getTime() - FOLDER_STATE_DAYS * 86_400_000);
  const rows = await db
    .select({
      machineUserId: hostJobs.machineUserId,
      stdout: drizzleSql<
        string | null
      >`${hostJobs.evidence} -> 'output' ->> 'stdout'`,
      finishedAt: hostJobs.finishedAt,
    })
    .from(hostJobs)
    .where(
      and(
        inArray(hostJobs.machineUserId, [...machineUserIds]),
        drizzleSql`(${hostJobs.spec} ->> 'builtin') IS NOT NULL`,
        drizzleSql`${hostJobs.spec} ->> 'builtin' = ${COMPUTER_FILES_CAPABILITY}`,
        eq(hostJobs.status, "done"),
        gte(hostJobs.finishedAt, since)
      )
    )
    .orderBy(desc(hostJobs.finishedAt))
    .limit(limit);
  const seen = new Set<string>();
  const out: KnownFolder[] = [];
  for (const r of rows) {
    const read = readFolderState(r.stdout);
    if (!read.ok) continue;
    const id = `${r.machineUserId}\u0000${read.state.path}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      computerId: r.machineUserId,
      path: read.state.path,
      ready: folderReady(read.state),
      freeBytes: read.state.freeBytes,
      totalBytes: read.state.totalBytes,
      checkedAt: (r.finishedAt ?? now).toISOString(),
    });
  }
  return out;
}

// ── The lease ──────────────────────────────────────────────────────────────

/**
 * The installation's location settings as its lease hands them to the
 * runner (`LeasedHostJob.installation.locations`): the storage computer's
 * name now, the folder, and the library KEPT when the location was ensured
 * (null until it was, or when the value changed since). Null when it names
 * no location (the lease then carries no `locations`). Never throws: a
 * lease never fails on it.
 */
export async function leasedLocationsOf(
  row: Pick<InstallationRow, "manifest" | "settings" | "locations">
): Promise<Record<string, LeasedLocation> | null> {
  let decl: SettingsDeclaration | null = null;
  try {
    decl = settingsDeclarationOf(row.manifest);
  } catch {
    return null;
  }
  const named = locationFieldsOf(decl)
    .map((f) => [f.key, asLocation((row.settings ?? {})[f.key])] as const)
    .filter((e): e is readonly [string, LocationValue] => e[1] !== null);
  if (named.length === 0) return null;
  const kept = keptOf(row).byKey;
  const names = new Map<string, string>();
  try {
    const found = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        inArray(
          users.id,
          named.map(([, v]) => v.computerId)
        )
      );
    for (const u of found) if (u.name) names.set(u.id, u.name);
  } catch (err) {
    logger.warn({ err }, "lease locations: computer names not read");
  }
  const out: Record<string, LeasedLocation> = {};
  for (const [key, v] of named) {
    const k = kept[key];
    const same = !!k && k.computerId === v.computerId && k.path === v.path;
    const name = names.get(v.computerId) ?? null;
    out[key] = {
      computerId: v.computerId,
      computerName: name,
      path: v.path,
      location: name ? libraryLocationOf(name, v.path) : null,
      libraryId: same ? k!.libraryId : null,
    };
  }
  return out;
}

// ── The form's read ────────────────────────────────────────────────────────

/** A computer is online when its host runner leased within this long (it writes its `seenAt` every 5 min). */
const RUNNER_ONLINE_SECONDS = 10 * 60;

/** One computer a location (or a size bound by free space) may name, for the form. */
export interface LocationTarget {
  id: string;
  name: string;
  os: string | null;
  /** Its host runner leased within the last 10 minutes. */
  online: boolean;
  runnerSeenAt: string | null;
  /** The folders it last reported (`computer-files`), with their free space. */
  folders: KnownFolder[];
}

/** Does this declaration need the targets read (a location, or a size bound by free space)? */
export function needsLocationTargets(
  decl: SettingsDeclaration | null | undefined
): boolean {
  return (decl?.fields ?? []).some(
    (f) => f.type === "location" || (f.type === "size" && !!f.boundBy)
  );
}

/**
 * The person's computers as a location's targets: system, online state and
 * the folders they last reported. Two bounded reads (the runners' last
 * lease, the last folder states), together.
 */
export async function locationTargetsFor(
  computers: readonly Pick<ComputerRef, "id" | "name" | "os">[],
  now: Date = new Date()
): Promise<LocationTarget[]> {
  if (computers.length === 0) return [];
  const ids = computers.map((c) => c.id);
  const [seen, folders] = await Promise.all([
    db
      .select({
        id: users.id,
        seenAt: drizzleSql<
          string | null
        >`${users.agentMetadata} -> 'hostRunner' ->> 'seenAt'`,
      })
      .from(users)
      .where(inArray(users.id, ids)),
    readFolderStates(ids, now),
  ]);
  const seenAt = new Map(seen.map((r) => [r.id, r.seenAt ?? null]));
  return computers.map((c) => {
    const at = seenAt.get(c.id) ?? null;
    const age = at ? (now.getTime() - new Date(at).getTime()) / 1000 : null;
    return {
      id: c.id,
      name: c.name,
      os: c.os,
      online: age !== null && age >= 0 && age <= RUNNER_ONLINE_SECONDS,
      runnerSeenAt: at,
      folders: folders.filter((f) => f.computerId === c.id),
    };
  });
}
