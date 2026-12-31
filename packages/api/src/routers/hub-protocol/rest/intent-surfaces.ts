/**
 * Hub REST — the READS of an intent surface (surfaces W1.8), for the
 * generative bridge (a ViewFrame cell proxies `/api/hub/*`), the CLI and the
 * IS. Thin doors over the tRPC procedures the surface itself reads — never a
 * second predicate:
 *
 *   GET /lifecycle             → `lifecycle.get`        (the declared stages)
 *   GET /lifecycle/board       → `lifecycle.board`      (the pipeline)
 *   GET /lifecycle/throughput  → `lifecycle.throughput` (the goal line)
 *   GET /lifecycle/home        → `lifecycle.home`       (what each space makes)
 *   GET /lifecycle/moving      → `lifecycle.moving`     (things being worked)
 *   GET /flow                  → `flow.of`              (states, owning stages,
 *                                things by state, flows — `readFlowOf`)
 *   GET /attention/needs-you   → `signals.list({ lens: "needs-you" })`
 *   GET /attention/lens-page   → `signals.list({ lens: "page" })` (a lens page, whole)
 *   GET /attention/count       → `signals.count`
 *   GET /needs-you             → `signals.needsYou` (THE needs-you rule's rows
 *                                by fold + the folds counted, decision E)
 *
 * The kind-level reads take the intent lens (`profileSlug`) plus the board's
 * lens (`workspaceId` · `projectId` · `trackId`); the homes reads take only
 * the narrowing lens they declare. Sessions ON a kind's things ride
 * the existing `GET /focus-sessions?subjectProfileSlug=` (same predicate as
 * `focusSessions.list({ subject })`).
 *
 * Read scope `hub-protocol.read`; the acting identity is the authenticated
 * owner (`createHubProtocolCallerContext`), so every floor is the tRPC door's.
 */

import { TIME_READ_CAPS } from "@synap-core/types/cell-bridge";
import { z } from "@hono/zod-openapi";
import {
  NEEDS_YOU_INCLUDE,
  REQUEST_CONTEXT_TIMELINE_MAX,
} from "@synap-core/types/needs-you";
import {
  NEEDS_YOU_DETAILS,
  NEEDS_YOU_FOLD_KEYS,
} from "../../../services/signals/needs-you-page.js";
import { ErrorSchema, uuidQueryParam } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  hasScope,
  logger,
  type HubHono,
  type HubVariables,
  httpStatusForTrpcError,
} from "./_shared.js";
import type { Context as HonoContext } from "hono";
import { readProfileUnderGrant } from "../../../services/lifecycle/fenced-profile-read.js";
import {
  flowOfInput,
  readFlowOf,
} from "../../../services/lifecycle/flow-read.js";
import { flowOfSchema } from "../../../services/lifecycle/flow-schema.js";
import { createHubProtocolCallerContext } from "../utils.js";
import { lifecycleRouter } from "../../lifecycle.js";
import { signalsRouter } from "../../signals.js";
import {
  LENS_PAGE_CLASSES,
  lensPageListInput,
  splitLensClasses,
  type LensPageClass,
} from "../../../services/signals/lens-page-read.js";
import type { Context } from "../../../types/context.js";

const lensQuery = {
  profileSlug: z.string().min(1),
  workspaceId: uuidQueryParam.optional(),
  projectId: uuidQueryParam.optional(),
  trackId: uuidQueryParam.optional(),
};

const declaredQuery = z.object({
  profileSlug: z.string().min(1),
  workspaceId: uuidQueryParam.optional(),
});

const boardQuery = z.object({
  ...lensQuery,
  windowDays: z.coerce
    .number()
    .int()
    .min(1)
    .max(TIME_READ_CAPS.dated.narrowedDays)
    .optional(),
  firstN: z.coerce.number().int().min(0).max(50).optional(),
  column: z.string().min(1).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** `true` projects `workedBy` on every item. */
  workedBy: z.enum(["true", "false"]).optional(),
});

const flowQuery = z.object({
  ...lensQuery,
  windowDays: z.coerce
    .number()
    .int()
    .min(1)
    .max(TIME_READ_CAPS.dated.narrowedDays)
    .optional(),
  firstN: z.coerce.number().int().min(0).max(50).optional(),
  /** `true` carries each card's properties. */
  properties: z.enum(["true", "false"]).optional(),
});

const throughputQuery = z.object({
  ...lensQuery,
  bucket: z.enum(["day", "week", "month"]).optional(),
  count: z.coerce.number().int().min(1).max(366).optional(),
});

