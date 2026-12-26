/**
 * The two questions of `place-double.ts`, asked of the pod: is this new project
 * the twin of a space, is this new space the twin of a project. One answer for
 * every door. Under the person's own floor: a space or a project they may not
 * read is never named. A failed read is logged and says nothing where a hint
 * must not cost the create or the list; "Approve all" is told it was not
 * checked (`placeDoublesOf` throws).
 *
 * However many are asked at once (a page of requests, a plan of sixty
 * projects), the pod is read at most four times: `compare`.
 */
import { createLogger } from "@synap-core/core";
import {
  isCompositeProposalData,
  isLikelyUUID,
  placeDoubleSentence,
  type CompositeProposalOperation,
  type PlaceDouble,
  type StoredProposalData,
} from "@synap-core/types/proposals";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { isImportGraph } from "@synap-core/types/proposals/readings";
import {
  and,
  count,
  drizzleSql,
  entities,
  eq,
  inArray,
  isNull,
  listableEntityWhere,
  placeNamesNear,
  projects,
  spaceDoubledBy,
  userVisibleWhere,
  workspaces,
  type getDb,
} from "@synap/database";
import { grantReadPredicate } from "../../access/grant-read.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { accessScopeWhere } from "../../utils/project-scope.js";

type Db = Awaited<ReturnType<typeof getDb>>;
/** The space a record is kept in or, pod-wide, filed for. */
const spaceOfRecord = drizzleSql<
  string | null
>`coalesce(${entities.homeWorkspaceId}, ${entities.workspaceId})`;
const logger = createLogger({ module: "projects/place-double" });

interface ProjectAsk {
  name: string;
  /** Its home and the spaces it uses, as asked. */
  spaceIds: ReadonlyArray<string | null | undefined>;
  /** Existing records named as its evidence. */
  evidenceIds?: readonly string[];
  /** Records the same plan makes for it, by the space they go to. */
  newRecordSpaceIds?: ReadonlyArray<string | null | undefined>;
}
type Ask = ({ kind: "project" } & ProjectAsk) | { kind: "space"; name: string };

/** One answer per question, in their order. THROWS on a failed read. */
async function compare(
  db: Db,
  userId: string,
  asks: readonly Ask[]
): Promise<Array<PlaceDouble | null>> {
  const forProjects = asks.flatMap((a) => (a.kind === "project" ? [a] : []));
  const mine = asks.some((a) => a.kind === "space")
    ? await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(
          and(
            eq(projects.userId, userId),
            eq(projects.status, "active"),
            grantReadPredicate(projects, userId)
          )
        )
    : [];
  const spaceTwin =
    forProjects.length > 0
      ? await spaceComparer(db, userId, forProjects)
      : () => null;
  return asks.map((a): PlaceDouble | null => {
    if (a.kind === "project") return spaceTwin(a);
    const twin = mine.find((p) => placeNamesNear(a.name, p.name));
    return twin
      ? { why: "doubles_project", id: twin.id, name: twin.name }
      : null;
  });
}

