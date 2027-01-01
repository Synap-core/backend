/**
 * The PROCESS half of a playbook definition — the subject lifecycle contract.
 *
 *   subjectProfile: { profileSlug, filter?, statusProperty? }
 *   activators?:        [{ on: "created" | "enters_status" | "count" |
 *                          "schedule" | "manual" | "run_ended", status?,
 *                          cron?, min?, playbook?, outcome?, size?, mode,
 *                          maxPendingApprovals? }]
 *   humanOnlyStatuses?: string[]
 *
 * ── WHERE IT IS STORED, AND WHY ONE FOLD ────────────────────────────────────
 * `activators` and `humanOnlyStatuses` are TOP-LEVEL on the wire (the process
 * contract), but the `playbooks` row has no column for them, so they are
 * stored inside `subject_profile`. Both describe the SUBJECT's lifecycle (an activator fires on the
 * subject kind's events; a human-only status is a value of the subject's status
 * property), so they are STORED inside the existing `subject_profile` jsonb,
 * beside `statusProperty`. {@link foldProcessIntoSubjectProfile} is the ONE
 * place the wire shape becomes the stored shape — the package projection, the
 * router create and the router update all call it, so `subjectProfile` (a
 * MANAGED field) carries them through install, reconcile and every run's
 * `definitionSnapshot` with no second path. Readers go through
 * {@link readPlaybookProcess}, never `subjectProfile.activators` by hand.
 */

import { z } from "zod";
import { readSubjectLifecycle, type PlaybookActivator } from "@synap/playbooks";
import {
  isSentenceCron,
  readRecordClause,
  type RecordClause,
} from "@synap-core/types/automations";
import { isCronTimezone } from "@synap/shared-utils";
import {
  type WorkerActivatorTrigger,
  WORKER_COUNT_MIN_FLOOR,
  WORKER_MAX_PENDING_APPROVALS_CEILING,
  WORKER_RUN_OUTCOMES,
  WORKER_SIZES,
  workerActivatorKey,
  type WorkerActivator,
} from "@synap-core/types/workers";

const statusValueSchema = z.string().trim().min(1).max(200);

