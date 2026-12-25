/**
 * `couldStart` on a `synap_ask` reply: what the person's words could START.
 *
 * An agent that hears a wish asks the pod about it first, and a wish is not
 * in the pod yet: the reply was "nothing found" and the agent wrote its own
 * plan beside a ready one. So the reply names what fits, in three cases and
 * no other, to keep a plain question's answer clean:
 *   - the words name a template (THE ranker's own floor);
 *   - the question names a record it found, and a playbook is made for that
 *     record's role ("Is Brumelle worth it?" on a lead);
 *   - nothing was found at all: the goal templates, by name.
 * A failed read leaves the hint out and never costs the answer.
 */
import { stagesMapSubjectStatus } from "@synap/playbooks";
import {
  matchStartables,
  readStartables,
  startableRow,
  type StartableRow,
} from "../../../services/playbooks/startable.js";
import { resolveEntityWorkspaceId } from "./shared.js";

const FITS_LISTED = 8;
const GOALS_NAMED = 24;

export interface AskCouldStart {
  howTo: string;
  /** The record named in the question, when the playbooks are made for it. */
  subjectEntityId?: string;
  fits?: Array<StartableRow & { start: string }>;
  goals?: string[];
}

const HOW_TO =
  "The person wants something done or true, not only an answer? Start the ready one that fits: work they asked for now, a goal after their yes. match_playbooks with their words lists all of them. None fits: say so.";

const HOW_TO_RECORD =
  "Made for the record you found. When one does what the person asks, or settles their question better than what the pod holds now, start it in this turn, with subjectEntityId: it opens the work, waits for a review where this pod asks for one, and brings the person what is theirs to decide. Do not offer it and wait. None fits: just answer.";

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

    const asked = p.query.toLowerCase();
    const record = p.sources.find(
      (s) =>
        s.substrate === "semantic" &&
        s.title.trim().length > 2 &&
        asked.includes(s.title.trim().toLowerCase())
    );
    let made = false;
    if (record) {
      const { workspaceId } = await resolveEntityWorkspaceId(
        p.userId,
        record.id
      );
      if (workspaceId) {
        const { matchPlaybooks } = await import("../../playbooks.js");
        const rows = await matchPlaybooks(
          {
            userId: p.userId,
            agentUserId: p.agentUserId ?? null,
            isHubProtocol: true,
            workspaceId,
          },
          { workspaceId, entityId: record.id }
        );
        // The playbook that carries the record from status to status comes
        // first: it is what settles where the record goes next.
        const moves = (r: { id: string }) => {
          const stages: unknown = byId.get(r.id)?.stages;
          return Array.isArray(stages) && stagesMapSubjectStatus(stages);
        };
        ids.push(
          ...[
            ...rows.filter((r) => moves(r)),
            ...rows.filter((r) => !moves(r)),
          ].map((r) => r.id)
        );
        made = rows.length > 0;
      }
    }

    const fits = [...new Set(ids)]
      .map((id) => byId.get(id))
      .filter((t) => t !== undefined)
      .slice(0, FITS_LISTED);
    if (fits.length > 0) {
      return {
        howTo: made ? HOW_TO_RECORD : HOW_TO,
        ...(made ? { subjectEntityId: record!.id } : {}),
        fits: fits.map((t) => ({
          ...startableRow(t),
          start:
            t.scope === "project"
              ? "synap_start_track playbookId"
              : "synap_start_session templateId",
        })),
      };
    }
    if (p.sources.length > 0 || found.goals.length === 0) return undefined;
    return {
      howTo: HOW_TO,
      goals: found.goals.slice(0, GOALS_NAMED).map((g) => g.name),
    };
  } catch {
    return undefined;
  }
}
