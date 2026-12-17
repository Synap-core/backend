/**
 * Pod health (`/health`, pod health W3 lane C): the pure state of each region
 * of the page, so a test pins every one. The page and its views only read it.
 *
 *   header    "Analyze with AI" from `podHealth.analysis` (lane A): the
 *             viewer's live run first ("Analyzing… · Open run"), then a
 *             pending pack ("Review the pack"), then the button itself; no
 *             playbook on this pod = no button (OMIT). A failed read is said,
 *             never a button drawn from half an answer.
 *   run       what the one run door (`playbooks.run`) answered, as the page
 *             tells the person.
 *   sections  where the bundle's `health-section` cell is drawn from
 *             (`bundleCellPlacement`): a failed or absent placement says why,
 *             in the cell's place. Neither is ever "all good".
 *   machine   the pod's machine (`podHealth.get`), the Machine section.
 */
import type { BundleCellPlacement } from "../../../_lib/bundle-cell/placement";
import type { DrawFailure } from "../../../_lib/object/content/draw-failure";
import { openIn } from "../../../../lib/open-in";
import { parsePodHealth, type PodHealthView } from "./health-model";

// ─── Header: "Analyze with AI" ───────────────────────────────────────────────

/** The cell of Synap's renderer bundle that draws the health sections. */
export const HEALTH_SECTION_CELL = "health-section";

/**
 * The scopes the "Analyze pod health" playbook declares for its `scope`
 * param (a `choice`: "whole pod", "work", "reactions"). The value is the
 * playbook's; the words are this page's.
 */
export const ANALYZE_SCOPES = [
  { value: "whole pod", label: "analyze.scope.whole" },
  { value: "work", label: "analyze.scope.work" },
  { value: "reactions", label: "analyze.scope.reactions" },
] as const;
export type AnalyzeScope = (typeof ANALYZE_SCOPES)[number]["value"];

