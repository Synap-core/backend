/**
 * What a person can START on this pod, named for an agent: the goal templates
 * and the playbooks it may use, one line each.
 *
 * Why a LIST and not only a match: `rankRouteCandidates` compares words, so
 * "On me paie toujours en retard" finds nothing in a template written in
 * English, and "I want five more" holds none of its words. An agent reads a
 * short list in any language. Measured 25 Dec 2026 on 73 written wishes that
 * have a template: the words alone put it in the first three for 6. The list
 * needs no AI key and no vector search.
 *
 * Shown by the doors an agent opens first: `synap_orient` (`couldStart`), an
 * `synap_ask` that found nothing, `synap_match_playbooks` (`alsoStartable`)
 * and a goal started by hand (`synap_start_track`, `readyTemplates`).
 *
 * The rows come through the playbooks VisibilityRule, the floor
 * `matchPlaybooks` reads through, and only for a key that reads playbooks.
 */
import { db, playbooks, eq, and, getRequestGrant } from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  grantBoundsDoor,
  isFencedGrant,
  READS,
} from "../../access/grant-door-fence.js";
import {
  readCriteria,
  readPlaybookParams,
  type PlaybookParam,
} from "@synap/playbooks";
import { readGoalTemplate } from "../../schemas/goal-template.js";
import { measureKeyParam } from "../capabilities/measure-check.js";
import { isGoalTemplate } from "../tracks/goal-template.js";
import { rankRouteCandidates } from "../routing/suggest-routes.js";
import { dedicatedSubjectId } from "./pinned-subject.js";
import {
  playbookSearchText,
  playbookTriggers,
} from "./playbook-search-text.js";

/** The longest "what it is for" a listed row carries, in characters. */
export const STARTABLE_LINE_CAP = 110;
/** Goal templates named in a briefing; `more` counts the rest. */
export const STARTABLE_GOALS_LISTED = 24;

export interface StartableRow {
  id: string;
  name: string;
  /** What it is for: the first sentence of its author's description. */
  for?: string;
}

/** A goal template as a person's start form reads it. */
export interface StartableGoalRow extends StartableRow {
  /** What its checks count, one statement each (placeholders unfilled). */
  counts: string[];
  /** The questions it asks, with their defaults. */
  params: PlaybookParam[];
  /** True when starting it opens a sub-project of its own. */
  opensHome: boolean;
  /**
   * The params a counted check's calendar period reads (`period: { param }`):
   * the form offers their options as periods, in the person's words.
   */
  periodParams: string[];
}

export interface Startables {
  /** Goal templates (`synap_start_track` + `playbookId`), by name. */
  goals: Playbook[];
  /** Playbooks (`synap_start_session` + `templateId`), by name. */
  work: Playbook[];
}

/** The first sentence of a description, on one line, cut at a word. */
export function startableLine(
  description: string | null | undefined,
  cap = STARTABLE_LINE_CAP
): string | undefined {
  const text = (description ?? "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const sentence = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
  const line = sentence.replace(/\.$/, "");
  if (line.length <= cap) return line;
  const cut = line.slice(0, cap - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > cap / 2 ? cut.slice(0, space) : cut).replace(/(?<![\s,;:])[\s,;:]+$/, "")}…`;
}

export function startableRow(p: Playbook, cap?: number): StartableRow {
  const line = startableLine(p.description, cap);
  return { id: p.id, name: p.name, ...(line ? { for: line } : {}) };
}

/** A goal template with what a person's start form needs: checks, params. */
export function startableGoalRow(p: Playbook): StartableGoalRow {
  const read = readGoalTemplate(p.metadata);
  return {
    ...startableRow(p),
    counts: readCriteria(p.criteria).map((c) => c.statement),
    params: readPlaybookParams(p.params),
    opensHome: "goal" in read && !!read.goal?.subProject,
    periodParams: [
      ...new Set(
        readCriteria(p.criteria).flatMap((c) => {
          const name = measureKeyParam(
            (c.check.params as { period?: unknown } | undefined)?.period
          );
          return name === null ? [] : [name];
        })
      ),
    ],
  };
}

/**
 * Every startable template the caller may use. A playbook made for ONE record
 * is that record's, and a staged project method is legacy guidance
 * (`isGoalTemplate`): neither is offered. `null` = this key does not read
 * playbooks. THROWS on a failed read: each door says so its own way.
 */
export async function readStartables(ctx: {
  userId: string;
  agentUserId?: string | null;
}): Promise<Startables | null> {
  const grant = getRequestGrant();
  if (isFencedGrant(grant) && !grantBoundsDoor(READS("playbook"), grant!))
    return null;
  const rows = (await db
    .select()
    .from(playbooks)
    .where(
      and(
        scopedDb(AccessContext.agent(ctx)).predicate(playbooks),
        eq(playbooks.status, "active")
      )
    )) as Playbook[];
  const offered = rows
    .filter((p) => !dedicatedSubjectId(p.subjectProfile))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    goals: offered.filter((p) => p.scope === "project" && isGoalTemplate(p)),
    work: offered.filter((p) => p.scope !== "project"),
  };
}

/** The templates these words name, best first: THE ranker, over `pool`. */
export function matchStartables(
  pool: readonly Playbook[],
  words: string
): Playbook[] {
  return rankRouteCandidates({
    entity: {},
    intentText: words,
    candidates: pool.map((p) => ({
      kind: "playbook" as const,
      id: p.id,
      name: p.name,
      text: playbookSearchText(p),
      description: p.description,
      triggers: playbookTriggers(p.metadata),
      subjectProfileSlug: null,
      row: p,
    })),
  }).map((r) => r.candidate.row);
}
