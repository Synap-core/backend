/**
 * tRPC Initialization - CQRS API Layer
 *
 * Security Model:
 * - Authentication: Ory Kratos session validation
 * - Authorization: Worker-based permissions (permissionValidator)
 * - Database Queries: Explicit userId filters
 *
 * Commands publish events → Workers validate permissions → DB operations
 */

import { TRPCError } from "@trpc/server";
import { t } from "./init-trpc.js";
import {
  assertFreshAuthentication,
  runAsBrowserPerson,
} from "./utils/device-session.js";
import {
  presenceProofSchema,
  presenceSessionKey,
  sensitiveActionReason,
  type PresenceProof,
  type SensitiveActionPath,
} from "@synap-core/types/presence";
import { requireUserId } from "./utils/user-scoped.js";
import type { PresencePass } from "./services/presence/pass.js";
import { createLogger } from "@synap-core/core";
import { db, eq, and, PropertyValidationError } from "@synap/database";
import { workspaceMembers, workspaces } from "@synap/database/schema";
import { listMemberWorkspaces } from "./utils/workspace-membership.js";
import { isPodAdmin } from "./utils/workspace-role.js";
import "@synap/database"; // Fix TS2742: inferred type portability
import {
  isSynapLikeError,
  isCodedRefusal,
  isDbDomainError,
  mapCodedRefusalToTRPC,
  mapDbErrorToTRPC,
  mapSetupRequiredToTRPC,
  statusCodeToTRPCCode,
} from "./utils/error-mappers.js";
import { isSetupRequiredLike } from "./services/proposals/setup-required-error.js";
import { recordStateWaits } from "./services/package-updates/state-waits-record.js";
import { auditLogMiddleware } from "./middleware/audit-log.js";
import { readOnlyGuardMiddleware } from "./middleware/read-only-guard.js";
import { attentionShare } from "./services/signals/attention-share.js";
import {
  guestContainmentMiddleware,
  podAccessReportMiddleware,
  isServedRequest,
  runPersonGrantIfServed,
} from "./access/guest-containment.js";
import { maskAnswer, runMaskedExit } from "./access/hidden-fields.js";

const logger = createLogger({ module: "trpc" });

/**
 * A database domain error as the tRPC answer, plus, for a write refused
 * because its value is not an option of its field: when an update of the
 * space's template adds that option, the sentence that says so, with where to
 * accept it, and `reasonCode` `STATE_WAITS_FOR_UPDATE`. The ONE place write
 * refusals become an answer: Hub REST doors that call a procedure pass through
 * here too. A lookup that fails keeps the plain message (logged there).
 */
async function mapDbError(
  error: Error,
  ctx: { userId?: string | null }
): Promise<TRPCError> {
  const mapped = mapDbErrorToTRPC(error);
  if (!(error instanceof PropertyValidationError)) return mapped;
  if (error.refusedOptions.length === 0) return mapped;
  try {
    // Loaded here, not at the top: the lookup reaches the whole template and
    // events side, which no other door of this file needs to load. Inside the
    // try: a load that fails keeps the plain refusal.
    const { STATE_WAITS_FOR_UPDATE, stateWaitsHint } =
      await import("./services/package-updates/state-waits.js");
    // Already said (a nested door mapped it first): never say it twice.
    if (
      (error as { reasonCode?: unknown }).reasonCode === STATE_WAITS_FOR_UPDATE
    )
      return mapped;
    const hint = await stateWaitsHint({
      userId: ctx.userId,
      workspaceId: error.workspaceId,
      profileId: error.profileId,
      refused: error.refusedOptions,
    });
    if (!hint) return mapped;
    // The ORIGINAL error stays the cause (capture and the Hub doors check its
    // type): the sentence, the code and the link are added to it.
    const message = `${mapped.message}. ${hint.sentence}`;
    error.message = message;
    Object.assign(error, {
      reasonCode: STATE_WAITS_FOR_UPDATE,
      ...(hint.reviewUrl ? { reviewUrl: hint.reviewUrl } : {}),
    });
    recordStateWaits({
      message,
      code: STATE_WAITS_FOR_UPDATE,
      ...(hint.reviewUrl ? { reviewUrl: hint.reviewUrl } : {}),
    });
    return new TRPCError({ code: mapped.code, message, cause: error });
  } catch (err) {
    logger.warn({ err }, "Could not say that an update adds the refused state");
    return mapped;
  }
}

