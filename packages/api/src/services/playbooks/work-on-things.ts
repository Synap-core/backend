/**
 * The playbooks that work on THESE records in the state they are in: what the
 * reply to a read, or to a write made by hand, names beside the records.
 *
 * Why: an agent that hears "follow up with the people who did not answer"
 * reads the leads, then writes the messages itself. It never asks which
 * playbook does that, because nothing it read said one exists.
 *
 * ONE rule, on what a playbook DECLARES, never on words:
 *   - it is made for the record's kind or one of its roles
 *     (`subjectProfile.profileSlug`), and its filter passes;
 *   - its STATE fits (`playbookFitsState`): the status it names as its moment
 *     (an activator's `status`) is the record's; or its stages carry that
 *     status, or start after it; one that names no status fits any open
 *     record. A finished record is offered only the playbook that names that
 *     finished status.
 *
 * Read through the floors of the doors that call it: the playbooks a key may
 * use (`readStartables`), and ids the caller has just been shown.
 */
import {
  db,
  entities,
  inArray,
  loadFacetRowsBatch,
  ProfileResolutionService,
  profiles,
} from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import {
  readPlaybookParams,
  stageForSubjectStatus,
  stageOnApproved,
  stagesMapSubjectStatus,
} from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import { TERMINAL_LIFECYCLE_CATEGORIES } from "@synap-core/types/lifecycle";
import { getUserMemberWorkspaceIds } from "../../routers/hub-protocol/rest/_shared.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { readPlaybookProcess } from "../../schemas/playbook-process.js";
import { START_RULE, STARTABLES_UNREAD } from "./start-rule.js";
import { readStartables, startableLine } from "./startable.js";
import { evaluateSubjectFilter } from "./subject-filter.js";

/** Playbooks named beside records. */
export const WORK_LISTED = 3;
/** Records read, and named per playbook. */
const THINGS_READ = 50;
const SUBJECTS_NAMED = 10;

/** The options of a lifecycle, in order, as the rule reads them. */
export interface StateOptions {
  options: ReadonlyArray<{ key: string; category?: string | null }>;
}

const CLOSED: ReadonlySet<string> = new Set(TERMINAL_LIFECYCLE_CATEGORIES);

/**
 * How well a playbook fits a status: 3 its declared moment, 2 its stages
 * carry the record on from here, 1 it names no status, 0 not now. PURE.
 */
export function playbookFitsState(
  playbook: Pick<Playbook, "subjectProfile" | "stages">,
  status: string | null,
  lifecycle: StateOptions | undefined
): 0 | 1 | 2 | 3 {
  const moments = readPlaybookProcess(
    playbook.subjectProfile
  ).activators.flatMap((a) => a.status ?? []);
  if (status !== null && moments.includes(status)) return 3;

  const options = lifecycle?.options ?? [];
  const at = options.findIndex((o) => o.key === status);
  if (at >= 0 && CLOSED.has(options[at]!.category ?? "")) return 0;

  const stages: unknown[] = Array.isArray(playbook.stages)
    ? playbook.stages
    : [];
  if (stagesMapSubjectStatus(stages)) {
    if (status !== null && stageForSubjectStatus(stages, status) !== null)
      return 2;
    const first = options.findIndex((o) =>
      stages.some(
        (s) =>
          (s as { subjectStatus?: unknown } | null)?.subjectStatus === o.key ||
          stageOnApproved(s) === o.key
      )
    );
    // Not started yet: no status, or one that comes before its first stage.
    return status === null || (at >= 0 && first > at) ? 2 : 0;
  }
  // It names its moment, and this is not it.
  return moments.length > 0 ? 0 : 1;
}

export interface WorkRow {
  name: string;
  for?: string;
  /** What it works on, and in which state these are. */
  worksOn: string;
  status: string | null;
  subjects: string[];
  /** How many of the records it fits, when more than `subjects` names. */
  fits?: number;
  start: {
    tool: "synap_start_session";
    args: { templateId: string; subjectEntityId: string };
  };
  /** Required answers the record does not give, by name. */
  needs?: Record<string, string>;
}

export interface WorkOnThings {
  note: string;
  playbooks: WorkRow[];
}

const NOTE_READ = `Made for these records in the state they are in, one run per record. ${START_RULE} Start it before you do that work by hand. None does it: go on.`;
const NOTE_WRITTEN =
  "A playbook works on what you just wrote. If the person asked for more than the record itself, start it instead of going on by hand.";

const logger = createLogger({ module: "work-on-things" });

/**
 * `undefined` = none fits, or this key reads no playbooks. A failed read is
 * logged and said, and never costs the reply it rides on.
 */