/** What `podHealth.analysis` answered, read without trusting its shape. */
export interface AnalysisRead {
  playbookId: string | null;
  live: { sessionId: string } | null;
  pack: { proposalId: string } | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;

/**
 * The door's answer → what the header needs, or null when it is not the
 * door's shape (each of the three keys present: an object or null).
 */
export function parseAnalysis(data: unknown): AnalysisRead | null {
  if (!isRecord(data)) return null;
  if (!("playbook" in data && "live" in data && "pack" in data)) return null;
  // Each key: null, or an object carrying its id. Anything else is not the
  // door's answer.
  const idOf = (v: unknown, key: string): string | null | undefined => {
    if (v === null) return null;
    return isRecord(v) ? (str(v[key]) ?? undefined) : undefined;
  };
  const playbookId = idOf(data.playbook, "id");
  const sessionId = idOf(data.live, "sessionId");
  const proposalId = idOf(data.pack, "proposalId");
  if (
    playbookId === undefined ||
    sessionId === undefined ||
    proposalId === undefined
  ) {
    return null;
  }
  return {
    playbookId,
    live: sessionId === null ? null : { sessionId },
    pack: proposalId === null ? null : { proposalId },
  };
}

export type AnalyzeHeaderState =
  /** This pod has no "Analyze pod health" and no pack waits: no button. */
  | { kind: "omit" }
  /** The read is in flight: a quiet placeholder, never a button. */
  | { kind: "reading" }
  /** The read failed (or answered a shape this page cannot read): Retry. */
  | { kind: "failed" }
  /** The viewer's run is live: "Analyzing… · Open run", not filled. */
  | { kind: "live"; runHref: string }
  /**
   * A pack waits for review: the filled button opens it; "Analyze again" is
   * in ⋯ when the playbook is on this pod.
   */
  | { kind: "pack"; packHref: string; playbookId: string | null }
  /** The filled "Analyze with AI", with its scopes in ⋯. */
  | { kind: "ready"; playbookId: string };

/** A session's page, on the web (pod admin hosts it). */
export const runHref = (sessionId: string): string =>
  openIn({ kind: "object", objectKind: "session", id: sessionId }).href;

/** A request's page (`/proposal/<id>`, the generic request card for now). */
export const proposalHref = (proposalId: string): string =>
  openIn({ kind: "object", objectKind: "proposal", id: proposalId }).href;

/**
 * The header's state, from the `podHealth.analysis` read. The live run wins:
 * the run door's `already_running` holds only a run with a subject, and
 * Analyze has none, so this read is what stops a second press (brief R4).
 */
export function analyzeHeaderState(read: {
  isLoading: boolean;
  isError: boolean;
  data: unknown;
}): AnalyzeHeaderState {
  if (read.isError) return { kind: "failed" };
  if (read.isLoading) return { kind: "reading" };
  const a = parseAnalysis(read.data);
  if (!a) return { kind: "failed" };
  if (a.live) return { kind: "live", runHref: runHref(a.live.sessionId) };
  if (a.pack) {
    return {
      kind: "pack",
      packHref: proposalHref(a.pack.proposalId),
      playbookId: a.playbookId,
    };
  }
  if (!a.playbookId) return { kind: "omit" };
  return { kind: "ready", playbookId: a.playbookId };
}

/**
 * How often the analysis read refreshes: every minute while a run is live,
 * and only then. A run's end has no push to pod admin, so this is the one
 * justified poll of the page; with no live run nothing polls.
 */
export const ANALYSIS_LIVE_POLL_MS = 60_000;
export function analysisPollMs(data: unknown): number | false {
  return parseAnalysis(data)?.live ? ANALYSIS_LIVE_POLL_MS : false;
}

// ─── The run door's answer ───────────────────────────────────────────────────

export type RunOutcome =
  /** A run started, or one was already live: open it. */
  | { kind: "opened"; href: string }
  /** Nothing ran: it waits on skills that are not enabled yet. */
  | { kind: "blocked"; skills: string[]; detail: string | null }
  /** The run is a request someone reviews. */
  | { kind: "proposed"; href: string | null }
  /** The run is the person's draft, until they accept it. */
  | { kind: "draft"; href: string | null }
  /** It did not start (skipped, or an answer this page cannot read). */
  | { kind: "notStarted"; detail: string | null }
  /** The door failed. */
  | { kind: "failed"; detail: string | null };

const sessionIdOf = (answer: Record<string, unknown>): string | null =>
  isRecord(answer.session) ? str(answer.session.id) : null;

/** What `playbooks.run` answered → what the page tells the person. */
export function runOutcome(answer: unknown): RunOutcome {
  if (!isRecord(answer)) return { kind: "notStarted", detail: null };
  const message = str(answer.message);
  const sessionId = sessionIdOf(answer);
  switch (answer.status) {
    case "running":
    case "already_running":
      return sessionId
        ? { kind: "opened", href: runHref(sessionId) }
        : { kind: "notStarted", detail: message };
    case "blocked": {
      const skills = Array.isArray(answer.unenabledSkills)
        ? answer.unenabledSkills
            .map((s) => (isRecord(s) ? str(s.name) : null))
            .filter((s): s is string => s !== null)
        : [];
      return { kind: "blocked", skills, detail: message };
    }
    case "proposed": {
      const id = str(answer.proposalId);
      return { kind: "proposed", href: id ? proposalHref(id) : null };
    }
    case "draft":
      return { kind: "draft", href: sessionId ? runHref(sessionId) : null };
    default:
      return { kind: "notStarted", detail: message };
  }
}

/**
 * The door threw. A person's run of a playbook whose skills are not enabled
 * is refused as PRECONDITION_FAILED (an agent's is answered `blocked`): the
 * same fact, said the same way. Its message is a detail, never the headline.
 */
export function runFailure(error: unknown): RunOutcome {
  const data = isRecord(error) && isRecord(error.data) ? error.data : null;
  const detail = isRecord(error) ? str(error.message) : null;
  if (data?.code === "PRECONDITION_FAILED") {
    return { kind: "blocked", skills: [], detail };
  }
  return { kind: "failed", detail };
}

// ─── Sections: the bundle's health-section cell ──────────────────────────────

export type SectionsRegion =
  | { kind: "loading" }
  | { kind: "failed"; failure: DrawFailure }
  /**
   * No bundle on this pod, or a bundle that does not draw health yet: said
   * in the cell's place, with a door to the renderers when there are none.
   */
  | {
      kind: "absent";
      message: "sections.noBundle" | "sections.noCell";
      rendererDoor: boolean;
    }
  | { kind: "cell"; cellKey: string };

/** The cell's placement → what the sections region draws. Never "all good". */
export function sectionsRegion(placement: BundleCellPlacement): SectionsRegion {
  switch (placement.state) {
    case "loading":
      return { kind: "loading" };
    case "failed":
      return { kind: "failed", failure: placement.failure };
    case "absent":
      return placement.reason === "no-bundle"
        ? { kind: "absent", message: "sections.noBundle", rendererDoor: true }
        : { kind: "absent", message: "sections.noCell", rendererDoor: false };
    case "cell":
      return { kind: "cell", cellKey: placement.cellKey };
  }
}

// ─── Machine ─────────────────────────────────────────────────────────────────

export type MachineState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | { kind: "unreadable"; onRetry: () => void }
  | { kind: "ready"; view: PodHealthView };

/** The `podHealth.get` read → the Machine section's state. */
export function machineState(
  read: { isLoading: boolean; isError: boolean; data: unknown },
  onRetry: () => void
): MachineState {
  if (read.isLoading) return { kind: "loading" };
  if (read.isError || !read.data) return { kind: "failed", onRetry };
  const view = parsePodHealth(read.data);
  return view ? { kind: "ready", view } : { kind: "unreadable", onRetry };
}