/**
 * Base error-catching middleware.
 *
 * Applied to every procedure (public, protected, workspace-scoped).
 * Converts domain-layer and service-layer exceptions into properly
 * typed TRPCErrors so the errorFormatter and clients always see
 * consistent error codes.
 *
 * ⚠️ tRPC 11 delivers a downstream throw as a RESOLVED `{ ok: false, error }`
 * result, not a rejection: `callRecursive` (`@trpc/server` dist) wraps EVERY
 * middleware/resolver call in its own try/catch and returns the converted
 * error, so `await next()` never rejects on a resolver error. The conversion
 * therefore inspects the RESULT first; the `catch` below is kept only as a
 * safety net for a future tRPC that rejects (and for a middleware that throws
 * synchronously before building a result).
 *
 * Conversion order:
 *   1. Setup-required   → map failureClass → tRPC code, keep payload as `cause`
 *   2. TRPCError        → pass through unchanged
 *   3. SynapError-like  → map statusCode → tRPC code
 *   4. DB domain errors → map to NOT_FOUND / BAD_REQUEST / CONFLICT
 *   5. Coded refusal    → a plain Error whose `code` is a tRPC code key keeps
 *                         that code and its message (`isCodedRefusal`)
 *   6. Unknown          → INTERNAL_SERVER_ERROR
 *
 * Exported so the error-shape seam can be exercised end-to-end without a db or
 * a full server (see `__tests__/setup-required-trpc.test.ts`).
 */
export const errorCatchingMiddleware = t.middleware(async ({ next, ctx }) => {
  try {
    const result = await next();

    // THE LIVE PATH. A capability install that needs a HUMAN before it can
    // apply — a required param missing, or an account not connected — throws a
    // `SetupRequiredError` carrying NO `.code`. tRPC has already converted it
    // to an opaque `INTERNAL_SERVER_ERROR` with the original as `cause`, so
    // inspect `result.error.cause` and rebuild it through the shared
    // `failure-classification` mapping (the SAME 400/412 the Hub REST
    // `POST /capabilities/apply` door returns). The rebuilt error keeps the
    // `SetupRequiredError` as `cause`, which `init-trpc.ts` forwards as
    // `failureClass` / `missingFields` / `connection`.
    if (!result.ok && isSetupRequiredLike(result.error.cause)) {
      throw mapSetupRequiredToTRPC(result.error.cause);
    }

    // Same live path for a typed domain error (steps 3–4 of the order above):
    // tRPC has already wrapped it as `INTERNAL_SERVER_ERROR` with the original
    // as `cause`, so the `catch` below never sees it. Without this, every
    // ConflictError / NotFoundError thrown by a resolver reached the client as
    // an opaque 500 (probed 2026-10-06 through the fetch adapter).
    if (!result.ok && result.error.code === "INTERNAL_SERVER_ERROR") {
      const cause = result.error.cause;
      if (isSynapLikeError(cause)) {
        throw new TRPCError({
          code: statusCodeToTRPCCode(cause.statusCode),
          message: cause.message,
          cause,
        });
      }
      if (isDbDomainError(cause)) throw await mapDbError(cause, ctx);
      // A service's coded refusal (`Object.assign(new Error(msg), { code:
      // "BAD_REQUEST" })`), shared with the Hub REST and MCP doors that read
      // `err.code` themselves: keep its code and its sentence here too.
      if (isCodedRefusal(cause)) throw mapCodedRefusalToTRPC(cause);
    }

    return result;
  } catch (error) {
    // Already a tRPC error — pass through. (Catches the rethrow above too.)
    if (error instanceof TRPCError) throw error;

    // SynapError from @synap-core/core OR @synap-core/types (duck-typed)
    if (isSynapLikeError(error)) {
      throw new TRPCError({
        code: statusCodeToTRPCCode(error.statusCode),
        message: error.message,
        cause: error,
      });
    }

    // Defensive: a setup-required error reaching us by a routing path that
    // bypassed the result inspection above still converts identically.
    if (isSetupRequiredLike(error)) {
      throw mapSetupRequiredToTRPC(error);
    }

    // @synap/database domain exceptions (ProfileNotFoundError, etc.)
    if (isDbDomainError(error)) {
      throw await mapDbError(error, ctx);
    }

    if (isCodedRefusal(error)) {
      throw mapCodedRefusalToTRPC(error);
    }

    // Truly unexpected — the errorFormatter (`init-trpc.ts`) logs it and, in
    // production, replaces this message before it leaves the process.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: error instanceof Error ? error.message : String(error),
      cause: error,
    });
  }
});