export async function workOnThings(p: {
  userId: string;
  agentUserId?: string | null;
  ids: readonly string[];
  /** The kind or role the caller asked for: its playbooks come first. */
  listedUnder?: string;
  written?: boolean;
}): Promise<WorkOnThings | typeof STARTABLES_UNREAD | undefined> {
  const ids = [...new Set(p.ids)].slice(0, THINGS_READ);
  if (ids.length === 0) return undefined;
  try {
    const pool = ((await readStartables(p))?.work ?? []).flatMap((playbook) => {
      const subject = playbook.subjectProfile as {
        profileSlug?: unknown;
        filter?: unknown;
      } | null;
      return typeof subject?.profileSlug === "string"
        ? [{ playbook, slug: subject.profileSlug, filter: subject.filter }]
        : [];
    });
    if (pool.length === 0) return undefined;

    const [rows, facets] = await Promise.all([
      db
        .select({
          id: entities.id,
          slug: entities.type,
          properties: entities.properties,
        })
        .from(entities)
        .where(inArray(entities.id, ids)),
      loadFacetRowsBatch(db, ids, {
        userId: p.userId,
        allowedWorkspaceIds: spacesWithinRequestGrant(
          await getUserMemberWorkspaceIds(p.userId)
        ),
      }),
    ]);
    // Each record as every kind and role it is, with that one's own fields.
    const faces = rows.flatMap((row) => [
      {
        id: row.id,
        slug: row.slug,
        properties: (row.properties ?? {}) as Record<string, unknown>,
        status: null as string | null,
      },
      ...(facets.get(row.id) ?? []).map((f) => ({
        id: row.id,
        slug: f.slug,
        properties: f.properties,
        status: f.status,
      })),
    ]);
    const slugs = new Set(faces.map((f) => f.slug));
    const made = pool.filter((c) => slugs.has(c.slug));
    if (made.length === 0) return undefined;

    const kinds = await db
      .select({ id: profiles.id, slug: profiles.slug })
      .from(profiles)
      .where(inArray(profiles.slug, [...new Set(made.map((c) => c.slug))]));
    const lifecycles = await new ProfileResolutionService(
      db
    ).getEffectiveLifecycles(kinds.map((k) => k.id));
    const lifecycleOf = (slug: string) =>
      kinds
        .filter((k) => k.slug === slug)
        .map((k) => lifecycles.get(k.id))
        .find((l) => l !== undefined);

    const found = made.flatMap(({ playbook, slug, filter }) => {
      const lifecycle = lifecycleOf(slug);
      const fitting = faces.flatMap((face) => {
        if (face.slug !== slug) return [];
        if (evaluateSubjectFilter(filter, face.properties) === "fail")
          return [];
        const value = lifecycle && face.properties[lifecycle.propertySlug];
        const status = typeof value === "string" ? value : face.status;
        const fit = playbookFitsState(playbook, status, lifecycle);
        return fit > 0 ? [{ id: face.id, status, fit }] : [];
      });
      if (fitting.length === 0) return [];
      const fit = Math.max(...fitting.map((f) => f.fit));
      const best = fitting.filter((f) => f.fit === fit);
      return [{ playbook, slug, fit, best }];
    });
    if (found.length === 0) return undefined;
    found.sort(
      (a, b) =>
        Number(b.slug === p.listedUnder) - Number(a.slug === p.listedUnder) ||
        b.fit - a.fit ||
        b.best.length - a.best.length ||
        a.playbook.name.localeCompare(b.playbook.name)
    );
    return {
      note: p.written ? NOTE_WRITTEN : NOTE_READ,
      playbooks: found.slice(0, WORK_LISTED).map((f) => {
        const line = startableLine(f.playbook.description, 80);
        const needs = readPlaybookParams(f.playbook.params).filter(
          (q) => q.required && q.type !== "entity" && q.default === undefined
        );
        return {
          name: f.playbook.name,
          ...(line ? { for: line } : {}),
          worksOn: f.slug,
          status: f.best[0]!.status,
          subjects: f.best.slice(0, SUBJECTS_NAMED).map((b) => b.id),
          ...(f.best.length > SUBJECTS_NAMED ? { fits: f.best.length } : {}),
          start: {
            tool: "synap_start_session" as const,
            args: {
              templateId: f.playbook.id,
              subjectEntityId: f.best[0]!.id,
            },
          },
          ...(needs.length > 0
            ? {
                needs: Object.fromEntries(
                  needs.map((q) => [q.name, q.label ?? q.name])
                ),
              }
            : {}),
        };
      }),
    };
  } catch (err) {
    logger.warn({ err }, "playbooks for these records NOT read");
    return STARTABLES_UNREAD;
  }
}
