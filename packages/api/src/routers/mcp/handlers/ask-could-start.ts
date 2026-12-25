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
 *   - nothing was found at all: the goal templates, by name.
 * A failed read leaves the hint out and never costs the answer.
 */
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

const FITS_LISTED = 5;
const GOALS_NAMED = 24;

export interface AskCouldStart {
  howTo?: string;
  /** Playbooks made for the records found, in the state they are in. */
  onTheseRecords?: WorkOnThings;
  fits?: Array<StartableRow & { start: string }>;
  goals?: string[];
}

const HOW_TO =
  "The person wants something done or true, not only an answer? Start the ready one that fits: work they asked for now, a goal after their yes. match_playbooks with their words lists all of them. None fits: say so.";

export async function askCouldStart(p: {
  query: string;
  userId: string;
  agentUserId?: string | null;
  sources: ReadonlyArray<{ substrate: string; id: string; title: string }>;
}): Promise<AskCouldStart | undefined> {
  try {
    const found = await readStartables(p);
    if (!found) return undefined;
    const all = [...found.goals, ...found.work];
    const byId = new Map(all.map((t) => [t.id, t]));
    const ids = matchStartables(all, p.query).map((t) => t.id);

    // The records it found, and the playbooks made for them in their state:
    // from what a playbook declares, whatever the words were.
    const work = await workOnThings({
      userId: p.userId,
      agentUserId: p.agentUserId ?? null,
      ids: p.sources.filter((s) => s.substrate === "semantic").map((s) => s.id),
    });

    const fits = [...new Set(ids)]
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
    if (p.sources.length > 0 || found.goals.length === 0) return undefined;
    return {
      howTo: HOW_TO,
      goals: found.goals.slice(0, GOALS_NAMED).map((g) => g.name),
    };
  } catch {
    return undefined;
  }
}