/**
 * `kratos:<id>` of a browser session (`presenceSessionKey`, the one
 * derivation of `callerSessionKey`), or null for a session that names none.
 */
function browserSessionKey(session: unknown): string | null {
  const s = session as { id?: unknown; device?: unknown } | null | undefined;
  if (!s || s.device) return null;
  return presenceSessionKey("kratos", typeof s.id === "string" ? s.id : null);
}

/**
 * A person's Kratos session (pod admin in a browser) runs in the scope that
 * lets a typed presence code count (`runAsBrowserPerson`). Only
 * `createContext` sets `sessionKind: "kratos"`; a Hub caller, a key or a
 * device token never does.
 */
const browserPersonMiddleware = t.middleware((opts) =>
  opts.ctx.authenticated && opts.ctx.sessionKind === "kratos"
    ? runAsBrowserPerson(() => opts.next(), browserSessionKey(opts.ctx.session))
    : opts.next()
);

/**
 * A person's own write (approving a proposal, answering an ask, finishing a
 * capture) drops their kept needs-you answers (`attention-share.ts`), so
 * their next count reads the change instead of an answer up to 5 s old. An
 * agent's write does not: it lands within the keep time, and agents write
 * often enough that dropping on each would undo the sharing.
 */
const needsYouDropMiddleware = t.middleware(async (opts) => {
  const result = await opts.next();
  const { userId, agentUserId } = opts.ctx;
  if (opts.type === "mutation" && userId && !agentUserId) {
    attentionShare.dropUser(userId);
  }
  return result;
});

/**
 * Team roles (0597, step 3): the person's roles narrow every scoped read of
 * the request (`access/person-grant.ts`). Entered for a request served over
 * tRPC HTTP; a caller built inside the server inherits its door's.
 */
const personGrantMiddleware = t.middleware((opts) =>
  opts.ctx.authenticated && opts.ctx.userId
    ? runPersonGrantIfServed(opts.ctx.req, opts.ctx.userId, () =>
        // Hidden fields (step 5): the answer of a request served over HTTP
        // leaves masked (`access/hidden-fields.ts`), the outermost call only.
        isServedRequest(opts.ctx.req)
          ? runMaskedExit(
              () => opts.next(),
              async (result) =>
                result.ok
                  ? { ...result, data: await maskAnswer(result.data) }
                  : result
            )
          : opts.next()
      )
    : opts.next()
);

/**
 * Public procedure (no auth required)
 * Base error-catching middleware applied to all procedures, then guest
 * containment: every procedure is built from this one, so a signed-in guest's
 * mutation is refused here whichever router it lives in (see
 * `access/guest-containment.ts`).
 */
export const publicProcedure = t.procedure
  .use(errorCatchingMiddleware)
  .use(guestContainmentMiddleware)
  .use(browserPersonMiddleware);

/**
 * Protected procedure (auth required)
 *
 * Validates Ory Kratos session, then the pod-access floor (report mode, B1:
 * `access/pod-access.ts`). Authorization handled by permissionValidator worker.
 */
export const protectedProcedure = publicProcedure
  .use(async (opts) => {
    const { ctx } = opts;

    if (!ctx.authenticated) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    const userId = requireUserId(ctx.userId);

    logger.debug({ userId }, "Protected procedure - authentication validated");

    return opts.next({
      ctx: {
        ...ctx,
        userId, // Ensure userId is always a string in protected procedures
      },
    });
  })
  .use(podAccessReportMiddleware)
  .use(personGrantMiddleware)
  .use(readOnlyGuardMiddleware)
  .use(needsYouDropMiddleware)
  .use(auditLogMiddleware);

