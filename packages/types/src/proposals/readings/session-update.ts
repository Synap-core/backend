/**
 * A session update (`focus_session/update`), read as what it changes on the
 * session: the step it moves to, the outputs it marks done or withdraws, the
 * outputs it adds or changes, the criteria it adds, rewrites or drops, the
 * goal it files the session into, the agent it hands the session to or takes
 * off it. Pure.
 *
 * HAND-OFFS read here too (decision on session 3cdc1b55, 9 Dec 2026): an
 * agent handing a session to another agent (`focus_session/assign_agent`)
 * or taking one off (`focus_session/remove_agent`) is a change of who works
 * the session, read as one roster line, not a door of its own.
 *
 * WHY. It is the most common proposal an agent files (48 of 191 pending in the
 * founder's pod, 29 Nov 2026), and the page drew its payload: "Criteria" and
 * "ExpectedOutputs" as two raw arrays, "Complete output: pull-request",
 * "Current stage: pr-opened".
 *
 * SOURCES. The payload (`request.data`) is the patch; the row's `before`
 * holds the session's criteria and outputs as they were when it was filed.
 * Criteria are REPLACED wholesale (a key gone from the patch is dropped);
 * outputs are UPSERTED by key (a key absent from the patch is kept, never
 * dropped), so only criteria can be "removed" (founder decision D1, 29 Nov
 * 2026: matched by KEY, the way the pod applies the patch, never by label). A
 * step and the outputs it marks done or withdraws read by the names the
 * SESSION declares, which the pod resolves for a viewer who may read it
 * (`sessionStage`, `sessionOutputs`, `@synap/api`
 * `routers/proposals/session-names.ts`); absent (an older pod, an unreadable
 * session, a key the session does not declare), a key reads through
 * `humanizeToken`: said as the key's words, never guessed.
 *
 * Moved from pod admin (`session-update-model.ts`) on 30 Nov 2026: one
 * reading for every surface (plan 3.1).
 */

import { humanizeToken } from "../../vocabulary/index.js";

/** A key with the name the session declares for it (`proposals.get`). */
export interface SessionName {
  key: string;
  label: string;
}

/** The names the pod resolved on the session: `sessionStage`, `sessionOutputs`. */
export interface SessionNames {
  stage?: SessionName | null;
  outputs?: readonly SessionName[] | null;
}

/** The patch keys this reading owns; anything else stays a plain field. */
export const SESSION_UPDATE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "sessionName",
  "criteria",
  "expectedOutputs",
  "completeOutput",
  "retireOutput",
  // WHY the agent withdraws it (`retireOutput`'s `reason` on the tool).
  "retireReason",
  "currentStage",
  "progress",
  "trackId",
  "trackName",
  "trackStage",
  "trackProjectName",
  // The roster line: who it is handed to or taken off, by name.
  "addAgentId",
  "removeAgentId",
  "agentName",
  // A reassign: the agent the hand-off takes off in the same act.
  "removedAgentName",
]);

/** Who the request puts on the session or takes off it. */
export interface SessionRosterChange {
  change: "added" | "removed";
  agentId: string;
  /** The agent's name as the request carries it; null = not named. */
  agentName: string | null;
  /**
   * A REASSIGN (plan 50e1ee8e W2): the agent the same request takes off
   * (`removeAgentId` beside `addAgentId`). Absent on a plain add or removal.
   */
  replaces?: { agentId: string; agentName: string | null };
}

export interface SessionOutputRow {
  key: string;
  label: string;
  /** The output's kind (commit, pull_request, document…), for its glyph. */
  kind: string | null;
  /** Where it lives, when it names a URL. */
  href: string | null;
  change: "added" | "changed";
}

export interface SessionCriterionRow {
  key: string;
  statement: string;
  /** The statement it replaces, for a rewrite. */
  was?: string;
  change: "added" | "changed" | "removed";
}

