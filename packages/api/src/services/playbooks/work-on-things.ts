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
 *   - its STATE fits (`record-state.ts`, the one rule for every offer);
 *   - someone starts it: one that only runs by itself is not offered.
 * When nothing fits the records themselves, the records ONE relation away are
 * asked the same (a message is sent to a person, who is a lead in outreach).
 *
 * Read through the floors of the doors that call it: the playbooks a key may
 * use (`readStartables`), the records and relations they may see.
 */
import { createLogger } from "@synap-core/core";
import { and, db, desc, inArray, or } from "@synap/database";
import { relations, type Playbook } from "@synap/database/schema";
import { readPlaybookParams } from "@synap/playbooks";
import { AccessContext, scopedDb } from "../../access/index.js";
import { readPlaybookProcess } from "../../schemas/playbook-process.js";
import { playbookFitsState, readRecordFaces } from "./record-state.js";
import { START_RULE, STARTABLES_UNREAD } from "./start-rule.js";
import { readStartables, startableLine } from "./startable.js";
import { evaluateSubjectFilter } from "./subject-filter.js";

/** Playbooks named beside records. */
export const WORK_LISTED = 3;
/** Records read, and named per playbook. */
const THINGS_READ = 50;
const SUBJECTS_NAMED = 10;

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
  /** Said when the playbooks work on records ONE relation away. */
  linked?: string;
  playbooks: WorkRow[];
}

const NOTE_READ = `Made for these records in the state they are in, one run per record. ${START_RULE} Start it before you do that work by hand. None does it: go on.`;
const NOTE_WRITTEN =
  "A playbook works on what you just wrote. If the person asked for more than the record itself, start it instead of going on by hand.";

const logger = createLogger({ module: "work-on-things" });

interface Pooled {
  playbook: Playbook;
  slug: string;
  filter: unknown;
}

interface Found {
  playbook: Playbook;
  slug: string;
  fit: number;
  best: Array<{ id: string; status: string | null }>;
}

/** The playbooks of `pool` that fit these records, each with the ones it fits best. */
async function fitting(
  userId: string,
  ids: readonly string[],
  pool: readonly Pooled[]
): Promise<Found[]> {
  const faces = await readRecordFaces(userId, ids);
  return pool.flatMap(({ playbook, slug, filter }) => {
    const fits = faces.flatMap((face) => {
      if (face.slug !== slug) return [];
      if (evaluateSubjectFilter(filter, face.properties) === "fail") return [];
      const fit = playbookFitsState(playbook, face);
      return fit > 0 ? [{ id: face.id, status: face.status, fit }] : [];
    });
    if (fits.length === 0) return [];
    const fit = Math.max(...fits.map((f) => f.fit));
    return [{ playbook, slug, fit, best: fits.filter((f) => f.fit === fit) }];
  });
}

/**
 * Does a person (or an agent for them) start it, or does it only run by
 * itself? One whose every activator is in `run` mode is the pod's own work:
 * named, it answers nobody's "do this".
 */
export function startedByHand(p: Playbook): boolean {
  const { activators } = readPlaybookProcess(p.subjectProfile);
  return activators.length === 0 || activators.some((a) => a.mode !== "run");
}

/** The records ONE relation away, newest first, that this caller may see. */
async function linkedRecords(
  userId: string,
  ids: readonly string[]
): Promise<string[]> {
  const rows = await db
    .select({ from: relations.sourceEntityId, to: relations.targetEntityId })
    .from(relations)
    .where(
      and(
        or(
          inArray(relations.sourceEntityId, [...ids]),
          inArray(relations.targetEntityId, [...ids])
        ),
        scopedDb(AccessContext.agent({ userId })).predicate(relations)
      )
    )
    .orderBy(desc(relations.createdAt), desc(relations.id))
    .limit(THINGS_READ * 2);
  const read = new Set(ids);
  const near = rows
    .flatMap((r) => [r.from, r.to])
    .filter((id): id is string => typeof id === "string" && !read.has(id));
  return [...new Set(near)].slice(0, THINGS_READ);
}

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

    const own = (await fitting(p.userId, ids, pool)).filter((f) =>
      startedByHand(f.playbook)
    );
    // Nothing to start on these records themselves: a sent message has no
    // playbook of its own, the lead it went to has. ONE relation, no further.
    const linked =
      own.length > 0
        ? []
        : (
            await fitting(p.userId, await linkedRecords(p.userId, ids), pool)
          ).filter((f) => startedByHand(f.playbook));
    const found = own.length > 0 ? own : linked;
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
      ...(linked.length > 0
        ? {
            linked:
              "These work on the records linked to the ones you have: `subjects` are the linked records' ids.",
          }
        : {}),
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