/**
 * The ONE tRPC check at a credential door: a Kratos session, or a Synap app's
 * device session that REALLY authenticated within the step-up window
 * (`utils/device-session.ts` says why). Every procedure that creates, rotates,
 * widens or approves a credential uses it, through `credentialProcedure` or
 * `.use(requireFreshAuthentication)` — derived and enforced by tripwire
 * `credential-doors-refuse-device-session`.
 *
 * A SENSITIVE ACTION (`SENSITIVE_ACTIONS`, keyed by this procedure's path; W3
 * slice 3, founder decision 1) also needs a proof of presence bound to THIS
 * call (`passPresenceForAction`: the path and a digest of the raw input).
 * A valid proof is a stronger step-up than a recent sign-in, so it satisfies
 * the step-up too. One mechanism: a door becomes sensitive by being listed;
 * the tripwire `presence-gate-every-door` classifies every credential door.
 * The gate's PASS rides on `ctx.presencePass`: the service behind the act
 * (`issueKey`, `setAppWriteMode`…) refuses to run without one, so its Hub
 * twins must ask the same gate (`rest/_presence.ts`).
 */
export const requireFreshAuthentication = t.middleware(async (opts) => {
  const path = opts.path;
  // The pass the service behind a sensitive act asks for (null elsewhere).
  let presencePass: PresencePass | null = null;
  if (isSensitiveActionPath(path)) {
    const userId = opts.ctx.userId;
    if (!userId) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }
    const raw = await opts.getRawInput();
    const sent = (raw as { presence?: unknown } | null | undefined)?.presence;
    let proof: PresenceProof | null = null;
    if (sent !== undefined && sent !== null) {
      const parsed = presenceProofSchema.safeParse(sent);
      if (!parsed.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "`presence` is not a proof of presence.",
        });
      }
      proof = parsed.data;
    }
    // Loaded only for a sensitive path: every router imports this module,
    // and the gate's graph (proof checks, Kratos) is theirs only when needed.
    const { passPresenceForAction } =
      await import("./services/presence/gate.js");
    const { verdict, pass } = await passPresenceForAction({
      userId,
      path,
      input: raw,
      proof,
      keyCaller: isKeyCaller(opts.ctx),
    });
    presencePass = pass;
    // A checked proof stands for the step-up; with none (`report`), the
    // step-up still holds.
    if (!verdict) assertFreshAuthentication(opts.ctx);
  } else {
    assertFreshAuthentication(opts.ctx);
  }
  // Only this key is added: the procedure keeps the context its builder
  // narrowed (`userId: string` after protectedProcedure).
  return opts.next({ ctx: { presencePass } });
});

/** Is this path a sensitive action (`SENSITIVE_ACTIONS`)? */
function isSensitiveActionPath(path: string): path is SensitiveActionPath {
  return sensitiveActionReason(path) !== null;
}

/** A caller authenticated by a key (Bearer), not by a person's session. */
function isKeyCaller(ctx: unknown): boolean {
  const c = ctx as { apiKeyId?: unknown; keyType?: unknown } | null;
  return typeof c?.apiKeyId === "string" || typeof c?.keyType === "string";
}

/** A credential door for any signed-in caller: {@link requireFreshAuthentication}. */
export const credentialProcedure = protectedProcedure.use(
  requireFreshAuthentication
);

/** How many candidate workspaces the denial message names before eliding. */
const DENIAL_CANDIDATE_LIMIT = 8;

/**
 * Build the actionable body of a "not a member of that workspace" denial.
 *
 * Why the candidates are safe to disclose: `available` comes from
 * {@link listMemberWorkspaces}, whose only predicate is
 * `workspaceMembers.userId = <caller>`. It can therefore only ever name
 * workspaces the caller is ALREADY a member of — it reveals nothing about a
 * team pod's other workspaces or other members. (This is also why the broader
 * `getUserWorkspaceIds()` is NOT used: it folds in pod_visible/pod_joinable
 * workspaces the caller is not a member of, which would fail this very check.)
 *
 * `rejected` is echoed back because it is the caller's own input, and because
 * the failure mode this exists for — passing a POD id where a WORKSPACE id
 * belongs; both are bare UUIDs — is invisible without seeing which id lost.
 * The pod-id case is only a HINT: a pod cannot know its own Control Plane pod
 * id, so this layer can never confirm it.
 *
 * Exported for tests; the two membership middlewares below are its only
 * production callers.
 */
