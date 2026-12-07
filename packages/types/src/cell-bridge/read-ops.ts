/**
 * The READ operations a framed page may ask its host for, and the params each
 * one may carry. The hard ceiling: a host never answers an op outside this
 * table, and never forwards a param outside the op's own list.
 *
 * Ported from the desktop's `VIEW_FRAME_QUERY_OPS` (synap-app
 * `packages/web/src/cell-runtime/ViewFrame.tsx`) and its param whitelist
 * (`INTENT_READS`, browser `cells/createViewFrameHandlers.ts`), plus
 * `documents.get` for a document's content and `flow.of` for a kind's flow.
 * This is the ONE table: both
 * desktop hosts import it instead of keeping their own list.
 *
 * The LENS is never a param: `workspaceId` and `projectId` are in no list, so
 * a page cannot choose which space it reads. The host stamps its own lens
 * after picking (`pickBridgeParams` drops anything else). `trackId` is a
 * param: it only narrows, and the pod floors every read anyway.
 */

/** Op → the frame params it may carry (names as the frame sends them). */
export const CELL_BRIDGE_READ_OPS = {
  "entities.list": [
    "profileSlug",
    "facetSlug",
    "includeDescendants",
    "limit",
    "offset",
  ],
  "entities.get": ["id"],
  "views.list": ["type", "profileSlug", "limit", "offset"],
  "profiles.list": ["creatableOnly"],
  "lifecycle.board": [
    "profileSlug",
    "trackId",
    "windowDays",
    "firstN",
    "column",
    "cursor",
    "limit",
    "workedBy",
  ],
  // A kind's or role's FLOW (`flow.of`, `services/lifecycle/flow-read.ts`):
  // its states in declared order, the playbook stage that owns each, the
  // things in each. What a board drawn from a playbook reads. Bounded like
  // the board: `firstN` cards per state (at most 50), `windowDays` of done
  // and lost; `properties` also carries each card's properties.
  // `profileSlugs` (frame contract 8): several kinds in ONE read, answered
  // per kind (`CellBridgeBatchAnswer`), instead of one read per kind.
  "flow.of": [
    "profileSlug",
    "profileSlugs",
    "trackId",
    "windowDays",
    "firstN",
    "properties",
  ],
  "lifecycle.throughput": ["profileSlug", "trackId", "bucket", "count"],
  "attention.needsYou": ["profileSlug", "profileSlugs", "trackId", "limit"],
  "attention.count": ["profileSlug", "trackId"],
  "sessions.list": ["profileSlug", "entityId", "status", "kind", "limit"],
  "lifecycle.home": [],
  "lifecycle.moving": ["limit"],
  "documents.get": ["documentId", "format"],
  // A lens page, WHOLE (`signals.list({ lens: "page" })`, the read every lens
  // host makes): a space package's overview. The page may only bound
  // Happened (`since`, an ISO instant); the host stamps the space and project.
  "lens.page": ["since"],
  // One object by id, read by the procedure its own page reads:
  // `focusSessions.getLean`, `playbooks.process`, `playbooks.scorecard`,
  // `projects.get` with its pillars (`projectPillarsAnswer`).
  // `playbookIds` (frame contract 8): several processes in one read.
  "sessions.get": ["id"],
  "playbook.process": ["playbookId", "playbookIds"],
  "playbook.scorecard": ["playbookId"],
  // `id`, not `projectId`: naming one project is not a lens; the pod floors it.
  "project.pillars": ["id"],
  // What a view adapter reads to draw (renderer bundles, decision c91d26dc):
  // a view's definition and its rows (`views.get`, `views.execute`, the
  // stored query only: no ephemeral filters; one PAGE of it with `limit` and
  // `offset`, so a frame reads past the first 100 rows), a kind (`profiles.get`, by
  // slug or id), its fields (`propertyDefs.list`: with a profileId the host
  // asks `profileIds: [profileId]`, without one every field of its own
  // space) and its declared
  // lifecycle (`lifecycle.get`, in the host's space).
  "views.get": ["id"],
  "views.execute": ["id", "limit", "offset"],
  // `fill`: how many of the kind's things carry each field, the tiebreaker a
  // table's derived columns read (`useDerivedKindColumns`); opt-in, a boolean.
  "profiles.get": ["identifier", "fill"],
  "propertyDefs.list": ["profileId"],
  "lifecycle.get": ["profileSlug"],
  // An entity's graph neighbours — semantic relations + structural property links
  // (the same data `relations.getConnections` returns, without channels/sessions).
  // Params: id (entity uuid), direction (source|target|both), type (relation type filter),
  // limit, offset. The host stamps its workspace lens.
  "graph.of": ["id", "direction", "type", "limit", "offset"],
  // What a space RUNS, for a page that draws its machinery (the live
  // machinery page, decision d2389fad): its automations with their run
  // counts (`automations.list`, answered through `automationsListAnswer`:
  // no flow definition, no trigger settings beyond the event or schedule),
  // one automation's recent runs (`automations.listRuns`, through
  // `automationRunsAnswer`: no payload, no snapshot), the playbooks usable in
  // the space (`playbooks.listAllPage` narrowed to it, through
  // `playbooksListAnswer`), and the surfaces one object carries
  // (`surfaces.forObject`, through `surfacesOfAnswer`: no address).
  "automations.list": ["status", "limit", "offset"],
  "automations.runs": ["automationId", "limit"],
  "playbooks.list": ["status", "limit", "cursor"],
  "surfaces.of": ["kind", "id"],
  // What a space CONNECTS to, for the outside layer of a space map (plan
  // d6587451): its declared data sources (the spaces it reads a domain
  // from, `settings.defaultSources` / `sourceRoles`), the projects that run
  // through it, and its outbound webhooks without their address
  // (`connectionsListAnswer`); and the capabilities usable in it, the
  // integrations with their connected state and the standalone skills
  // (`capabilities.registry.sections`, through `capabilitiesListAnswer`).
  "connections.list": [],
  "capabilities.list": ["limit"],
  // A space's HEALTH (frame contract 10): the space design rules as findings,
  // the one judgement `synap_diagnose` (workspace mode) and orient read
  // (`readSpaceHealth`, `services/space-contract`). A map draws the server's
  // findings instead of judging the space a second way. Lean
  // (`spaceHealthAnswer`); a failed read is an error, never "no issues".
  "space.health": [],
  // What the pod FORECASTS (frame contract 14): each measured trend the pod
  // fits (today its disks: used space, growth a day, days until full), with
  // the history the fit read. The ONE forecast the pod-health tick alerts on
  // (`diskForecast`, `services/pod-health`) and the owner's disk card quotes:
  // a cell draws it, never fits a second one. Pod-wide (no space); a pod
  // admin's read only. Lean (`podForecastsAnswer`); a failed read is an
  // error, never "nothing to forecast".
  "pod.forecasts": [],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type CellBridgeReadOp = keyof typeof CELL_BRIDGE_READ_OPS;

/** Every allowed read op, in table order. */
export const CELL_BRIDGE_READ_OP_NAMES = Object.freeze(
  Object.keys(CELL_BRIDGE_READ_OPS)
) as readonly CellBridgeReadOp[];

/** True only for an op in the table (own keys only: `toString` is not one). */
export function isCellBridgeReadOp(op: unknown): op is CellBridgeReadOp {
  return (
    typeof op === "string" &&
    Object.prototype.hasOwnProperty.call(CELL_BRIDGE_READ_OPS, op)
  );
}

/**
 * Ops that read ONE space's own page. A host with no space to stamp (a
 * personal or pod-wide page) refuses them: unstamped, the pod would answer
 * for every space, drawn in a frame that claims to be one space's.
 */
export const CELL_BRIDGE_SPACE_READ_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>(["lens.page", "connections.list", "space.health"]);

/**
 * Ops a cell on a PROJECT reads once per space of the project (the host names
 * the project as its lens, `projectId` beside `workspaceId`): what one space
 * holds, runs or connects to. The pod runs each in every space the project
 * uses that the caller can read (never more: a scoped key stays in its grant)
 * and answers a {@link CellBridgeProjectAnswer}. Every other op reads in the
 * host's `workspaceId` lens, project or not.
 *
 * Not here: `profiles.list` (kinds are pod-wide or a space's own, read once),
 * `lens.page` (one space's page by definition), and the reads of one object
 * by its id (`entities.get`, `views.get`...), which the pod floors as is.
 * `playbook.process` is one of those: it reads the playbook by its id, the
 * caller's whole floor, and each part of it in the space that HOLDS the
 * playbook (never the host's lens), so on a project it already reads a
 * playbook of any space the caller reads, once.
 * `automations.runs` and `surfaces.of` are here because their procedures
 * narrow to the space: a space where the object is not answers nothing for
 * it (left out of `spaces`, never "unavailable").
 */
export const CELL_BRIDGE_PROJECT_SPACE_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "entities.list",
    "views.list",
    "flow.of",
    // What waits on the person, per space (frame contract 8): a kind's
    // needs-you in every space of the project, as its flow is.
    "attention.needsYou",
    "automations.list",
    "automations.runs",
    "playbooks.list",
    "surfaces.of",
    "connections.list",
    "capabilities.list",
    "space.health",
  ]);