/** Reads once what every one of `asks` needs, then answers each from it. */
async function spaceComparer(
  db: Db,
  userId: string,
  asks: readonly ProjectAsk[]
): Promise<(ask: ProjectAsk) => PlaceDouble | null> {
  // Spaces the person reads AND the calling key may see: a space outside
  // either is not compared, so it can never be named.
  const readable = await db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(
      and(
        isNull(workspaces.archivedAt),
        userVisibleWhere(workspaces.id, userId)
      )
    );
  const granted = new Set(spacesWithinRequestGrant(readable.map((s) => s.id)));
  const spaces = readable.filter((s) => granted.has(s.id));
  // Every count below is of records this person reads.
  const theirs = and(
    isNull(entities.deletedAt),
    accessScopeWhere({
      workspaceIdColumn: entities.workspaceId,
      entityIdColumn: entities.id,
      ownerColumn: entities.userId,
      userId,
    })
  );
  const evidenceIds = [
    ...new Set(asks.flatMap((a) => a.evidenceIds ?? []).filter(isLikelyUUID)),
  ];
  const spaceOf = new Map<string, string | null>(
    evidenceIds.length > 0
      ? (
          await db
            .select({ id: entities.id, workspaceId: spaceOfRecord })
            .from(entities)
            .where(and(inArray(entities.id, evidenceIds), theirs))
        ).map((r) => [r.id, r.workspaceId] as const)
      : []
  );
  const tally = (ids: ReadonlyArray<string | null | undefined>) => {
    const n = new Map<string, number>();
    for (const id of ids) if (id) n.set(id, (n.get(id) ?? 0) + 1);
    return n;
  };
  const recordsOf = (a: ProjectAsk) =>
    tally([
      ...[...new Set(a.evidenceIds ?? [])].map((id) => spaceOf.get(id)),
      ...(a.newRecordSpaceIds ?? []),
    ]);
  // How many the person would see listed there, never how many there are: an
  // answer that moved with hidden records would tell how many are hidden.
  const sized = [
    ...new Set(asks.flatMap((a) => [...recordsOf(a).keys()])),
  ].filter((id) => granted.has(id));
  const sizes = new Map<string | null, number>(
    sized.length > 0
      ? (
          await db
            .select({ workspaceId: spaceOfRecord, n: count() })
            .from(entities)
            .where(
              and(inArray(spaceOfRecord, sized), theirs, listableEntityWhere())
            )
            .groupBy(spaceOfRecord)
        ).map((r) => [r.workspaceId, Number(r.n)] as const)
      : []
  );
  return (a) => {
    const fresh = tally(a.newRecordSpaceIds ?? []);
    const twin = spaceDoubledBy({
      name: a.name,
      usedSpaceIds: a.spaceIds.filter((id): id is string => !!id),
      recordsBySpace: recordsOf(a),
      spaces,
      sizeOf: (id) => (sizes.get(id) ?? 0) + (fresh.get(id) ?? 0),
    });
    return twin ? { why: "doubles_space", id: twin.id, name: twin.name } : null;
  };
}

/** A failed comparison is logged, and says nothing. */
async function orUnsaid<T>(work: Promise<T>, unsaid: T): Promise<T> {
  try {
    return await work;
  } catch (err) {
    logger.warn({ err }, "a new project or space was NOT compared");
    return unsaid;
  }
}

/** Is this new project the twin of a space? */
export async function projectDoublesSpace(
  db: Db,
  { userId, ...ask }: { userId: string } & ProjectAsk
): Promise<PlaceDouble | null> {
  const asks: Ask[] = [{ kind: "project", ...ask }];
  return (await orUnsaid(compare(db, userId, asks), []))[0] ?? null;
}

/** A new space with the name of one of the person's active projects. */
export async function spaceDoublesProject(
  db: Db,
  { userId, name }: { userId: string; name: string }
): Promise<PlaceDouble | null> {
  const asks: Ask[] = [{ kind: "space", name }];
  return (await orUnsaid(compare(db, userId, asks), []))[0] ?? null;
}

/** What a create door's reply carries: the fact, and its one sentence. */
export function placeDoubleReply(double: PlaceDouble | null | undefined) {
  return double
    ? { doubles: { ...double, say: placeDoubleSentence(double) } }
    : {};
}

/** The questions a plan's project and space steps ask, by step index. */
function asksOfPlan(
  operations: readonly CompositeProposalOperation[],
  workspaceId: string | null
): Array<{ step: number; ask: Ask }> {
  const spaceOfRef = new Map<string, string | null>();
  for (const op of operations)
    if (op.op === "create_entity" && op.ref)
      spaceOfRef.set(op.ref, op.targetWorkspaceId ?? workspaceId);
  return operations.flatMap((op, step): Array<{ step: number; ask: Ask }> => {
    if (op.op === "create_workspace" && typeof op.name === "string")
      return [{ step, ask: { kind: "space", name: op.name } }];
    // A step that reuses a project of this name makes nothing new.
    if (
      op.op !== "create_project" ||
      op.existingProjectId ||
      typeof op.name !== "string"
    )
      return [];
    return [
      {
        step,
        ask: {
          kind: "project",
          name: op.name,
          spaceIds: [workspaceId],
          evidenceIds: texts(op.evidenceEntityIds),
          newRecordSpaceIds: texts(op.evidenceRefs).map((ref) =>
            spaceOfRef.get(ref)
          ),
        },
      },
    ];
  });
}