export function buildWorkspaceDenialMessage(
  rejected: string,
  available: Array<{ id: string; name: string }>
): string {
  if (available.length === 0) {
    return (
      `Access denied to workspace ${rejected} — you are not a member of it, ` +
      `and you are not a member of any workspace yet. Create or join one first.`
    );
  }
  const shown = available.slice(0, DENIAL_CANDIDATE_LIMIT);
  const list = shown.map((w) => `${w.name} (${w.id})`).join("; ");
  const elided = available.length - shown.length;
  return (
    `Access denied to workspace ${rejected} — you are not a member of it. ` +
    `Pass one of your workspaces instead (X-Workspace-Id header, or workspaceId): ` +
    `${list}${elided > 0 ? `; +${elided} more` : ""}. ` +
    `If that id came from pod configuration it may be a POD id, not a workspace id — ` +
    `the two are both bare UUIDs.`
  );
}

/**
 * The one door for the membership denial thrown by `workspaceProcedure` and
 * `podProcedure`. Code stays FORBIDDEN — only the message becomes actionable.
 * The extra query runs ONLY on the already-failing path.
 */
async function workspaceMembershipDenied(
  userId: string,
  workspaceId: string
): Promise<TRPCError> {
  let available: Array<{ id: string; name: string }> = [];
  try {
    available = await listMemberWorkspaces(userId);
  } catch (error) {
    // A denial must stay a denial even if the candidate lookup fails.
    logger.warn(
      { err: error, userId },
      "Could not list member workspaces for denial message"
    );
  }
  return new TRPCError({
    code: "FORBIDDEN",
    message: buildWorkspaceDenialMessage(workspaceId, available),
  });
}

/**
 * The workspace gate, extracted from `workspaceProcedure` so a procedure that
 * must resolve its workspace FROM ITS INPUT (rather than from the ambient
 * `X-Workspace-Id` header) can apply the identical checks afterwards instead of
 * forking them. `playbooks.run` is the first such caller: it derives the run's
 * write workspace from the playbook via `resolvePlaybookRunWriteWorkspace` and
 * then gates on THAT workspace.
 *
 * Checks, in order: membership (with the candidate-listing denial message) and
 * the archived-workspace refusal. Returns the member's role.
 */
export async function assertWorkspaceUsable(
  userId: string,
  workspaceId: string
): Promise<{ role: string }> {
  const membership = await db.query.workspaceMembers.findFirst({
    where: and(
      eq(workspaceMembers.workspaceId, workspaceId),
      eq(workspaceMembers.userId, userId)
    ),
  });

  if (!membership) {
    throw await workspaceMembershipDenied(userId, workspaceId);
  }

  const workspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
    columns: { archivedAt: true },
  });

  if (workspace?.archivedAt != null) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This workspace has been archived.",
    });
  }

  return { role: membership.role };
}

/**
 * Workspace-scoped procedure (auth + workspace required)
 *
 * Automatically validates workspace membership and adds workspaceId to context.
 * All procedures using this will automatically have workspace scoping.
 *
 * Requirements:
 * - User must be authenticated (extends protectedProcedure)
 * - X-Workspace-Id header must be present in request
 * - User must be a member of the workspace
 *
 * After this middleware, ctx.workspaceId and ctx.workspaceRole are guaranteed to be set.
 */
export const workspaceProcedure = protectedProcedure.use(async (opts) => {
  const { ctx } = opts;

  if (!ctx.workspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Workspace ID required. Set active workspace in frontend.",
    });
  }

  // Verify user has access to workspace (membership + not archived) — the ONE
  // derivation, shared with input-resolved-workspace callers.
  const membership = await assertWorkspaceUsable(ctx.userId, ctx.workspaceId);

  logger.debug(
    { userId: ctx.userId, workspaceId: ctx.workspaceId, role: membership.role },
    "Workspace procedure - membership validated"
  );

  return opts.next({
    ctx: {
      ...ctx,
      workspaceId: ctx.workspaceId, // Ensure it's a string (not null)
      workspaceRole: membership.role, // Add role to context for convenience
    },
  });
});