/** The most spaces one project read runs in; the rest are counted in `omitted`. */
export const CELL_BRIDGE_PROJECT_MAX_SPACES = 20;

/**
 * How an op answers under the host's PROJECT FILTER (frame contract 15,
 * `projectFilter` beside `workspaceId`; founder, 7 Dec 2026): "this space,
 * only what is filed in this project". Distinct from the project LENS above
 * (`projectId`, which runs an op in every space of a project).
 *
 *   - `filters`: the op's answer is a set of the space's records and the pod
 *     narrows it to the project INSIDE the space (the intersection of the
 *     space and the project, never the project across spaces).
 *   - `unaffected`: not a set of the space's records (one object by its id,
 *     the vocabulary, or what the space runs): the project does not apply and
 *     the answer is the one a read without the filter gives.
 *   - `refused`: a set of records the pod cannot yet prove it narrows to the
 *     intersection: the door answers 400 `FRAME_PROJECT_FILTER_UNSUPPORTED`,
 *     never the whole space dressed as the project's.
 *
 * One entry per op (`Record<CellBridgeReadOp, …>`): a new op does not build
 * until it is classified.
 */
export type CellBridgeProjectFilterMode = "filters" | "unaffected" | "refused";

export const CELL_BRIDGE_PROJECT_FILTER_OPS: Readonly<
  Record<CellBridgeReadOp, CellBridgeProjectFilterMode>