/** One declared activator — see `PlaybookActivator` (@synap/playbooks). */
export const playbookActivatorSchema = z
  .strictObject({
    // Spelled out (the catalog mirror tripwire reads this literal list); held
    // to `WORKER_ACTIVATOR_TRIGGERS` by the type checks below.
    on: z.enum([
      "created",
      "enters_status",
      "count",
      "schedule",
      "manual",
      "run_ended",
    ]),
    status: z
      .union([statusValueSchema, z.array(statusValueSchema).min(1).max(20)])
      .optional(),
    cron: z.string().trim().min(1).max(120).optional(),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(
        isCronTimezone,
        "timezone must be an IANA zone (e.g. Europe/Paris)"
      )
      .optional(),
    startsPaused: z.literal(true).optional(),
    handToAgentId: z.string().trim().min(1).max(64).optional(),
    min: z.number().int().min(WORKER_COUNT_MIN_FLOOR).max(10_000).optional(),
    // A LINK (`run_ended`): the playbook whose run ending starts this one, by
    // name or id; resolved in the same space (or pod-wide) when the rule is
    // compiled (`services/playbooks/playbook-links.ts`).
    playbook: z.string().trim().min(1).max(200).optional(),
    outcome: z.enum(WORKER_RUN_OUTCOMES).optional(),
    // No default: an activator declared before sizes existed parses to the
    // SAME object (its compiled rule's seed hash does not move).
    size: z.enum(WORKER_SIZES).optional(),
    // `propose` is the default for public templates: a process starts only
    // when a person says so, unless the author explicitly chose `run`.
    // Spelled out for the catalog mirror tripwire; held to
    // `WORKER_ACTIVATOR_MODES` by the type checks below.
    mode: z.enum(["run", "propose", "appointment"]).default("propose"),
    maxPendingApprovals: z
      .number()
      .int()
      .min(1)
      .max(WORKER_MAX_PENDING_APPROVALS_CEILING)
      .optional(),
    // Keep only a thing that matches these shared filters (lists, views, goal
    // checks and automation triggers read the same). Opaque here so the served
    // schemas stay small and renderable; its one reader judges it below.
    record: (z.unknown() as unknown as z.ZodType<RecordClause>).optional(),
    // The two older words, still read as stored (`startConditions`,
    // `@synap/jobs` utils/stored-filter-words.ts); `record` says both.
    // Leave out a thing that carries this property.
    unless: z
      .strictObject({
        property: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .regex(/^[A-Za-z0-9_-]+$/, "a property slug"),
        present: z.literal(true),
      })
      .optional(),
    // Keep only a thing whose property holds one of these values.
    only: z
      .strictObject({
        property: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .regex(/^[A-Za-z0-9_-]+$/, "a property slug"),
        in: z.array(statusValueSchema).min(1).max(50),
      })
      .optional(),
    // Answers this start fixes, passed to every run it starts: a declared
    // param's name (checked against the playbook when the start compiles,
    // `checkActivatorParams`) or `subjectId`. A value is a string: the
    // compiled step resolves it as a template.
    params: z
      .record(
        z
          .string()
          .regex(
            /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
            "a param name (no __ prefix)"
          ),
        z.string().max(2000)
      )
      .refine((p) => Object.keys(p).length <= 20, "at most 20 params")
      .optional(),
  })
  .refine(
    (a) =>
      a.on === "schedule" ||
      (a.timezone === undefined &&
        a.startsPaused === undefined &&
        a.handToAgentId === undefined &&
        a.mode !== "appointment"),
    {
      message:
        'timezone, startsPaused, handToAgentId and mode "appointment" belong to on: "schedule"',
      path: ["on"],
    }
  )
  .refine((a) => typeof a.status !== "object" || a.on === "schedule", {
    message: 'a list of statuses is read by on: "schedule" only',
    path: ["status"],
  })
  .refine((a) => !a.handToAgentId || a.mode === "run", {
    message:
      'handToAgentId hands each run to an agent: it needs mode "run" (an appointment waits for a person)',
    path: ["handToAgentId"],
  })
  .refine((a) => a.mode !== "appointment" || a.size !== "per_thing", {
    message:
      "an appointment opens one session for a person at each tick, never one per thing",
    path: ["size"],
  })
  .refine((a) => (a.on !== "enters_status" && a.on !== "count") || !!a.status, {
    message:
      'An activator with on: "enters_status" or "count" needs the status it reads',
    path: ["status"],
  })
  .refine(
    (a) =>
      (a.on !== "created" && a.on !== "manual" && a.on !== "run_ended") ||
      a.status === undefined,
    {
      message:
        'An activator with on: "created", "manual" or "run_ended" takes no status',
      path: ["status"],
    }
  )
  .refine((a) => (a.on === "run_ended") === (a.playbook !== undefined), {
    message:
      'on: "run_ended" needs the playbook whose run ends, and only a run_ended takes one',
    path: ["playbook"],
  })
  .refine((a) => a.outcome === undefined || a.on === "run_ended", {
    message: 'outcome is read by on: "run_ended" only',
    path: ["outcome"],
  })
  .refine((a) => a.on !== "run_ended" || a.size !== "per_moment", {
    message:
      "a run_ended link starts one run on the ended run's subject (per_thing)",
    path: ["size"],
  })
  .refine((a) => (a.on === "schedule") === (a.cron !== undefined), {
    message: 'on: "schedule" needs a cron, and only a schedule takes one',
    path: ["cron"],
  })
  .refine((a) => a.cron === undefined || isSentenceCron(a.cron), {
    message:
      'cron must be hourly, daily, weekdays, weekly or monthly at a time (e.g. "0 9 * * 1") — the schedules a rule can run',
    path: ["cron"],
  })
  .refine((a) => (a.on === "count") === (a.min !== undefined), {
    message: `on: "count" needs min (≥ ${WORKER_COUNT_MIN_FLOOR}), and only a count takes one`,
    path: ["min"],
  })
  .refine((a) => a.on !== "count" || a.size !== "per_thing", {
    message:
      "a count worker runs once for the whole set (per_moment) — per_thing has no single thing to run on",
    path: ["size"],
  })
  .refine((a) => a.params === undefined || a.on !== "manual", {
    message:
      "a manual start is a button over the enablement's filter: it compiles no rule and takes no params",
    path: ["params"],
  })
  .refine((a) => a.unless === undefined || perThingFilterable(a), {
    message:
      'unless leaves out ONE thing: only a per_thing "created", "enters_status" or "schedule" activator takes it',
    path: ["unless"],
  })
  .refine((a) => a.only === undefined || perThingFilterable(a), {
    message:
      'only keeps ONE thing by its value: only a per_thing "created", "enters_status" or "schedule" activator takes it',
    path: ["only"],
  })
  .refine((a) => a.record === undefined || perThingFilterable(a), {
    message:
      'record keeps ONE thing by what it is: only a per_thing "created", "enters_status" or "schedule" activator takes it',
    path: ["record"],
  })
  .superRefine((a, ctx) => {
    if (a.record === undefined) return;
    const read = readRecordClause(a.record);
    if (!read.ok) {
      ctx.addIssue({ code: "custom", path: ["record"], message: read.error });
    }
  });

/** `record` / `unless` / `only` read one thing: a per_thing event, or a per_thing tick. */
function perThingFilterable(a: { on: string; size?: string }): boolean {
  if (a.on === "schedule") return a.size === "per_thing";
  return (
    (a.on === "created" || a.on === "enters_status") && a.size !== "per_moment"
  );
}

