/**
 * A capture (`entity/import.graph` filed with `graphSource: "capture"`), read
 * as what it saves: the records it creates, grouped by kind, and a title that
 * says so ("Save 3 decisions"). Pure.
 *
 * WHY. An agent saving what it learned is the core flow (plan 3.2, 29 Nov
 * 2026), and one capture had three titles: "Import" on the review page,
 * `Import "<summary>"` in Review, the summary cut at 80 characters on the
 * phone. None said what approving keeps.
 *
 * SOURCES. The pod's graph projection (`review.graph`, `buildProposalGraph`)
 * and the row's `graphSource`; never the raw operations. No projection (a row
 * arriving by socket) is no capture reading: the generic one stands. The same
 * type filed by "propose app from playbook" (`graphSource: "playbook_app"`)
 * is not a capture and keeps its own title. A graph that carries more than
 * records and their links (a plan, skills, rules, views…) is not read as a
 * capture either: "Save 3 decisions" would hide the rest.
 *
 * TITLE. The agent's own summary when it names what is saved (it quotes the
 * title of a record it creates); else one record by its kind and name
 * (`Save Decision "X"`), one kind counted ("Save 3 decisions"), two kinds
 * counted ("Save 3 decisions and 2 notes"), more as items ("Save 6 items").
 * Verb and nouns come from the vocabulary door; the sentences from the
 * proposals catalog.
 */

import {
  buildObjectActionTitle,
  nounParams,
  resolveActionLabel,
  resolveRecordNoun,
} from "../../vocabulary/index.js";
import { proposalsT } from "../copy.js";

/** The `graphSource` a capture files its graph with (`submitCaptureGraph`). */
export const CAPTURE_GRAPH_SOURCE = "capture";

/** The verb a capture is said with (`save` in the vocabulary door). */
const SAVE = "save";

export interface CaptureGroup {
  /** The records' kind (profile slug). */
  kind: string;
  /** Each record's title, in the graph's order. */
  names: string[];
}

export interface CaptureView {
  /** The records it creates, one group per kind, largest first. */
  groups: CaptureGroup[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** The graph keys a records capture carries; any other non-empty part is more. */
const RECORD_PARTS: ReadonlySet<string> = new Set(["entities", "relations"]);

/** Was this graph filed by a capture (`graphSource`), on the payload or the envelope? */
export function isCaptureGraph(payload: unknown, data: unknown): boolean {
  return [payload, data].some(
    (v) => isObj(v) && v.graphSource === CAPTURE_GRAPH_SOURCE
  );
}

/**
 * The capture reading, or null when the row is not a capture of records the
 * pod projected (the generic reading then stands).
 */
export function captureView(
  row: { review?: unknown; data?: unknown },
  payload: unknown
): CaptureView | null {
  if (!isCaptureGraph(payload, row.data)) return null;
  const graph = isObj(row.review) ? row.review.graph : undefined;
  if (!isObj(graph) || !Array.isArray(graph.entities)) return null;
  if (graph.isPlan === true) return null;
  for (const [key, value] of Object.entries(graph)) {
    if (!RECORD_PARTS.has(key) && Array.isArray(value) && value.length > 0) {
      return null;
    }
  }
  const byKind = new Map<string, string[]>();
  for (const entity of graph.entities) {
    // A record the graph only links to already exists: it is not saved.
    if (!isObj(entity) || str(entity.existingEntityId)) continue;
    const kind = str(entity.profileSlug);
    const name = str(entity.title);
    if (!kind) continue;
    // A record with no title still counts; it is never quoted by name.
    byKind.set(kind, [...(byKind.get(kind) ?? []), name ?? ""]);
  }
  if (byKind.size === 0) return null;
  const groups = [...byKind]
    .map(([kind, names]) => ({ kind, names }))
    .sort((a, b) => b.names.length - a.names.length);
  return { groups };
}

/** Does the agent's summary name what is saved (it quotes one record's title)? */
function summaryNamesThem(summary: string, view: CaptureView): boolean {
  const said = summary.toLowerCase();
  return view.groups.some((g) =>
    g.names.some(
      (name) => name.length >= 3 && said.includes(name.toLowerCase())
    )
  );
}

/**
 * What approving a capture does, in words: `heading` the sentence, `title`
 * the header's words beside the kind's glyph (the kind said once).
 *
 * A fixed point over its own words: the pod's display door titles a capture
 * with this heading and serves it as the request's summary, which a client
 * hands back here. A summary that IS this heading is not the agent's: the
 * reading stands, with its own `title` (`Save "X"`, the kind said once),
 * never the heading repeated as the title.
 */
export function captureTitle(
  view: CaptureView,
  summary: string | null | undefined
): { heading: string; title: string } {
  const own = derivedCaptureTitle(view);
  const said = str(summary);
  if (said && said !== own.heading && summaryNamesThem(said, view)) {
    return { heading: said, title: said };
  }
  return own;
}

/** The capture's title from its records alone. */
function derivedCaptureTitle(view: CaptureView): {
  heading: string;
  title: string;
} {
  const t = proposalsT();
  const verb = resolveActionLabel(SAVE, "imperative");
  const [first, second] = view.groups;
  const total = view.groups.reduce((n, g) => n + g.names.length, 0);
  if (view.groups.length === 1 && total === 1 && first!.names[0]) {
    const name = first!.names[0];
    return {
      heading: buildObjectActionTitle({
        action: SAVE,
        objectKind: first!.kind,
        ofRecord: true,
        objectName: name,
      }),
      title: buildObjectActionTitle({ action: SAVE, objectName: name }),
    };
  }
  // The whole noun bundle (`obj`, `objs`, and the French grammar a catalog
  // with `{obj}` may use: `Obj`, `objG`, `objV`), never a hand-picked part.
  const nouns = (kind: string) => nounParams(resolveRecordNoun(kind));
  const count = (g: CaptureGroup) =>
    t("proposals.reading.capture.count", {
      n: g.names.length,
      ...nouns(g.kind),
    });
  const heading =
    view.groups.length === 1
      ? t("proposals.reading.capture.oneKind", {
          verb,
          n: first!.names.length,
          ...nouns(first!.kind),
        })
      : view.groups.length === 2
        ? t("proposals.reading.capture.twoKinds", {
            verb,
            first: count(first!),
            second: count(second!),
          })
        : t("proposals.reading.capture.items", { verb, n: total });
  return { heading, title: heading };
}