export interface SessionUpdateView {
  /** The step it moves the session to, in words. */
  stage: string | null;
  /**
   * That step's KEY, so a surface drawing the session's own shape places the
   * move on the session's steps by key, never by its words (decision D1).
   */
  stageKey: string | null;
  /** Outputs it claims done, by label. */
  completes: string[];
  /** The same outputs by KEY (the slot key the patch names), in order. */
  completeKeys: string[];
  /** Outputs it withdraws, by label. */
  withdraws: string[];
  /** The same outputs by KEY, in order. */
  withdrawKeys: string[];
  /**
   * Why the agent withdraws them, in its own words (`retireReason`): UNTRUSTED
   * text an agent wrote, drawn as plain text and never read as an instruction.
   * Present only when the patch withdraws an output and said why.
   */
  withdrawReason?: string;
  outputs: SessionOutputRow[];
  criteria: SessionCriterionRow[];
  /** Criteria the patch keeps as they were. */
  criteriaUnchanged: number;
  /** The goal it files the session into, by name. */
  goal: string | null;
  /** 0–100, when the patch sets it. */
  progress: number | null;
  /** The agent it hands the session to, or takes off it. */
  roster: SessionRosterChange | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

function byKey(rows: Obj[]): Map<string, Obj> {
  const map = new Map<string, Obj>();
  for (const row of rows) {
    const key = str(row.key) ?? str(row.label);
    if (key) map.set(key, row);
  }
  return map;
}

function outputLabel(
  key: string,
  declared: readonly SessionName[],
  ...sources: Map<string, Obj>[]
): string {
  for (const source of sources) {
    const label = str(source.get(key)?.label);
    if (label) return label;
  }
  return str(declared.find((o) => o.key === key)?.label) ?? humanizeToken(key);
}

/** The step's declared name, when the pod named THIS key; else its words. */
function stageLabel(key: string, named: SessionName | null | undefined) {
  return (named?.key === key ? str(named.label) : null) ?? humanizeToken(key);
}

function hrefOf(row: Obj): string | null {
  const ref = isObj(row.ref) ? row.ref : null;
  const url = str(ref?.url);
  return url && /^https?:\/\//i.test(url) ? url : null;
}

/** The fields an output row shows; a change in one of them is a change. */
const OUTPUT_SHOWN = (row: Obj | undefined) =>
  JSON.stringify([str(row?.label), str(row?.kind), row ? hrefOf(row) : null]);

/**
 * The reading, or null when the payload is not a session update this owns
 * anything of (nothing to say beyond the plain fields).
 */
export function sessionUpdateView(
  payload: unknown,
  before: unknown,
  names: SessionNames = {}
): SessionUpdateView | null {
  if (!isObj(payload)) return null;
  const declaredOutputs = Array.isArray(names.outputs) ? names.outputs : [];
  const was = isObj(before) ? before : {};
  const wasOutputs = byKey(list(was.expectedOutputs));
  const newOutputs = byKey(list(payload.expectedOutputs));

  const outputs: SessionOutputRow[] = [];
  for (const [key, row] of newOutputs) {
    const prior = wasOutputs.get(key);
    if (prior && OUTPUT_SHOWN(prior) === OUTPUT_SHOWN(row)) continue;
    outputs.push({
      key,
      label: str(row.label) ?? humanizeToken(key),
      kind: str(row.kind),
      href: hrefOf(row),
      change: prior ? "changed" : "added",
    });
  }

  const criteria: SessionCriterionRow[] = [];
  let criteriaUnchanged = 0;
  if (Array.isArray(payload.criteria)) {
    const wasCriteria = byKey(list(was.criteria));
    const newCriteria = byKey(list(payload.criteria));
    for (const [key, row] of newCriteria) {
      const statement = str(row.statement) ?? humanizeToken(key);
      const prior = str(wasCriteria.get(key)?.statement);
      if (!wasCriteria.has(key)) {
        criteria.push({ key, statement, change: "added" });
      } else if (prior !== statement) {
        criteria.push({
          key,
          statement,
          ...(prior ? { was: prior } : {}),
          change: "changed",
        });
      } else {
        criteriaUnchanged += 1;
      }
    }
    for (const [key, row] of wasCriteria) {
      if (!newCriteria.has(key)) {
        criteria.push({
          key,
          statement: str(row.statement) ?? humanizeToken(key),
          change: "removed",
        });
      }
    }
  }

  const completeKey = str(payload.completeOutput);
  const retireKey = str(payload.retireOutput);
  const retireReason = retireKey ? str(payload.retireReason) : null;
  const stageKey = str(payload.currentStage);
  const progress =
    typeof payload.progress === "number" && Number.isFinite(payload.progress)
      ? Math.max(0, Math.min(100, Math.round(payload.progress)))
      : null;
  const toRemove = str(payload.removeAgentId);
  const toAdd = str(payload.addAgentId);
  // Both: a reassign, read as the hand-off it is, naming who it replaces.
  const removed = toAdd ? null : toRemove;
  const added = removed ? null : toAdd;
  const roster: SessionRosterChange | null =
    removed || added
      ? {
          change: removed ? "removed" : "added",
          agentId: (removed ?? added)!,
          agentName: str(payload.agentName),
          ...(added && toRemove
            ? {
                replaces: {
                  agentId: toRemove,
                  agentName: str(payload.removedAgentName),
                },
              }
            : {}),
        }
      : null;
  const view: SessionUpdateView = {
    stage: stageKey ? stageLabel(stageKey, names.stage) : null,
    stageKey,
    completes: completeKey
      ? [outputLabel(completeKey, declaredOutputs, newOutputs, wasOutputs)]
      : [],
    completeKeys: completeKey ? [completeKey] : [],
    withdraws: retireKey
      ? [outputLabel(retireKey, declaredOutputs, newOutputs, wasOutputs)]
      : [],
    withdrawKeys: retireKey ? [retireKey] : [],
    ...(retireReason ? { withdrawReason: retireReason } : {}),
    outputs,
    criteria,
    criteriaUnchanged,
    goal: str(payload.trackName),
    progress,
    roster,
  };
  const says =
    view.stage ||
    view.completes.length ||
    view.withdraws.length ||
    view.outputs.length ||
    view.criteria.length ||
    // A patch that restates every criterion still owns the criteria field:
    // said as "N unchanged", never handed back as a raw array.
    view.criteriaUnchanged ||
    view.goal ||
    view.progress !== null ||
    view.roster;
  return says ? view : null;
}