> = {
  "entities.list": "filters",
  // A KIND's board; a ROLE's board reads the project across spaces
  // (`roleVisibilityConditions` drops the space lens), so the door refuses it.
  "lifecycle.board": "filters",
  "entities.get": "unaffected",
  "profiles.list": "unaffected",
  "documents.get": "unaffected",
  "sessions.get": "unaffected",
  "playbook.process": "unaffected",
  "playbook.scorecard": "unaffected",
  "project.pillars": "unaffected",
  "views.get": "unaffected",
  "profiles.get": "unaffected",
  "propertyDefs.list": "unaffected",
  "lifecycle.get": "unaffected",
  "graph.of": "unaffected",
  "automations.list": "unaffected",
  "automations.runs": "unaffected",
  "playbooks.list": "unaffected",
  "surfaces.of": "unaffected",
  "connections.list": "unaffected",
  "capabilities.list": "unaffected",
  "space.health": "unaffected",
  "pod.forecasts": "unaffected",
  // Not proven to intersect: `flow.of` also counts the space's open runs per
  // flow, `attention.*` / `sessions.list` / `lifecycle.home|moving` / `lens.page`
  // fold halves some of which follow no project, `views.*` run a stored query.
  "views.list": "refused",
  "views.execute": "refused",
  "flow.of": "refused",
  "lifecycle.throughput": "refused",
  "attention.needsYou": "refused",
  "attention.count": "refused",
  "sessions.list": "refused",
  "lifecycle.home": "refused",
  "lifecycle.moving": "refused",
  "lens.page": "refused",
};

/**
 * One space's part of a project read: the op's own one-space answer, or the
 * reason that space could not be read. A failed space is said, never folded
 * into an empty answer. `name` is the space's name (frame contract 8), read
 * once per project read on the viewer's floor; null when it could not be
 * named.
 */
export type CellBridgeProjectSpaceAnswer =
  | { workspaceId: string; name: string | null; status: "ok"; answer: unknown }
  | {
      workspaceId: string;
      name: string | null;
      status: "unavailable";
      error: string;
    };

/**
 * The answer to a {@link CELL_BRIDGE_PROJECT_SPACE_OPS} op read on a project:
 * one entry per space the caller can read, in the project's order (its home
 * space first, then the spaces it uses, oldest first). A space the caller
 * cannot read is not listed. `omitted` counts readable spaces past
 * {@link CELL_BRIDGE_PROJECT_MAX_SPACES}, not read.
 */
export interface CellBridgeProjectAnswer {
  projectId: string;
  spaces: CellBridgeProjectSpaceAnswer[];
  omitted: number;
}

/** Why a host refuses `op` under this lens, or null when it may answer. */
export function cellBridgeReadRefusal(
  op: CellBridgeReadOp,
  lens: { workspaceId: string | null }
): string | null {
  if (!CELL_BRIDGE_SPACE_READ_OPS.has(op) || lens.workspaceId) return null;
  return `"${op}" reads one space, and this page is not in a space`;
}

/**
 * The `project.pillars` answer: the three pillar fields of a `projects.get`
 * read made with `include: ["pillars"]` (`mainGoal`, `pillars`, `rootHealth`;
 * a part that failed is `{ status: "unavailable" }`). An ALLOWLIST: the
 * project row itself is not part of this op. Every host answers through it.
 * An answer without the three fields was not a pillars read: it throws, so the
 * page gets an error, never an empty project.
 */
export function projectPillarsAnswer(answer: unknown): {
  mainGoal: unknown;
  pillars: unknown;
  rootHealth: unknown;
} {
  const read = answer as Record<string, unknown> | null;
  if (
    !read ||
    typeof read !== "object" ||
    !("mainGoal" in read) ||
    !("pillars" in read) ||
    !("rootHealth" in read)
  ) {
    throw new Error("The project's pillars could not be read.");
  }
  return {
    mainGoal: read.mainGoal,
    pillars: read.pillars,
    rootHealth: read.rootHealth,
  };
}

// ── What a space runs: lean answers (the machinery reads) ───────────────────
// Each is an ALLOWLIST over the row its procedure returns, like
// `projectPillarsAnswer`: a column added to the table later reaches no frame
// until it is named here. An answer without its list was not that read: it
// throws, so the page gets an error, never an empty space.

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
const numberOr0 = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;
const isoOrNull = (v: unknown): string | null =>
  v instanceof Date
    ? v.toISOString()
    : typeof v === "string" && v.length > 0
      ? v
      : null;
function listOf(answer: unknown, key: string, what: string): unknown[] {
  const list = recordOf(answer)[key];
  if (!Array.isArray(list)) throw new Error(`${what} could not be read.`);
  return list;
}

/**
 * When an automation fires, said without its settings: the event pattern of
 * an event trigger, the schedule of a cron trigger, nothing of a webhook's
 * (its configuration can hold the address that calls it) or a manual one.
 * An event rule may keep its pattern on the flow (`flowDefinition.triggerConfig`).
 */
export function automationTriggerSummary(
  triggerType: unknown,
  triggerConfig: unknown,
  flowDefinition: unknown
): { eventPattern?: string; expression?: string; timezone?: string } {
  const config = recordOf(triggerConfig);
  if (triggerType === "event") {
    const pattern =
      textOrNull(config.eventPattern, 200) ??
      textOrNull(
        recordOf(recordOf(flowDefinition).triggerConfig).eventPattern,
        200
      );
    return pattern ? { eventPattern: pattern } : {};
  }
  if (triggerType === "cron") {
    const expression = textOrNull(config.expression, 100);
    const timezone = textOrNull(config.timezone, 64);
    return {
      ...(expression ? { expression } : {}),
      ...(timezone ? { timezone } : {}),
    };
  }
  return {};
}