const homeQuery = z.object({
  projectId: uuidQueryParam.optional(),
});

const movingQuery = z.object({
  projectId: uuidQueryParam.optional(),
  workspaceId: uuidQueryParam.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * A lens page's scope: the SAME axes `signals.list` narrows by (a space,
 * optionally a project inside it; a project; a track; a session). No
 * `profileSlug`: the page lens refuses the intent lens.
 */
const lensPageQuery = z.object({
  workspaceId: uuidQueryParam.optional(),
  projectId: uuidQueryParam.optional(),
  trackId: uuidQueryParam.optional(),
  sessionId: uuidQueryParam.optional(),
  /** Happened from this instant (the viewer's local midnight); absent = the whole history. */
  since: z.string().datetime({ offset: true }).optional(),
  /** Comma-separated classes to read; absent = all. */
  classes: z
    .string()
    .refine(
      (raw) =>
        splitLensClasses(raw).every((c) =>
          (LENS_PAGE_CLASSES as string[]).includes(c)
        ),
      { message: `unknown class; valid: ${LENS_PAGE_CLASSES.join(", ")}` }
    )
    .optional(),
});

const attentionQuery = z.object({
  ...lensQuery,
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** `GET /needs-you` — the whole floor by default, narrowed like `count`. */
const needsYouQuery = z.object({
  workspaceId: uuidQueryParam.optional(),
  projectId: uuidQueryParam.optional(),
  trackId: uuidQueryParam.optional(),
  sessionId: uuidQueryParam.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  /** `context` adds the page's request context (`signals.needsYou`'s `include`). */
  include: z.enum(NEEDS_YOU_INCLUDE).optional(),
  /** Timeline items per session in `context` (default 4). */
  timelineItems: z.coerce
    .number()
    .int()
    .min(1)
    .max(REQUEST_CONTEXT_TIMELINE_MAX)
    .optional(),
  /** Opt-in paging of ONE fold (`signals.needsYou`'s `fold` / `offset`). */
  fold: z.enum(NEEDS_YOU_FOLD_KEYS).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  /** `lean`: the fields a triager reads (default `full`, unchanged). */
  detail: z.enum(NEEDS_YOU_DETAILS).optional(),
});

type HubContext = HonoContext<{ Variables: HubVariables }>;

/**
 * The shared door: scope check, query parse, caller context, error map.
 * A workspace-bound key never reads the pod, so every door declares one:
 *  - `confineWorkspace`: the query's `workspaceId` goes through the one clamp
 *    (`getConfinedWorkspace`), so a bound key reads its own workspace when it
 *    names none and is refused (403) on another;
 *  - `refuseBoundKey`: the read has no workspace axis (it is every space), so
 *    a bound key is refused (403).
 */
function readDoor<Q extends z.ZodTypeAny>(
  name: string,
  schema: Q,
  run: (ctx: Context, query: z.infer<Q>) => Promise<unknown>,
  opts: { confineWorkspace: true } | { refuseBoundKey: true }
) {
  return async (c: HubContext) => {
    const scopes = c.get("scopes") as string[];
    if (!hasScope(scopes, "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const parsed = schema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues
            .map((i) => `${i.path.join(".") || "query"}: ${i.message}`)
            .join("; "),
        },
        400
      );
    }
    let query = parsed.data as z.infer<Q>;
    const boundTo = c.get("keyWorkspaceId");
    if ("refuseBoundKey" in opts && boundTo) {
      return c.json(
        {
          error: `This key is confined to workspace ${boundTo}; ${name} reads every space`,
        },
        403
      );
    }
    if ("confineWorkspace" in opts) {
      const confined = confineWorkspaceOrForbidden(
        c,
        (query as { workspaceId?: string }).workspaceId
      );
      if (!confined.ok) return c.json({ error: confined.error }, 403);
      query = {
        ...(query as Record<string, unknown>),
        workspaceId: confined.workspaceId ?? undefined,
      } as z.infer<Q>;
    }
    const userId = c.get("userId") as string;
    try {
      const ctx = await createHubProtocolCallerContext(userId, scopes);
      return c.json((await run(ctx as Context, query)) as never);
    } catch (err) {
      logger.error({ err, userId }, `${name} failed`);
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  };
}

const lensOf = (q: {
  profileSlug: string;
  workspaceId?: string;
  projectId?: string;
  trackId?: string;
}) => ({
  profileSlug: q.profileSlug,
  ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
  ...(q.projectId ? { projectId: q.projectId } : {}),
  ...(q.trackId ? { trackId: q.trackId } : {}),
});

const errors = {
  400: { description: "Bad request", schema: ErrorSchema },
  403: { description: "Forbidden", schema: ErrorSchema },
  404: { description: "Unknown kind / track", schema: ErrorSchema },
  412: { description: "The kind declares no lifecycle", schema: ErrorSchema },
  500: { description: "Internal error", schema: ErrorSchema },
};

export function registerIntentSurfacesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/lifecycle",
    tags: ["Lifecycle"],
    summary: "The declared lifecycle of a kind or role",
    description:
      "The stages a kind or role declares (`lifecycle.get`): the status `property` and its `options` in declared order, each with `key`, `label`, `category`, `tone` and `humanOnly`, and the `initialStatus` a new one starts in (null = none set). Declared data, no rows. A key bounded by a grant must name `workspaceId` and hold `entity.<profileSlug>.read` (`facet.read` for a role) there (403 otherwise).",
    request: { query: declaredQuery },
    responses: {
      200: { description: "Lifecycle", schema: z.object({}).passthrough() },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/lifecycle/board",
    tags: ["Lifecycle"],
    summary: "The pipeline of a kind or role",
    description:
      "Things of `profileSlug` grouped by their declared lifecycle status, in option order (`lifecycle.board`). `trackId` without `projectId` reads the goal's project across every space the caller may read, and `workspaceId` is then ignored. `workedBy=true` adds who is on each card.",
    request: { query: boardQuery },
    responses: {
      200: { description: "Board", schema: z.object({}).passthrough() },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/flow",
    tags: ["Lifecycle"],
    summary: "The flow of a kind or role: states, owning stages, things",
    description:
      "`flow.of` — one read to draw a kind's or role's work in a space: `states` in declared order, each with the flow stage(s) that own it (`owners`), its count and its `cards` (who works each one, its `next` step and the stage that owns it, its `blocker`: the same value `statusOf` returns, or `{status: \"unavailable\"}`); `unclassified` things; `flows` (the active playbooks working it: stages with the status each owns, gate, executor, workers, open runs and those on an older version); the space's `primaryOutput`; `withheld` names the parts a key's grant does not reach. A key bounded by a grant must name `workspaceId` and hold `entity.<profileSlug>.read` (`facet.read` for a role) there (403 otherwise).",
    request: { query: flowQuery },
    responses: {
      200: { description: "Flow", schema: flowOfSchema },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/lifecycle/throughput",
    tags: ["Lifecycle"],
    summary: "Things into done / lost per bucket",
    description:
      "The goal line of a kind or role (`lifecycle.throughput`): every bucket, zeros included, oldest first. `trackId` without `projectId` reads the goal's project across every space the caller may read, and `workspaceId` is then ignored.",
    request: { query: throughputQuery },
    responses: {
      200: { description: "Throughput", schema: z.object({}).passthrough() },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/lifecycle/home",
    tags: ["Lifecycle"],
    summary: "What each space produces, and how its things stand",
    description:
      "Every space the caller sees with its intent (`settings.intent`, else inferred) and, per produced kind, the pipeline in one line, needs-you, being-worked and a headline thing (`lifecycle.home`). `projectId` lists only the project's spaces (the ones it uses + its home; 404 when the caller cannot see it) and narrows every count. A workspace-bound key is refused (403): Home is every space. A key bounded by a grant needs `entity.<some kind>.read`: it gets only the spaces and kinds its grant reads, and `withheld` names what it does not read (`otherSpaces`, `needsYou`, `beingWorked`, `homeLastSeenAt`); absent = the whole home.",
    request: { query: homeQuery },
    responses: {
      200: { description: "Home", schema: z.object({}).passthrough() },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/lifecycle/moving",
    tags: ["Lifecycle"],
    summary: "The things being worked, with their work",
    description:
      "Things with open work on them (a session, an in-flight worker, a scheduled prep), most urgent first, plus `unattached`: open work sessions on no thing, and `leftBehind`: things whose session ended while they stayed open or active, with no work on them now (`total` + newest-ended first; null when that read failed) (`lifecycle.moving`). A key bounded by a grant needs `entity.<some kind>.read` and `session.read` (403 otherwise) and reads only the things, sessions and role stages its grant reads.",
    request: { query: movingQuery },
    responses: {
      200: { description: "Moving now", schema: z.object({}).passthrough() },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/attention/needs-you",
    tags: ["Attention"],
    summary: "What needs you ON a kind's things",
    description:
      "The needs-you rows narrowed to the things of `profileSlug` (`signals.list({ lens: 'needs-you', profileSlug })`).",
    request: { query: attentionQuery },
    responses: {
      200: { description: "Signals", schema: z.object({}).passthrough() },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/attention/lens-page",
    tags: ["Attention"],
    summary:
      "A lens page, whole: what needs you, what is happening, what was produced",
    description:
      "Every class of the lens page at a scope (`signals.list({ lens: 'page' })`): Needs you, Proposed, Happening, Produced, Happened, plus the status banner, read with the caps every lens host asks for (`LENS_PAGE_READ_CAPS`). The scope is the narrowing lens (`workspaceId`, optionally with `projectId`; `projectId`; `trackId`; `sessionId`); none = the pod. `since` bounds Happened (a session sends none). Read by a space package's frame through the browser's host bridge, which stamps the scope. A key bounded by a grant needs `session.read` (403 otherwise) and reads only what its grant reads: Needs you and Proposed as `GET /needs-you`, Happening, Produced and Happened's ledger through the floors that AND its grant; `withheld` names the halves it did not read (the person's notifications, captures and invites, and Happened's data `events`). `withheld` is absent for the whole read. `classes` (comma-separated: `blocking`, `proposed`, `happening`, `produced`, `happened`; absent = all; any other name is a 400) reads only those: a class left out comes back `notAsked: true` with no rows. `blocking` and `proposed` share one read, so asking either reads both; asking neither skips it (the status banner is still read).",
    request: { query: lensPageQuery },
    responses: {
      200: { description: "Page", schema: z.object({}).passthrough() },
      ...errors,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/attention/count",
    tags: ["Attention"],
    summary: "The needs-you number ON a kind's things",
    description:
      "`signals.count({ profileSlug })` — the number with its parts (decisions, notifications, blocked, review).",
    request: { query: attentionQuery },
    responses: {
      200: { description: "Count", schema: z.object({}).passthrough() },
      ...errors,
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/needs-you",
    tags: ["Attention"],
    summary: "What really needs the person, and where everything else went",
    description:
      "`signals.needsYou` — THE needs-you rule (decision E): `rows.needs_you` is the headline; `rows.working` (an agent is on it), `rows.stopped` (no agent for 7 days; one row per ask, `needsYouRows` draws one per session), `rows.review_later`, `rows.from_system` (no real asker) and `rows.changes_to_review` (pending proposals nothing waits on) are its folds. `count` is `signals.count` over the same read, with `count.folds`. Read this instead of re-deriving needs-you from session reads. A key bounded by a grant needs `session.read`: one that reads sessions, proposals, rooms and records everywhere gets the whole read; any other gets only the asks and sessions of the spaces, projects and objects its grant names, the proposals only with `proposal.read`, and `withheld` names the halves it did not read (`notifications`, the person's own `captures`, `invites` and access requests). `withheld` is absent for the whole read. `fold=<needs_you|working|stopped|review_later|from_system|changes_to_review>` reads ONE fold as a page (`limit` rows from `offset`; `paging` = `{fold, total, offset, nextOffset?}`, `nextOffset` only while another page exists; the other folds come back `[]`, their numbers are in `count.folds`; each page re-reads the attention, so the queue can move between pages); `offset` needs `fold`; `detail=lean` keeps the fields a triager reads. None of the three: the answer is unchanged. `include=context` adds `context` (`NeedsYouContextRead`, `@synap-core/types/needs-you`): per session its newest `timelineItems` (default 4) timeline items, what the agent does meanwhile and the open sessions that wait on it; per row its session, its proposals' waits and its `subject` (the object it is about, under the caller's read floor; absent when it names none the caller can read), read once for the page; a part whose read failed is `{status: 'unreadable'}`.",
    request: { query: needsYouQuery },
    responses: {
      200: {
        description: "Rows by fold + the count",
        schema: z.object({}).passthrough(),
      },
      ...errors,
    },
  });

  app.get(
    "/needs-you",
    readDoor(
      "needs-you",
      needsYouQuery,
      (ctx, q) =>
        signalsRouter.createCaller(ctx).needsYou({
          ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
          ...(q.projectId ? { projectId: q.projectId } : {}),
          ...(q.trackId ? { trackId: q.trackId } : {}),
          ...(q.sessionId ? { sessionId: q.sessionId } : {}),
          ...(q.limit ? { limit: q.limit } : {}),
          ...(q.include ? { include: [q.include] } : {}),
          ...(q.timelineItems ? { timelineItems: q.timelineItems } : {}),
          ...(q.fold ? { fold: q.fold } : {}),
          ...(q.offset ? { offset: q.offset } : {}),
          ...(q.detail ? { detail: q.detail } : {}),
        }),
      { confineWorkspace: true }
    )
  );
  app.get(
    "/lifecycle",
    readDoor(
      "lifecycle.get",
      declaredQuery,
      // A fenced key reads a kind's stages only where its grant reads that
      // kind or role (`readProfileUnderGrant`, shared with `GET /flow`).
      (ctx, q) =>
        readProfileUnderGrant(
          q,
          () =>
            lifecycleRouter.createCaller(ctx).get({
              profileSlug: q.profileSlug,
              ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
            }),
          (stages) => stages.profileKind
        ),
      { confineWorkspace: true }
    )
  );
  app.get(
    "/lifecycle/board",
    readDoor(
      "lifecycle.board",
      boardQuery,
      (ctx, q) =>
        lifecycleRouter.createCaller(ctx).board({
          ...lensOf(q),
          ...(q.windowDays ? { window: { days: q.windowDays } } : {}),
          ...(q.firstN !== undefined ? { firstN: q.firstN } : {}),
          ...(q.column ? { column: q.column } : {}),
          ...(q.cursor ? { cursor: q.cursor } : {}),
          ...(q.limit ? { limit: q.limit } : {}),
          workedBy: q.workedBy === "true",
        }),
      { confineWorkspace: true }
    )
  );
  app.get(
    "/flow",
    readDoor(
      "flow.of",
      flowQuery,
      (ctx, q) =>
        readFlowOf(
          flowOfInput.parse({
            ...lensOf(q),
            ...(q.windowDays ? { window: { days: q.windowDays } } : {}),
            ...(q.firstN !== undefined ? { firstN: q.firstN } : {}),
            properties: q.properties === "true",
          }),
          // The door authenticated the key: its context carries the user.
          ctx as Parameters<typeof readFlowOf>[1]
        ),
      { confineWorkspace: true }
    )
  );
  app.get(
    "/lifecycle/throughput",
    readDoor(
      "lifecycle.throughput",
      throughputQuery,
      (ctx, q) =>
        lifecycleRouter.createCaller(ctx).throughput({
          ...lensOf(q),
          ...(q.bucket || q.count
            ? { period: { bucket: q.bucket ?? "week", count: q.count ?? 12 } }
            : {}),
        }),
      { confineWorkspace: true }
    )
  );
  app.get(
    "/lifecycle/home",
    readDoor(
      "lifecycle.home",
      homeQuery,
      (ctx, q) =>
        lifecycleRouter
          .createCaller(ctx)
          .home(q.projectId ? { projectId: q.projectId } : {}),
      { refuseBoundKey: true }
    )
  );
  app.get(
    "/lifecycle/moving",
    readDoor(
      "lifecycle.moving",
      movingQuery,
      (ctx, q) =>
        lifecycleRouter.createCaller(ctx).moving({
          ...(q.projectId ? { projectId: q.projectId } : {}),
          ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
          limit: q.limit ?? 30,
        }),
      { confineWorkspace: true }
    )
  );
  app.get(
    "/attention/needs-you",
    readDoor(
      "attention.needs-you",
      attentionQuery,
      (ctx, q) =>
        signalsRouter.createCaller(ctx).list({
          ...lensOf(q),
          lens: "needs-you",
          ...(q.limit ? { limit: q.limit } : {}),
        }),
      { confineWorkspace: true }
    )
  );
  app.get(
    "/attention/lens-page",
    readDoor(
      "attention.lens-page",
      lensPageQuery,
      // The ONE lens page input, shared with the `lens.page` verb.
      (ctx, { classes, ...q }) =>
        signalsRouter.createCaller(ctx).list(
          lensPageListInput({
            ...q,
            ...(classes
              ? { classes: splitLensClasses(classes) as LensPageClass[] }
              : {}),
          })
        ),
      // A frame's or pod app's key is a bound key: its page is its space's,
      // never the pod's (the scope axes AND with the workspace).
      { confineWorkspace: true }
    )
  );
  app.get(
    "/attention/count",
    readDoor(
      "attention.count",
      attentionQuery,
      (ctx, q) => signalsRouter.createCaller(ctx).count(lensOf(q)),
      { confineWorkspace: true }
    )
  );
}