// The three spellings of one activator cannot drift: the wire (this schema),
// the dependency-free mirror (`PlaybookActivator`) and the shared vocabulary
// (`WorkerActivator`). A field added to one side only stops the build here.
type ActivatorWire = z.infer<typeof playbookActivatorSchema>;
const _wireIsMirror: PlaybookActivator = {} as ActivatorWire;
const _mirrorIsWire: ActivatorWire = {} as PlaybookActivator;
const _wireIsWorker: WorkerActivator = {} as ActivatorWire;
// …and the `on` list is the vocabulary's, both ways.
const _onIsTrigger: WorkerActivatorTrigger = {} as ActivatorWire["on"];
const _triggerIsOn: ActivatorWire["on"] = {} as WorkerActivatorTrigger;
void _onIsTrigger;
void _triggerIsOn;
void _wireIsMirror;
void _mirrorIsWire;
void _wireIsWorker;

export const playbookActivatorsSchema = z
  .array(playbookActivatorSchema)
  .max(12)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((a, i) => {
      const key = activatorKey(a);
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: [i],
          message: `activators repeats "${key}" — each trigger is declared once`,
        });
      }
      seen.add(key);
    });
  });

export const humanOnlyStatusesSchema = z.array(statusValueSchema).max(50);

/**
 * A playbook with no subject takes only a schedule activator: an event
 * activator fires on the subject kind's events. The create door refuses any
 * other with these words (`foldProcessIntoSubjectProfile`), and the capture
 * plan lane refuses the same playbook with the same ones before filing.
 */
export const ACTIVATORS_NEED_SUBJECT_MESSAGE =
  "activators need subjectProfile.profileSlug — an activator fires on the subject kind's events (only a schedule runs with no subject)";

/**
 * `subjectProfile.onEnd` is RETIRED (founder, 6 Nov 2026, decision 5e377b06;
 * 9 Nov, plan 73fa04b5 D1): a session end moves nothing. A write that still
 * sends it is refused with the catalog's own words (synap-app
 * `workspace-templates` rule `playbook-field-retired`), never stored.
 */
export const ON_END_RETIRED_MESSAGE =
  "subjectProfile.onEnd — retired: the process follows the kind's declared lifecycle, and a session end moves nothing. Remove onEnd.";

/**
 * `subjectProfile` — loose (unknown keys survive a round-trip), with the keys
 * this contract owns typed. `profileSlug` stays optional: a subject-less
 * playbook may still store `{}` and the existing doors already accept it.
 *
 * The retired `onEnd` is refused by a CHECK on the object, not by a key in its
 * shape: the Hub's OpenAPI generator (zod-to-openapi) cannot render `z.never`,
 * and one unrenderable key drops every route that embeds this schema from the
 * served reference. The check renders as nothing; the key is not advertised.
 */
export const playbookSubjectProfileSchema = z
  .looseObject({
    profileSlug: z.string().min(1).optional(),
    /** The subject kind's property slug holding its lifecycle (e.g. "post-status"). */
    statusProperty: z.string().trim().min(1).max(120).optional(),
    activators: playbookActivatorsSchema.optional(),
    humanOnlyStatuses: humanOnlyStatusesSchema.optional(),
    /**
     * The one record of `profileSlug` this playbook is dedicated to: it binds
     * and runs on that record only, and takes no activator. Pod-local: a package
     * install and the catalog refuse it.
     */
    entityId: z.uuid().optional(),
  })
  .superRefine((sp, ctx) => {
    if (sp.entityId !== undefined && !sp.profileSlug) {
      ctx.addIssue({
        code: "custom",
        path: ["entityId"],
        message:
          "subjectProfile.entityId needs subjectProfile.profileSlug: name the record's kind too",
      });
    }
    if (sp.onEnd !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["onEnd"],
        message: ON_END_RETIRED_MESSAGE,
      });
    }
  });

/**
 * The stable identity of an activator within one playbook — the ONE
 * derivation in `@synap-core/types/workers` (`workerActivatorKey`), which the
 * surfaces' "How often?" helper reads too.
 */
export const activatorKey = workerActivatorKey;

/**
 * THE fold: wire top-level `activators` / `humanOnlyStatuses` → stored inside
 * `subjectProfile`. Returns the `subjectProfile` to persist, or `undefined`
 * when the definition says nothing about any of the three (so a PATCH that is
 * silent stays silent). A top-level value WINS over a nested one — it is the
 * explicit contract spelling.
 *
 * Refuses (throws) activators without a subject kind, except a `schedule`
 * (one run per tick over nothing): an event activator fires on the subject
 * kind's events, and one with no kind could only compile into a rule that
 * fires on every entity.
 */