/** The playbooks an automation starts: its `playbook_run` steps. */
function playbooksRunBy(
  flowDefinition: unknown
): Array<{ playbookId: string | null; playbookName: string | null }> {
  const nodes = recordOf(flowDefinition).nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes
    .map(recordOf)
    .filter((n) => n.type === "playbook_run")
    .map((n) => {
      const data = recordOf(n.data);
      return {
        playbookId: textOrNull(data.playbookId, 64),
        playbookName: textOrNull(data.playbookName, 200),
      };
    });
}

export interface AutomationFrameRow {
  id: string;
  name: string;
  description: string | null;
  status: string | null;
  triggerType: string | null;
  trigger: ReturnType<typeof automationTriggerSummary>;
  /** How many steps its flow has (its trigger is not a step). */
  steps: number;
  runsPlaybooks: Array<{
    playbookId: string | null;
    playbookName: string | null;
  }>;
  runs: { total: number; succeeded: number; failed: number };
  lastRunAt: string | null;
  nextRunAt: string | null;
  errorMessage: string | null;
  workspaceId: string | null;
}

/** The `automations.list` answer: the space's automations, lean. */
export function automationsListAnswer(answer: unknown): {
  automations: AutomationFrameRow[];
} {
  const rows = listOf(answer, "automations", "The space's automations");
  return {
    automations: rows.map(recordOf).map((a) => {
      const nodes = recordOf(a.flowDefinition).nodes;
      return {
        id: String(a.id),
        name: textOrNull(a.name, 200) ?? "",
        description: textOrNull(a.description, 500),
        status: textOrNull(a.status, 32),
        triggerType: textOrNull(a.triggerType, 32),
        trigger: automationTriggerSummary(
          a.triggerType,
          a.triggerConfig,
          a.flowDefinition
        ),
        steps: Array.isArray(nodes) ? nodes.length : 0,
        runsPlaybooks: playbooksRunBy(a.flowDefinition),
        runs: {
          total: numberOr0(a.runCount),
          succeeded: numberOr0(a.successCount),
          failed: numberOr0(a.failureCount),
        },
        lastRunAt: isoOrNull(a.lastRunAt),
        nextRunAt: isoOrNull(a.nextRunAt),
        errorMessage: textOrNull(a.errorMessage, 280),
        workspaceId: textOrNull(a.workspaceId, 64),
      };
    }),
  };
}

/** The `automations.runs` answer: one automation's recent runs, lean. */
export function automationRunsAnswer(answer: unknown): {
  runs: Array<{
    id: string;
    status: string | null;
    startedAt: string | null;
    completedAt: string | null;
    subjectEntityId: string | null;
    triggeredBy: string | null;
    stopReason: string | null;
    errorMessage: string | null;
    stepsCompleted: number;
    stepsFailed: number;
  }>;
} {
  const rows = listOf(answer, "runs", "The automation's runs");
  return {
    runs: rows.map(recordOf).map((r) => ({
      id: String(r.id),
      status: textOrNull(r.status, 32),
      startedAt: isoOrNull(r.startedAt),
      completedAt: isoOrNull(r.completedAt),
      subjectEntityId: textOrNull(r.subjectEntityId, 64),
      triggeredBy: textOrNull(r.triggeredBy, 64),
      stopReason: textOrNull(r.stopReason, 280),
      errorMessage: textOrNull(r.errorMessage, 280),
      stepsCompleted: numberOr0(r.stepsCompleted),
      stepsFailed: numberOr0(r.stepsFailed),
    })),
  };
}

/** The `playbooks.list` answer: the playbooks usable in the space, lean. */
export function playbooksListAnswer(answer: unknown): {
  playbooks: Array<{
    id: string;
    name: string;
    description: string | null;
    status: string | null;
    scope: string | null;
    subjectProfile: string | null;
    executor: string | null;
    /** The automation that runs it as a flow, when it has one. */
    flowAutomationId: string | null;
    stages: number;
    workspaceId: string | null;
    updatedAt: string | null;
  }>;
  nextCursor: string | null;
} {
  const rows = listOf(answer, "playbooks", "The space's playbooks");
  return {
    playbooks: rows.map(recordOf).map((p) => ({
      id: String(p.id),
      name: textOrNull(p.name, 200) ?? "",
      description: textOrNull(p.description, 500),
      status: textOrNull(p.status, 32),
      scope: textOrNull(p.scope, 32),
      subjectProfile: textOrNull(p.subjectProfile, 120),
      executor: textOrNull(p.executor, 64),
      flowAutomationId: textOrNull(p.flowAutomationId, 64),
      stages: Array.isArray(p.stages) ? p.stages.length : 0,
      workspaceId: textOrNull(p.workspaceId, 64),
      updatedAt: isoOrNull(p.updatedAt),
    })),
    nextCursor: textOrNull(recordOf(answer).nextCursor, 500),
  };
}

/**
 * The `surfaces.of` answer: the surfaces one object carries, without their
 * address (a page knows no pod URL; it opens an object by kind and id) or the
 * store that answered. A store that could not be read stays listed: it is
 * not "nothing there".
 */