function texts(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((id): id is string => typeof id === "string")
    : [];
}

/** What the plan's project and space steps are twins of, by step index. */
export async function doublesInPlan(
  db: Db,
  input: {
    userId: string;
    workspaceId: string | null;
    operations: readonly CompositeProposalOperation[];
  }
): Promise<Map<number, PlaceDouble>> {
  const asks = asksOfPlan(input.operations, input.workspaceId);
  const found = await orUnsaid(
    compare(
      db,
      input.userId,
      asks.map((a) => a.ask)
    ),
    []
  );
  return new Map(
    asks.flatMap(({ step }, i) => {
      const double = found[i];
      return double ? [[step, double] as const] : [];
    })
  );
}

interface WaitingRequest {
  status: string;
  targetType: string;
  proposalType: string;
  workspaceId: string | null;
  data: unknown;
}

/** What a request asks, with the new thing's name when it makes several. */
function asksOfRequest(
  row: WaitingRequest
): Array<{ ask: Ask; newName?: string }> {
  // An import's review steps through each project it makes.
  if (!isProposalUndecided(row.status) || isImportGraph(row)) return [];
  if (isCompositeProposalData(row.data as StoredProposalData | null)) {
    const { operations } = row.data as {
      operations: CompositeProposalOperation[];
    };
    return asksOfPlan(operations, row.workspaceId).map(({ ask }) => ({
      ask,
      newName: ask.name,
    }));
  }
  const asked = (row.data as { data?: Record<string, unknown> } | null)?.data;
  const verb = row.proposalType.slice(row.proposalType.lastIndexOf(".") + 1);
  if (verb !== "create" || typeof asked?.name !== "string") return [];
  if (row.targetType === "project")
    return [
      {
        ask: {
          kind: "project",
          name: asked.name,
          spaceIds: [
            typeof asked.homeWorkspaceId === "string"
              ? asked.homeWorkspaceId
              : row.workspaceId,
            ...texts(asked.usedWorkspaceIds),
          ],
          evidenceIds: texts(asked.evidenceEntityIds),
        },
      },
    ];
  // A template keeps its own name.
  return row.targetType === "workspace" && !asked.packageSlug
    ? [{ ask: { kind: "space", name: asked.name } }]
    : [];
}

async function doublesOfRequests(
  db: Db,
  rows: readonly WaitingRequest[],
  userId: string
): Promise<PlaceDouble[][]> {
  const asked = rows.map(asksOfRequest);
  const found = await compare(
    db,
    userId,
    asked.flatMap((a) => a.map((x) => x.ask))
  );
  let next = 0;
  return asked.map((a) =>
    a.flatMap(({ newName }) => {
      const double = found[next++];
      return double ? [{ ...double, ...(newName ? { newName } : {}) }] : [];
    })
  );
}

/**
 * What the requests of a page are twins of, FOR THIS PERSON: asked again with
 * their rights each time one looks, because the request itself says nothing
 * (`PlaceDouble`). Nobody learns of a space or a project they may not see.
 * One list per row, in their order; a failed read says nothing.
 */
export function placeDoublesOfPage(
  db: Db,
  rows: readonly WaitingRequest[],
  userId: string
): Promise<PlaceDouble[][]> {
  return orUnsaid(
    doublesOfRequests(db, rows, userId),
    rows.map(() => [])
  );
}

/**
 * The same for the one request a person approves without opening it. THROWS on
 * a failed read: "not checked" is not "no twin".
 */
export async function placeDoublesOf(
  db: Db,
  row: WaitingRequest,
  userId: string
): Promise<PlaceDouble[]> {
  return (await doublesOfRequests(db, [row], userId))[0]!;
}