export function foldProcessIntoSubjectProfile(def: {
  subjectProfile?: Record<string, unknown> | null;
  activators?: unknown;
  humanOnlyStatuses?: unknown;
}): Record<string, unknown> | null | undefined {
  const hasTop =
    def.activators !== undefined || def.humanOnlyStatuses !== undefined;
  if (!hasTop) return def.subjectProfile;
  const base =
    def.subjectProfile && typeof def.subjectProfile === "object"
      ? { ...def.subjectProfile }
      : {};
  if (def.activators !== undefined) base.activators = def.activators;
  if (def.humanOnlyStatuses !== undefined)
    base.humanOnlyStatuses = def.humanOnlyStatuses;
  const acts = base.activators;
  if (
    Array.isArray(acts) &&
    acts.some((a) => (a as { on?: unknown } | null)?.on !== "schedule") &&
    typeof base.profileSlug !== "string"
  ) {
    throw new ProcessDeclarationError(ACTIVATORS_NEED_SUBJECT_MESSAGE);
  }
  return base;
}

/** The keys of the stored process that live inside `subject_profile`. */
export const SUBJECT_PROFILE_PROCESS_KEYS = [
  "statusProperty",
  "activators",
  "humanOnlyStatuses",
] as const;

/**
 * A `subjectProfile` PATCH replaces the stored object, and the process keys
 * ride inside it — so a patch that restates only `{ profileSlug, filter }`
 * (the Hub PATCH, an MCP edit, an older editor) silently erased the lifecycle
 * and retired every activator. This carries each stored process key the patch
 * does not name; only an explicit value (including `[]` / `null`) changes one.
 * A patch that binds a DIFFERENT kind carries nothing: the old kind's
 * lifecycle does not describe the new one.
 */
export function carryProcessOver(
  patch: Record<string, unknown> | null,
  stored: unknown
): Record<string, unknown> | null {
  if (!patch || !stored || typeof stored !== "object") return patch;
  const prev = stored as Record<string, unknown>;
  if (
    patch.profileSlug !== undefined &&
    patch.profileSlug !== prev.profileSlug
  ) {
    return patch;
  }
  const out = { ...patch };
  for (const k of SUBJECT_PROFILE_PROCESS_KEYS) {
    if (!(k in out) && prev[k] !== undefined) out[k] = prev[k];
  }
  return out;
}

/**
 * A re-declared schedule that names no `timezone` keeps the one stored on the
 * installed activator of the same key (a folded schedule's UTC, a zone the
 * person set): only a declaration that names a zone changes it, so a template
 * reconcile never moves when a schedule fires. A new activator names none and
 * compiles in its owner's zone.
 */
export function keepDeclaredZones(
  next: Record<string, unknown> | null,
  stored: unknown
): Record<string, unknown> | null {
  const acts = next?.activators;
  if (!Array.isArray(acts)) return next;
  const zones = new Map(
    readPlaybookProcess(stored)
      .activators.filter((a) => a.on === "schedule" && a.timezone)
      .map((a) => [activatorKey(a), a.timezone!])
  );
  if (zones.size === 0) return next;
  return {
    ...next,
    activators: acts.map((a) => {
      const act = a as { on?: unknown; timezone?: unknown };
      if (act?.on !== "schedule" || act.timezone !== undefined) return a;
      const zone = zones.get(activatorKey(a as PlaybookActivator));
      return zone ? { ...act, timezone: zone } : a;
    }),
  };
}

export class ProcessDeclarationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProcessDeclarationError";
  }
}

/** The process contract as read off a stored row (tolerant: stored jsonb is data). */
export interface PlaybookProcess {
  profileSlug: string | null;
  statusProperty: string | null;
  activators: PlaybookActivator[];
  humanOnlyStatuses: string[];
  /**
   * True when a STORED `activators` value failed to parse. Distinct from "no
   * activators": the compiler must not read a corrupt declaration as an empty
   * one and retire every rule it compiled.
   */
  activatorsInvalid: boolean;
}

/**
 * Read the process contract out of a stored `subject_profile` jsonb. The
 * lifecycle fields come from the ONE tolerant reader in @synap/playbooks
 * (`readSubjectLifecycle`, shared with @synap/jobs); the activators are parsed
 * here, with the write door's own schema.
 */
export function readPlaybookProcess(subjectProfile: unknown): PlaybookProcess {
  const sp =
    subjectProfile && typeof subjectProfile === "object"
      ? (subjectProfile as Record<string, unknown>)
      : {};
  const lifecycle = readSubjectLifecycle(subjectProfile);
  const acts = playbookActivatorsSchema.safeParse(sp.activators ?? []);
  return {
    ...lifecycle,
    activators: acts.success ? (acts.data as PlaybookActivator[]) : [],
    activatorsInvalid: !acts.success,
  };
}