export function surfacesOfAnswer(answer: unknown): {
  rows: Array<{
    id: string;
    body: string | null;
    relation: string | null;
    anchor: { kind: string; id: string } | null;
    title: string;
    viewType: string | null;
    cellKey: string | null;
    slot: string | null;
    readOnly: boolean;
  }>;
  unavailable: Array<{ source: string; error: string }>;
} {
  const rows = listOf(answer, "rows", "The object's surfaces");
  const unavailable = recordOf(answer).unavailable;
  return {
    rows: rows.map(recordOf).map((s) => {
      const anchor = recordOf(s.anchor);
      return {
        id: String(s.id),
        body: textOrNull(s.body, 32),
        relation: textOrNull(s.relation, 32),
        anchor:
          typeof anchor.kind === "string" && typeof anchor.id === "string"
            ? { kind: anchor.kind, id: anchor.id }
            : null,
        title: textOrNull(s.title, 200) ?? "",
        viewType: textOrNull(s.viewType, 32),
        cellKey: textOrNull(s.cellKey, 200),
        slot: textOrNull(s.slot, 32),
        readOnly: s.readOnly === true,
      };
    }),
    unavailable: Array.isArray(unavailable)
      ? unavailable.map(recordOf).map((u) => ({
          source: textOrNull(u.source, 64) ?? "",
          error: textOrNull(u.error, 280) ?? "",
        }))
      : [],
  };
}

// ── What a space connects to: lean answers (the outside layer) ──────────────

/** One part of `connections.list` that could not be read. */
export interface ConnectionsListUnavailable {
  part: "sources" | "webhooks";
  error: string;
}

/** What `connections.list` reads, each part as it settled. */
export interface ConnectionsListParts {
  /** `workspaces.get` of the space (its settings and `usedByProjectIds`). */
  workspace: PromiseSettledResult<unknown>;
  /** `webhooks.listForWorkspace`: the space's active outbound webhooks. */
  webhooks: PromiseSettledResult<unknown>;
}

export interface ConnectionsListAnswer {
  /**
   * The space's declared data edges, one per domain (`settings.sourceRoles`
   * and `settings.defaultSources`): the role it plays for that domain and
   * the space it reads the domain from. Empty when it declares none.
   */
  sources: Array<{
    domain: string;
    role: string | null;
    sourceWorkspaceId: string | null;
    label: string | null;
  }>;
  /** The projects that run through the space (that the viewer sees). */
  usedByProjectIds: string[];
  /**
   * Its active outbound webhooks: where its events go, WITHOUT the address
   * (a frame knows no URL) or the secret.
   */
  webhooks: Array<{
    id: string;
    name: string;
    eventTypes: string[];
    active: boolean;
    lastTriggeredAt: string | null;
  }>;
  /** A part that could not be read: listed, never an empty list. */
  unavailable: ConnectionsListUnavailable[];
}

const errorText = (reason: unknown): string =>
  (reason instanceof Error ? reason.message : String(reason)).slice(0, 280) ||
  "Could not be read.";

/**
 * The `connections.list` answer, an ALLOWLIST over its two reads. A part that
 * failed is named in `unavailable` and its lists stay empty; when every part
 * failed the read throws (the frame gets an error, never an empty space).
 */
export function connectionsListAnswer(
  parts: ConnectionsListParts
): ConnectionsListAnswer {
  const unavailable: ConnectionsListUnavailable[] = [];
  let sources: ConnectionsListAnswer["sources"] = [];
  let usedByProjectIds: string[] = [];
  let webhooks: ConnectionsListAnswer["webhooks"] = [];

  if (parts.workspace.status === "fulfilled") {
    const ws = recordOf(parts.workspace.value);
    const settings = recordOf(ws.settings);
    const roles = recordOf(settings.sourceRoles);
    const defaults = recordOf(settings.defaultSources);
    const domains = [
      ...new Set([...Object.keys(roles), ...Object.keys(defaults)]),
    ]
      .sort()
      .slice(0, 100);
    sources = domains.map((domain) => {
      const source = recordOf(defaults[domain]);
      return {
        domain: domain.slice(0, 120),
        role: textOrNull(roles[domain], 32),
        sourceWorkspaceId: textOrNull(source.workspaceId, 64),
        label: textOrNull(source.label, 200),
      };
    });
    usedByProjectIds = Array.isArray(ws.usedByProjectIds)
      ? ws.usedByProjectIds
          .filter((id): id is string => typeof id === "string")
          .slice(0, 100)
      : [];
  } else {
    unavailable.push({
      part: "sources",
      error: errorText(parts.workspace.reason),
    });
  }

  if (parts.webhooks.status === "fulfilled") {
    const rows = parts.webhooks.value;
    if (Array.isArray(rows)) {
      webhooks = rows.map(recordOf).map((w) => ({
        id: String(w.id),
        name: textOrNull(w.name, 200) ?? "",
        eventTypes: Array.isArray(w.eventTypes)
          ? w.eventTypes
              .filter((t): t is string => typeof t === "string")
              .slice(0, 50)
              .map((t) => t.slice(0, 120))
          : [],
        active: w.active === true,
        lastTriggeredAt: isoOrNull(w.lastTriggeredAt),
      }));
    } else {
      unavailable.push({
        part: "webhooks",
        error: "The space's webhooks could not be read.",
      });
    }
  } else {
    unavailable.push({
      part: "webhooks",
      error: errorText(parts.webhooks.reason),
    });
  }

  if (unavailable.length === 2) {
    throw new Error(
      `What the space connects to could not be read: ${unavailable
        .map((u) => u.error)
        .join("; ")}`
    );
  }
  return { sources, usedByProjectIds, webhooks, unavailable };
}

export interface CapabilitiesListAnswer {
  /** Connected services and API/MCP tools, one per name, verbs counted. */
  integrations: Array<{
    id: string;
    name: string;
    kind: string | null;
    description: string | null;
    /** Switched on by the person (any copy). */
    enabled: boolean;
    /** null: the integration needs no account. */
    connected: boolean | null;
    provider: string | null;
    verbs: number;
    containerName: string | null;
  }>;
  /** Standalone runnable skills. */
  skills: Array<{
    id: string;
    name: string;
    description: string | null;
    enabled: boolean;
  }>;
  /** Built-in bricks every space has: counted, not listed. */
  builtins: number;
  commands: number;
}