/**
 * Pod procedure (auth + optional workspace)
 *
 * Tolerates workspace-less callers (new users, hydration onboarding, pod-wide reads).
 * If X-Workspace-Id header is present, verifies membership and provides
 * ctx.workspaceRole. If absent, ctx.workspaceId stays null and ctx.workspaceRole
 * is undefined — the procedure body is responsible for deciding whether that's OK
 * (typically: pod-wide profiles (entityScope='pod') work; workspace-scoped don't).
 *
 * Use this for any endpoint that must function during onboarding before a workspace
 * exists, or that operates on pod-wide data (entities, channels, proposals) where
 * the workspace lens is optional.
 */
export const podProcedure = protectedProcedure.use(async (opts) => {
  const { ctx } = opts;

  if (!ctx.workspaceId) {
    return opts.next({
      ctx: {
        ...ctx,
        workspaceId: null as string | null,
        workspaceRole: undefined as string | undefined,
      },
    });
  }

  // The same lens gate as `workspaceProcedure` (membership + not archived).
  const membership = await assertWorkspaceUsable(ctx.userId, ctx.workspaceId);

  return opts.next({
    ctx: {
      ...ctx,
      workspaceId: ctx.workspaceId as string | null,
      workspaceRole: membership.role as string | undefined,
    },
  });
});

/**
 * Pod-admin procedure (auth + pod admin role required)
 *
 * Restricts access to users who are an admin or owner of the pod-admin
 * workspace (the system workspace with settings.systemSlug = 'pod-admin').
 * Used for sensitive system operations: raw DB access, tool execution, event injection.
 */
export const podAdminProcedure = protectedProcedure.use(async (opts) => {
  await assertPodAdmin(opts.ctx.userId);
  return opts.next({ ctx: opts.ctx });
});

/**
 * THE pod-admin check: is `userId` an admin/owner of the pod-admin workspace?
 * Throws `FORBIDDEN` otherwise.
 *
 * Extracted from `podAdminProcedure` (its only body) so a procedure that is
 * NOT wholly pod-admin can still require pod-admin for a SUBSET of its input —
 * `profiles.update` gates its pod-wide fields on an unowned (system/shared)
 * profile this way. One mechanism, two entry points; never a second copy of
 * the membership query. The predicate itself is `isPodAdmin`
 * (`utils/workspace-role.ts`): a FAILED membership read throws through it and
 * never reads as "not an admin".
 */
export async function assertPodAdmin(userId: string): Promise<void> {
  if (!(await isPodAdmin(userId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Pod admin access required",
    });
  }
}

export { t };

/**
 * `t.router`, refusing an entry that is not there yet. tRPC skips an undefined
 * entry without a word, and in the bundle an import circle can build a router
 * before its sub-router exists: the whole sub-router then answers 404 "No
 * procedure found". That took the person's rules out of every AI turn
 * (26 Dec 2026). Thrown at import, so the boot check stops it before a release.
 */
export const router = ((record: Record<string, unknown>) => {
  const missing = Object.keys(record).filter((k) => record[k] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `Router built before its entries exist (import circle): ${missing.join(", ")}`
    );
  }
  return t.router(record as never);
}) as unknown as typeof t.router;
export const middleware = t.middleware as typeof t.middleware;
export const mergeRouters = t.mergeRouters as typeof t.mergeRouters;

/**
 * Workspace mutation procedure (workspace-scoped + trial guard)
 *
 * Same as workspaceProcedure but additionally checks whether the workspace
 * trial has expired (shared pod mode only). Use this for all write operations
 * that should be blocked after trial expiry.
 *
 * Usage:
 *   import { workspaceMutationProcedure } from "../trpc.js";
 *   myRouter = router({
 *     create: workspaceMutationProcedure.input(...).mutation(...)
 *   });
 */
import { trialGuardMiddleware } from "./middleware/trial-guard.js";
export { trialGuardMiddleware };

export const workspaceMutationProcedure =
  workspaceProcedure.use(trialGuardMiddleware);
