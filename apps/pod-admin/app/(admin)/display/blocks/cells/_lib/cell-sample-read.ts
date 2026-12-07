/**
 * The SAMPLE DATA a cell version reads in Display's preview (founder, 7 Dec
 * 2026: a preview runs on sample data by default; the person's own data only
 * after the permissions card and an explicit "Run with my data"). The leaf's
 * review mode (`@synap-core/types/cell-bridge`, `review-mode.ts`) calls this
 * instead of the pod's read door, so nothing of the pod is read. PURE.
 *
 * The smallest sample set pod admin needs today: made-up records for the two
 * record reads (`entities.list`, `entities.get`), with a long name and a
 * missing value to test the drawing. The synap-app sample world
 * (`packages/headless/src/sample-world`) holds a whole pod's worth, but pod
 * admin cannot import synap-app; moving it to `@synap-core/types` is a later
 * slice. Any other read FAILS with its reason (never an empty answer, which a
 * cell would draw as "nothing here"): the person runs it with their own data
 * to see it.
 */
import type {
  CellBridgeParamValue,
  CellBridgeReadOp,
  CellFrameSampleRead,
} from "@synap-core/types/cell-bridge";

/** What a read the sample set does not hold answers (the frame shows it). */
export function sampleMissMessage(op: string): string {
  return `The sample data has nothing for "${op}". Run it with your data to see it.`;
}

const SAMPLE_SPACE = "00000000-0000-4000-8000-0000000005a1";
const MINUTE_MS = 60_000;

interface SampleThing {
  id: string;
  title: string;
  preview: string | null;
  properties: Record<string, unknown>;
  minutesAgo: number;
}

/** Four made-up records: a plain one, a long name, a sparse one, a recent one. */
export const SAMPLE_THINGS: readonly SampleThing[] = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    title: "Northwind Traders",
    preview: "Renewal call planned for next week.",
    properties: { status: "active" },
    minutesAgo: 2 * 24 * 60,
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    title:
      "A very long record name that has to wrap on two lines to test the drawing",
    preview: null,
    properties: { status: "new" },
    minutesAgo: 9 * 24 * 60,
  },
  {
    id: "00000000-0000-4000-8000-000000000003",
    title: "Lumen",
    preview: null,
    properties: {},
    minutesAgo: 150 * 24 * 60,
  },
  {
    id: "00000000-0000-4000-8000-000000000004",
    title: "Okapi Studio",
    preview: "Signed in the morning.",
    properties: { status: "done" },
    minutesAgo: 30,
  },
];

function entityRow(t: SampleThing, kind: string, now: number) {
  const at = new Date(now - t.minutesAgo * MINUTE_MS).toISOString();
  return {
    id: t.id,
    workspaceId: SAMPLE_SPACE,
    type: kind,
    profileId: null,
    title: t.title,
    preview: t.preview,
    documentId: null,
    properties: { ...t.properties },
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
  };
}

function str(v: CellBridgeParamValue | undefined): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

function int(v: CellBridgeParamValue | undefined, fallback: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : fallback;
}

/**
 * The sample answer of one read: the shape the pod's own procedure returns
 * for it (`entities.list`: `items`, `entities`, `total`, `hasMore`,
 * `pagination`; `entities.get`: `{ entity }`). Throws for any other read.
 */
export function sampleAnswer(
  op: CellBridgeReadOp,
  params: Record<string, CellBridgeParamValue>,
  now: number = Date.now()
): unknown {
  const kind = str(params.profileSlug) ?? "note";
  switch (op) {
    case "entities.list": {
      const offset = int(params.offset, 0);
      const limit = int(params.limit, 50);
      const rows = SAMPLE_THINGS.map((t) => entityRow(t, kind, now));
      const page = rows.slice(offset, offset + limit);
      const hasMore = offset + limit < rows.length;
      return {
        items: page,
        entities: page,
        total: rows.length,
        hasMore,
        pagination: { hasMore, total: rows.length, limit, offset },
      };
    }
    case "entities.get": {
      const id = str(params.id);
      const thing = SAMPLE_THINGS.find((t) => t.id === id);
      if (!thing) throw new Error(sampleMissMessage(`entities.get ${id}`));
      return { entity: entityRow(thing, kind, now) };
    }
    default:
      throw new Error(sampleMissMessage(op));
  }
}

/** The review mode's sample read: one stable function for every frame. */
export const SAMPLE_READ: CellFrameSampleRead = async (op, params) =>
  sampleAnswer(op, params);