/**
 * The `capabilities.list` answer: an ALLOWLIST over the sectioned registry
 * read (`capabilities.registry.sections`), with no verb ids, settings,
 * reach or links. An answer without its lists was not that read: it throws.
 */
export function capabilitiesListAnswer(
  answer: unknown
): CapabilitiesListAnswer {
  const integrations = listOf(answer, "integrations", "The capabilities");
  const skills = listOf(answer, "skills", "The capabilities");
  const read = recordOf(answer);
  return {
    integrations: integrations.map(recordOf).map((i) => {
      const connection = recordOf(i.connection);
      const hasConnection = typeof connection.connected === "boolean";
      return {
        id: String(i.id),
        name: textOrNull(i.name, 200) ?? "",
        kind: textOrNull(i.kind, 32),
        description: textOrNull(i.description, 280),
        enabled: i.enabled === true,
        connected: hasConnection ? connection.connected === true : null,
        provider: textOrNull(connection.provider, 120),
        verbs: Array.isArray(i.verbs) ? i.verbs.length : 0,
        containerName: textOrNull(i.containerName, 200),
      };
    }),
    skills: skills.map(recordOf).map((s) => ({
      id: String(s.id),
      name: textOrNull(s.name, 200) ?? "",
      description: textOrNull(s.description, 280),
      enabled: s.enabled === true,
    })),
    builtins: Array.isArray(read.builtins) ? read.builtins.length : 0,
    commands: Array.isArray(read.commands) ? read.commands.length : 0,
  };
}

// ── A space's health (frame contract 10) ────────────────────────────────────

/** A finding's tier: `error` makes the machinery wrong, `warn` drifts, `info` is worth a look. */
export type SpaceHealthTier = "error" | "warn" | "info";

/** One thing a finding rests on (a playbook, a rule, a property, a status...). */
export interface SpaceHealthEvidence {
  kind: string;
  id: string | null;
  name: string;
  note: string | null;
}

/** One finding of a check: its stable key, tier, sentence, evidence and one-line fix. */
export interface SpaceHealthFinding {
  /** Stable: the key an ignore names, and the key `synap_diagnose` lists. */
  key: string;
  tier: SpaceHealthTier;
  what: string;
  evidence: SpaceHealthEvidence[];
  /** All the evidence there was (`evidence` may be cut to fit). */
  evidenceTotal: number;
  fix: string;
  /** Rests on a definition touched in the last days. */
  recent: boolean;
}

/**
 * One check, where it stands: `ok` (read, nothing deviates), `findings`,
 * `missing` (the space declares nothing for it), `cannot_tell` (capped or
 * withheld: NOT "none"), `unavailable` (its read failed; `reason` says why).
 */
export interface SpaceHealthCheck {
  id: string;
  status: "ok" | "findings" | "missing" | "cannot_tell" | "unavailable";
  reason: string | null;
  notes: string[];
  findings: SpaceHealthFinding[];
  /** The findings the check produced and not ignored (`findings` may be cut). */
  total: number;
}

/** The `space.health` answer: the space's health as `synap_diagnose` reads it, lean. */
export interface SpaceHealthAnswer {
  workspaceId: string;
  name: string;
  derivedAt: string | null;
  /** Findings per tier, ignored ones not counted. */
  tiers: Record<SpaceHealthTier, number>;
  /** Findings an ignore hides, per tier: an ignored error is never invisible. */
  ignoredTiers: Record<SpaceHealthTier, number>;
  checks: SpaceHealthCheck[];
  /** Findings the space chose to ignore, each with its reason. */
  ignored: Array<{
    key: string;
    check: string;
    tier: SpaceHealthTier;
    what: string;
    reason: string;
  }>;
  ignoredTotal: number;
  /** True when entries were cut to fit the report (totals and tiers stay whole). */
  shed: boolean;
}

const HEALTH_STATUSES = new Set([
  "ok",
  "findings",
  "missing",
  "cannot_tell",
  "unavailable",
]);
const tierOf = (v: unknown): SpaceHealthTier =>
  v === "error" || v === "warn" ? v : "info";
const tiersOf = (v: unknown): Record<SpaceHealthTier, number> => {
  const t = recordOf(v);
  return {
    error: numberOr0(t.error),
    warn: numberOr0(t.warn),
    info: numberOr0(t.info),
  };
};

/**
 * The `space.health` answer: an ALLOWLIST over `readSpaceHealth` (the report
 * `synap_diagnose` carries for a space). Each finding keeps the service's key,
 * tier, sentence, evidence and fix; the ignore store's problems and the
 * contract's own stamps stay on the server. An answer without its checks was
 * not a health read: it throws, so the frame gets an error, never "no issues".
 */
