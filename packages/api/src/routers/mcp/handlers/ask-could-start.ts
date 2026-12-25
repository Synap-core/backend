/**
 * `couldStart` on a `synap_ask` reply: what the person's words could START.
 *
 * An agent that hears a wish asks the pod about it first, and a wish is not
 * in the pod yet: the reply was "nothing found" and the agent wrote its own
 * plan beside a ready one. So the reply names what fits, in three cases and
 * no other, to keep a plain question's answer clean:
 *   - the words name a template (THE ranker's own floor);
 *   - a playbook is made for a record it found, in the state that is in
 *     (`work-on-things.ts`: "Is Brumelle worth it?" on a new lead);
 *   - nothing found is clearly about the question, and it got no answer: the
 *     goal templates and playbooks, by name.
 * A failed read is said as such and never costs the answer.
 */
import { createLogger } from "@synap-core/core";
import {
  matchStartables,
  readStartables,
  startableRow,
  type StartableRow,
} from "../../../services/playbooks/startable.js";
import {
  workOnThings,
  type WorkOnThings,
} from "../../../services/playbooks/work-on-things.js";
import {
  NONE_FITS,
  START_RULE,
  STARTABLES_UNREAD,
} from "../../../services/playbooks/start-rule.js";
import { unfitForRecord } from "../../../services/playbooks/record-state.js";
import { tokenize } from "../../../services/routing/suggest-routes.js";

const FITS_LISTED = 5;
const GOALS_NAMED = 24;
const WORK_NAMED = 80;

export interface AskCouldStart {
  howTo?: string;
  /** Playbooks made for the records found, in the state they are in. */
  onTheseRecords?: WorkOnThings | typeof STARTABLES_UNREAD;
  fits?: Array<StartableRow & { start: string }>;
  goals?: string[];
  work?: string[];
}

const HOW_TO = `The person wants something done or true, not only an answer? One of these may do it. ${START_RULE} match_playbooks with their words lists all of them. ${NONE_FITS}`;

const logger = createLogger({ module: "ask-could-start" });

/** At least half of the words of the record's title are in the question. */
function clearlyAbout(query: string, title: string): boolean {
  const asked = tokenize(query);
  const words = [...tokenize(title).keys()];
  const shared = words.filter((w) => asked.has(w)).length;
  return shared > 0 && shared * 2 >= words.length;
}

export async function askCouldStart(p: {
  query: string;
  userId: string;
  agentUserId?: string | null;
  sources: ReadonlyArray<{ substrate: string; id: string; title: string }>;
  /** The pod composed an answer. */
  answered?: boolean;
}): Promise<AskCouldStart | typeof STARTABLES_UNREAD | undefined> {
  try {
    const found = await readStartables(p);
    if (!found) return undefined;
    const all = [...found.goals, ...found.work];
    const byId = new Map(all.map((t) => [t.id, t]));
    const ids = matchStartables(all, p.query).map((t) => t.id);

    // Only records the question is clearly about: a search always finds
    // something, and a playbook for a record nobody asked about sent an agent
    // away from the list it needed.
    const about = p.sources.filter(
      (s) => s.substrate === "semantic" && clearlyAbout(p.query, s.title)
    );
    // Not in the state that record is in: not offered, by words either.
    const unfit = about[0]
      ? await unfitForRecord({
          userId: p.userId,
          entityId: about[0].id,
          offered: found.work,
        })
      : new Set<string>();
    const work = await workOnThings({
      userId: p.userId,
      agentUserId: p.agentUserId ?? null,
      ids: about.map((s) => s.id),
    });

    const fits = [...new Set(ids)]
      .filter((id) => !unfit.has(id))
      .map((id) => byId.get(id))
      .filter((t) => t !== undefined)
      .slice(0, FITS_LISTED);
    if (fits.length > 0) {
      return {
        howTo: HOW_TO,
        ...(work ? { onTheseRecords: work } : {}),
        fits: fits.map((t) => ({
          ...startableRow(t),
          start:
            t.scope === "project"
              ? "synap_start_track playbookId"
              : "synap_start_session templateId",
        })),
      };
    }
    if (work) return { onTheseRecords: work };
    // Every name, when nothing found is clearly about the question and it got
    // no answer.
    if (about.length > 0 || p.answered || all.length === 0) return undefined;
    return {
      howTo: HOW_TO,
      goals: found.goals.slice(0, GOALS_NAMED).map((g) => g.name),
      work: found.work.slice(0, WORK_NAMED).map((w) => w.name),
    };
  } catch (err) {
    logger.warn({ err }, "ask: what could be started NOT read");
    return STARTABLES_UNREAD;
  }
}