export function spaceHealthAnswer(answer: unknown): SpaceHealthAnswer {
  const checks = listOf(answer, "checks", "The space's health");
  const read = recordOf(answer);
  const ignored = Array.isArray(read.ignored) ? read.ignored : [];
  return {
    workspaceId: textOrNull(read.workspaceId, 64) ?? "",
    name: textOrNull(read.name, 200) ?? "",
    derivedAt: isoOrNull(read.derivedAt),
    tiers: tiersOf(read.tiers),
    ignoredTiers: tiersOf(read.ignoredTiers),
    checks: checks.map(recordOf).map((c) => {
      const status = HEALTH_STATUSES.has(c.status as string)
        ? (c.status as SpaceHealthCheck["status"])
        : "unavailable";
      return {
        id: textOrNull(c.id, 64) ?? "",
        status,
        reason: textOrNull(c.reason, 500),
        notes: Array.isArray(c.notes)
          ? c.notes
              .filter((n): n is string => typeof n === "string")
              .map((n) => n.slice(0, 500))
          : [],
        findings: (Array.isArray(c.findings) ? c.findings : [])
          .map(recordOf)
          .map((f) => ({
            key: textOrNull(f.key, 300) ?? "",
            tier: tierOf(f.tier),
            what: textOrNull(f.what, 1000) ?? "",
            evidence: (Array.isArray(f.evidence) ? f.evidence : [])
              .map(recordOf)
              .map((e) => ({
                kind: textOrNull(e.kind, 32) ?? "",
                id: textOrNull(e.id, 64),
                name: textOrNull(e.name, 200) ?? "",
                note: textOrNull(e.note, 500),
              })),
            evidenceTotal: numberOr0(f.evidenceTotal),
            fix: textOrNull(f.fix, 1000) ?? "",
            recent: f.recent === true,
          })),
        total: numberOr0(c.total),
      };
    }),
    ignored: ignored.map(recordOf).map((i) => ({
      key: textOrNull(i.key, 300) ?? "",
      check: textOrNull(i.check, 64) ?? "",
      tier: tierOf(i.tier),
      what: textOrNull(i.what, 1000) ?? "",
      reason: textOrNull(i.reason, 1000) ?? "",
    })),
    ignoredTotal: numberOr0(read.ignoredTotal),
    shed: read.shed !== undefined && read.shed !== null,
  };
}

/** The largest page of a view's rows a frame reads at once (`views.execute` `limit`). */
export const CELL_BRIDGE_VIEW_PAGE_MAX = 100;
/** The deepest row a frame pages to (`views.execute` `offset`). */
export const CELL_BRIDGE_VIEW_OFFSET_MAX = 100_000;

/**
 * The page a frame asked `views.execute` for, as every host forwards it:
 * whole numbers CLAMPED into range (`limit` 1 to `CELL_BRIDGE_VIEW_PAGE_MAX`,
 * `offset` 0 to `CELL_BRIDGE_VIEW_OFFSET_MAX`), a missing or non-number one
 * left out so the view's stored pair applies.
 */
export function cellBridgeViewPage(params: Record<string, unknown>): {
  limit?: number;
  offset?: number;
} {
  const clamp = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === "number" && Number.isFinite(v)
      ? Math.min(max, Math.max(min, Math.trunc(v)))
      : undefined;
  const limit = clamp(params.limit, 1, CELL_BRIDGE_VIEW_PAGE_MAX);
  const offset = clamp(params.offset, 0, CELL_BRIDGE_VIEW_OFFSET_MAX);
  return {
    ...(limit !== undefined ? { limit } : {}),
    ...(offset !== undefined ? { offset } : {}),
  };
}

/** A param value a host forwards: a primitive, nothing nested. */
export type CellBridgeParamValue = string | number | boolean;

// ── Batch reads (frame contract 8) ──────────────────────────────────────────
// A map of a project asks a kind's flow and its needs-you per kind, and a
// playbook's process per playbook: tens of reads, against a budget of
// FRAME_READ_LIMIT a minute per surface. A LIST param asks several in one
// read; the answer is one item per key, each its own outcome.

/**
 * The params that carry a LIST of keys (several kinds, several playbooks).
 * A frame sends an array of strings (or one comma-separated string); the
 * host forwards it as ONE comma-separated string, so a list rides every
 * host as a plain param. Slugs and ids hold no comma.
 */
export const CELL_BRIDGE_LIST_PARAMS: ReadonlySet<string> = new Set([
  "profileSlugs",
  "playbookIds",
]);

/** The most keys one batch read answers; the rest are refused, never cut. */
export const CELL_BRIDGE_BATCH_MAX = 50;

/**
 * A list param's keys: trimmed, non-empty, each at most 200 characters,
 * duplicates once, in the order given. More than
 * {@link CELL_BRIDGE_BATCH_MAX} keys is null (refused, never cut short).
 */
export function cellBridgeListKeys(value: unknown): string[] | null {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : null;
  if (!raw) return null;
  const keys: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const key = item.trim();
    if (!key) continue;
    if (key.length > 200 || key.includes(",")) return null;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys.length > 0 && keys.length <= CELL_BRIDGE_BATCH_MAX ? keys : null;
}

/** One key's part of a batch read. */
export type CellBridgeBatchItem =
  | { key: string; status: "ok"; answer: unknown }
  /** The object the key names is not there, or not readable by the caller. */
  | { key: string; status: "not_found" }
  /** This key's read failed: its reason and code; the other keys still answer. */
  | { key: string; status: "unavailable"; code: string; error: string };

/**
 * The answer to a read with a list param: one item per key, in the order
 * asked. A failed key is said, never folded into an empty answer or into the
 * other keys. On a project (`CELL_BRIDGE_PROJECT_SPACE_OPS`), each space's
 * answer is one of these.
 */
export interface CellBridgeBatchAnswer {
  items: CellBridgeBatchItem[];
}

/**
 * The frame's params narrowed to the op's own list: unknown names, the lens
 * (`workspaceId`, `projectId`), and every non-primitive value are dropped.
 * Strings are capped at 200 characters (an id, a slug, a cursor). A list
 * param (`CELL_BRIDGE_LIST_PARAMS`) is forwarded as one comma-separated
 * string of its keys (`cellBridgeListKeys`).
 */
export function pickBridgeParams(
  op: CellBridgeReadOp,
  params: unknown
): Record<string, CellBridgeParamValue> {
  const out: Record<string, CellBridgeParamValue> = {};
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return out;
  }
  const given = params as Record<string, unknown>;
  for (const name of CELL_BRIDGE_READ_OPS[op] as readonly string[]) {
    if (!Object.prototype.hasOwnProperty.call(given, name)) continue;
    const value = given[name];
    if (CELL_BRIDGE_LIST_PARAMS.has(name)) {
      // A list rides as one comma-separated string; a list that is not one
      // (a nested value, too many keys) is dropped like any bad value.
      const keys = cellBridgeListKeys(value);
      if (keys) out[name] = keys.join(",");
      continue;
    }
    if (typeof value === "string") {
      if (value.length > 0 && value.length <= 200) out[name] = value;
    } else if (typeof value === "number") {
      if (Number.isFinite(value)) out[name] = value;
    } else if (typeof value === "boolean") {
      out[name] = value;
    }
  }
  return out;
}

// ── What the pod forecasts (frame contract 14) ──────────────────────────────

/** Where a forecast stands, as the pod-health tick marks it. */
export type PodForecastLevel = "ok" | "warning" | "critical" | "unavailable";

/**
 * Why a forecast has no days-left figure: too little history to fit a trend
 * (`history`), a trend that is flat or shrinking (`not-growing`), or a value
 * the host did not send this time (`unread`). Null when it has one.
 */
export type PodForecastGap = "history" | "not-growing" | "unread";

/** One point of the history the trend was fitted to. */
export interface PodForecastPoint {
  at: string;
  value: number;
}

/** One measured trend: a value, its limit, its growth and when it reaches the limit. */
export interface PodForecast {
  /** Stable key, the pod-health metric's: `disk:data`, `disk:docker`. */
  subject: string;
  /** What is measured: today only `disk`. */
  kind: "disk";
  /** The measured thing's own name (`data`, `docker`). */
  label: string;
  unit: "bytes";
  level: PodForecastLevel;
  /** When its alert began (null when it is not alerting). */
  since: string | null;
  value: number | null;
  limit: number | null;
  free: number | null;
  /** The value as a share of the limit (0-100), the threshold's measure. */
  percent: number | null;
  /** Growth a day over the history (least squares); negative = shrinking. */
  growthPerDay: number | null;
  /** Whole days until the limit at that rate; null with a `gap`. */
  daysLeft: number | null;
  /** How many days the history spans. */
  historyDays: number | null;
  gap: PodForecastGap | null;
  /** The history the trend was fitted to, oldest first. */
  history: PodForecastPoint[];
}

/** The `pod.forecasts` answer. */
export interface PodForecastsAnswer {
  /** When the host last sent its readings (null: never). */
  sampledAt: string | null;
  /** fresh | stale | unreadable | absent: the host's readings, as health reads them. */
  hostState: "fresh" | "stale" | "unreadable" | "absent";
  /** The least history (days) a trend is fitted on. */
  minHistoryDays: number;
  forecasts: PodForecast[];
}

const FORECAST_LEVELS = new Set(["ok", "warning", "critical", "unavailable"]);
const FORECAST_GAPS = new Set(["history", "not-growing", "unread"]);
const HOST_STATES = new Set(["fresh", "stale", "unreadable", "absent"]);
const numberOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
/** The most history points one forecast carries (14 days at 6 h = 57). */
export const POD_FORECAST_MAX_POINTS = 120;

/**
 * The `pod.forecasts` answer: an ALLOWLIST over the pod-health forecasts
 * read (`podHealth.forecasts`). An answer without its list was not a
 * forecast read: it throws, so the frame gets an error, never "nothing to
 * forecast".
 */
export function podForecastsAnswer(answer: unknown): PodForecastsAnswer {
  const forecasts = listOf(answer, "forecasts", "The pod's forecasts");
  const read = recordOf(answer);
  return {
    sampledAt: isoOrNull(read.sampledAt),
    hostState: HOST_STATES.has(read.hostState as string)
      ? (read.hostState as PodForecastsAnswer["hostState"])
      : "unreadable",
    minHistoryDays: numberOr0(read.minHistoryDays),
    forecasts: forecasts.map(recordOf).map((f) => ({
      subject: textOrNull(f.subject, 64) ?? "",
      kind: "disk" as const,
      label: textOrNull(f.label, 64) ?? "",
      unit: "bytes" as const,
      level: FORECAST_LEVELS.has(f.level as string)
        ? (f.level as PodForecastLevel)
        : "unavailable",
      since: isoOrNull(f.since),
      value: numberOrNull(f.value),
      limit: numberOrNull(f.limit),
      free: numberOrNull(f.free),
      percent: numberOrNull(f.percent),
      growthPerDay: numberOrNull(f.growthPerDay),
      daysLeft: numberOrNull(f.daysLeft),
      historyDays: numberOrNull(f.historyDays),
      gap: FORECAST_GAPS.has(f.gap as string)
        ? (f.gap as PodForecastGap)
        : null,
      history: (Array.isArray(f.history) ? f.history : [])
        .map(recordOf)
        .flatMap((p) => {
          const at = isoOrNull(p.at);
          const value = numberOrNull(p.value);
          return at && value !== null ? [{ at, value }] : [];
        })
        .slice(-POD_FORECAST_MAX_POINTS),
    })),
  };
}
