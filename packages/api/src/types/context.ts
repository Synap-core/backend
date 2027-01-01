/**
 * Context Types
 *
 * Proper type definitions for tRPC context to avoid `any` types.
 */

/**
 * Database client type
 *
 * Note: Using `any` here to preserve Drizzle's schema inference.
 * Attempting to use PostgresJsDatabase<any> loses the schema generic
 * and breaks db.query.tableName access patterns.
 */
export type DatabaseClient = any;

/**
 * Ory Kratos identity
 */
export interface KratosIdentity {
  id: string;
  traits: {
    email: string;
    name?: string;
    [key: string]: unknown;
  };
}

/**
 * Ory Kratos session
 */
export interface KratosSession {
  identity: KratosIdentity;
  active: boolean;
  expires_at?: string;
  authenticated_at?: string;
  /** How it was authenticated (Kratos); the step-up clock reads it. */
  authentication_methods?: Array<{
    method?: string;
    completed_at?: string;
    provider?: string;
  }>;
  /**
   * Set ONLY when the person came in on a Synap app's device token
   * (`appSessionMiddleware`): the device it was minted
   * for, and when the person last really authenticated for it (`authTime`,
   * the step-up clock). Absent on a Kratos session. Such a session has no
   * `authenticated_at`, so account recovery never counts it as a recent
   * sign-in.
   */
  device?: { id: string; clientId: string; authTime: Date | null };
}

/**
 * User object (simplified from Kratos identity)
 */
export interface User {
  id: string;
  email: string;
  name?: string;
}

/**
 * Full tRPC context
 */
export interface Context {
  db: DatabaseClient;
  authenticated: boolean;
  userId?: string | null;
  user?: User | null;
  session?: KratosSession | null;
  /**
   * What kind of PERSON session `session` is: a Kratos session (browser
   * cookie, X-Session-Token) or a Synap app's device token. Set ONLY by
   * `createContext`, from what the app session gate resolved from the row
   * (`middleware/app-session.ts`); null when there is no session. A credential
   * door takes a `person_device` session only shortly after a real sign-in
   * (`requireFreshAuthentication`, trpc.ts).
   */
  sessionKind?: "kratos" | "person_device" | null;
  req?: Request;
  socketIO?: any; // Socket.IO server instance (type: Server from 'socket.io')
  workspaceId?: string | null; // Workspace ID from X-Workspace-Id header
  /**
   * Project ID from the X-Project-Id header — the cross-cutting PROJECT lens,
   * orthogonal to the workspace lens. Optional narrowing only: it is intersected
   * with the user-access floor, so a stale/forged id can never widen access.
   * `undefined`/`null` = no project narrowing. See `AccessContext.projectLens`.
   */
  projectId?: string | null;
  workspaceRole?: string | null; // User's role in the workspace (set by workspaceProcedure)
  /**
   * Request source — "intelligence" when the request comes from the Intelligence Hub
   * via API key auth. Set automatically by api-key-auth middleware; never set by humans.
   */
  source?: string | null;
  /**
   * Hard flag — true only when authenticated via a hub-protocol scoped API key.
   * Cannot be spoofed by a human JWT session.
   */
  isHubProtocol?: boolean;
  /**
   * Set ONLY by a Hub door that acts as the person (their own app token,
   * past `rejectAgentReviewer`) on the caller context it builds: the session
   * roster of the human doors applies there (`rosterReadFor`). Never set from
   * a request; ignored with an acting agent.
   */
  personRoster?: boolean;
  /**
   * INTERNAL CHANNEL — never from a request or a request body. Set ONLY by the
   * Hub app chat turn door (`POST /api/hub/chat/turns`) on the person context it
   * builds: an app started this turn. The app's grant decided only whether it
   * may start it; the turn itself reads under the person's Synap AI ceiling
   * (`ceilingRequired` on its IS delegation, founder 2 Dec 2026,
   * "chat-turn-grant-model"), and a delegation that cannot be signed refuses
   * the turn instead of falling back to the stored key.
   */
  appTurn?: boolean;
  /**
   * INTERNAL CHANNEL — never from a request or a request body. Set ONLY by the
   * Hub app chat turn door when it has just made the conversation this turn is
   * the first of: the AI service is told, and reads no history back.
   */
  newThread?: boolean;
  /**
   * INTERNAL CHANNEL — never from a request or a request body. Set ONLY by the
   * send-a-line service (`services/send-line`) on the person context it passes
   * to `chat.sendMessage`: the words are stored and delivered, and NO model
   * turn is started or waited on. `answering` is the open question they may
   * answer (an id), or null for "beside it". The send path writes `outcome`
   * (what the owner-reply step did) so the service can say how it was delivered.
   */
  sendLine?: {
    answering: string | null;
    outcome?: {
      ownerReply:
        | import("../services/focus-sessions/session-answer.js").OwnerRoomReplyResult
        | null;
    };
  };
  /**
   * INTERNAL CHANNEL — never from a request or a request body. Set ONLY by the
   * Hub chat turn door, beside `appTurn`, when an OUTSIDE AI (an agent key)
   * started this Synap AI turn (founder decision 4, 19 Dec 2026). Its text is
   * persisted and sent fenced as untrusted data, and its grant
   * (`callerGrant`, null for a key with no grant) bounds the turn with the
   * ceiling (`caller_grant` on the IS delegation).
   */
  outsideAgentTurn?: {
    agentUserId: string;
    /** The agent as a person reads it (the fence's source line). */
    agentName: string;
    callerGrant: import("@synap/database").KeyGrant | null;
  };
  /**
   * The authenticating API key's type (`user_pat` | `service` | `agent` | …) and
   * its workspace binding, threaded from api-key-auth middleware. They let the
   * hub-protocol tRPC surface apply the SAME service-key workspace confinement
   * (resolveConfinedWorkspace) the Hono REST door already applies. NOTE: identity
   * is NEVER relaxed on keyType — a `service` key is self-mintable on this pod
   * (setup.ts `/setup/service` Path 4), so it grants no impersonation right; see
   * `hub-protocol/guard.ts`.
   */
  keyType?: string | null;
  keyWorkspaceId?: string | null;
  /**
   * The agent user ID acting on behalf of this request, when the caller is an
   * AI agent (set from the hub-protocol key's `linkedUserId`). Drives the
   * governance membrane: when present, mutations route through
   * checkPermissionOrPropose (propose instead of auto-apply). Undefined for
   * operator/human-driven requests, which stay synchronous.
   */
  agentUserId?: string | null;
  /**
   * INTERNAL CHANNEL — never from a request. No context factory populates it
   * and there is no wire passthrough. **Keep it that way** — a ctx factory that
   * ever read this from a header or input would hand any caller an "assume my
   * write is already approved" primitive.
   *
   * ⚠️ CORRECTED 2026-09-07. This docblock previously said "set ONLY by
   * `applyProposalApproval`'s composite caller … it arrives solely from that
   * internal object literal." That was FALSE on the day it was written. There
   * are TWO producers, and the omission mattered because the field is read as a
   * security carve-out (below), so the comment understated where that carve-out
   * applies:
   *   · `routers/proposals/apply-approval.ts` — the approval composite caller.
   *   · `services/capture-agent/submit-capture-graph.ts` — the capture
   *     auto-apply composite caller (its existence is asserted by
   *     `__tripwires__/capture-graph-governance-linkage.test.ts`).
   *
   * THE INVARIANT, stated so a third producer knows what it is signing up to:
   * set this ONLY from an internal caller that has ALREADY obtained a
   * governance decision for the write it is about to make. It means "a decision
   * exists for this", not merely "an internal caller made this".
   *
   * Two load-bearing meanings:
   *  · PROVENANCE — stamped as `source_proposal_id`, the JOIN that recovers the
   *    APPROVER via `proposals.reviewedBy`.
   *  · "this write is ALREADY APPROVED" — `relations.create` reads it to skip
   *    re-entering the governance membrane. Without that skip the ladder falls
   *    to `propose` (relation.create is not in DEFAULT_AUTO_APPROVE) and the
   *    edge is silently never created while the receipt reports it linked.
   *    `playbooks.run` reads it the same way (set by the `playbook/run`
   *    executor): it gates on the APPROVER, while its `agentUserId` input
   *    still owns the session.
   *
   * Declared here rather than cast at each reader: it was read through
   * `(ctx as { governanceProposalId?: string })` in seven places across three
   * files, one of which now guards the security fix above — so renaming the
   * field would have broken all seven with ZERO typecheck signal.
   */
  governanceProposalId?: string;
  /**
   * INTERNAL CHANNEL — never from a request (`createContext` never sets it).
   * A door that materializes an IMPORT graph (the approval of a proposal
   * carrying `PROJECT_PLACEMENT_EXPLICIT_ONLY`, `/import/apply`) sets it so
   * `entities.create` resolves project placement with `explicitOnly`: a record
   * files into a project only when its op named one, never into the project of
   * `ctx.sessionId` (the import's run inherits its parent's project; a vault
   * import of 31 records leaked into the founder's real project, finding
   * 53961544). Absent everywhere else: an agent's own capture still files into
   * its session's project.
   */
  projectPlacementExplicitOnly?: true;
  /**
   * INTERNAL CHANNEL — never from a request (`createContext` never sets it).
   * Set to `derived` by the approval of a graph whose stored session the pod
   * only guessed (`storedSessionSource`): `entities.create` then files nothing
   * into that session's project. The session itself still groups the records.
   */
  sessionSource?: "derived";
  /**
   * INTERNAL CHANNEL — never from a request (`createContext` never sets it).
   * A server door that composes a run's input itself, from what it already
   * floored for the caller, sets it before calling `automations.trigger`:
   * the channel re-run (`signal.ts`: an automation that fires for the
   * channel, over that channel) and Allow running a blocked run again
   * (`access-requests.ts`: that run's own subject). The trigger door accepts
   * exactly these values from a member who is not the automation's owner
   * (`assertRunInputAllowed`): they gave no input of their own. Anything else
   * in the input stays the owner's to give.
   */
  runInputFromDoor?: {
    subjectEntityId?: string | null;
    payload?: Record<string, unknown>;
  };
  /**
   * INTERNAL CHANNEL — never from a request (`createContext` never sets it).
   * A proposal executor calling a router through `createCaller` sets it when
   * `applyProposalApproval` already checked the proof of presence for this
   * approval, so the procedure does not ask again (`proofCheckedByApproval`,
   * `utils/presence-input.ts`). The tripwire `presence-gate-every-door` pins
   * which files set it.
   */
  presenceChecked?: "applyProposalApproval";
  /**
   * INTERNAL CHANNEL — never from a request. An approval executor replaying an
   * agent's create sets it to the agent that wrote the proposal: the row
   * records it as its actor. Governance never reads it (the replay carries no
   * `agentUserId`, so it applies instead of proposing again).
   */
  approvedAuthorAgentUserId?: string | null;
  /**
   * The message ID that triggered this hub-protocol request.
   * When set, proposals created during this request are linked to this message.
   */
  sourceMessageId?: string | null;
  /**
   * Session ID that triggered this hub-protocol request.
   * When set, proposals created during this request are linked to this session.
   */
  sessionId?: string | null;
  /**
   * `"sync"` when this request materializes a bulk mirror of an external source
   * (a connection sync, or the approval of its grouped import). Forwarded by the
   * entity/relation doors onto the fact they owe, so event automations skip
   * the fan-out unless they opted in (`triggerConfig.includeSyncOrigin`).
   * INTERNAL composite-caller channel — createContext never sets it from HTTP.
   */
  origin?: "sync";
  /**
   * INTERNAL CHANNEL, never from a request (`createContext` never sets it): the
   * `source` key of the `entity.create` fact this door owes. `capture.execute`
   * sets it, so a rule can fire on captured records only.
   */
  factSource?: "capture";
  /**
   * The enclosing session revert pass (`revertSession`), so each per-proposal
   * `proposals.revert` in that pass tolerates the pass's OWN `updated_at` bumps.
   * INTERNAL composite-caller channel — createContext never sets it from HTTP,
   * and it is never read from procedure input: a client must not be able to
   * exempt entities from the edit check.
   */
  revertPass?: import("../services/reversibility/safe-revert.js").RevertPass;
  /**
   * The open-PR read of the enclosing needs-you read (`readAttention`,
   * `sharedOpenPrRead`), so `proposals.groups` classifies its pending rows
   * from the SAME one read the owed half and the clusters' order use.
   * INTERNAL composite-caller channel — createContext never sets it from HTTP.
   */
  openPrRead?: import("../services/dev-loop/open-pr-blocking.js").OpenPrBlockingRead;
  /**
   * INTERNAL CHANNEL — never from a request. Set by a read that must see the
   * writes made just before it (a KPI graded on `attention.count` right after
   * its run's own writes: `measure-check-read.ts`): the needs-you read then
   * computes afresh instead of answering from a kept one
   * (`services/signals/attention-share.ts`).
   */
  freshAttention?: true;
  /**
   * INTERNAL CHANNEL, never from a request. Set by the reader that fills the
   * stored needs-you list (`readNeedsYouForStore`): `proposals.groups` and
   * `notifCenter.list` then answer their whole list, read in bounded pages
   * (`utils/pages-by-id.ts`), not one page of it. A door never sets it: a
   * person's or an agent's reply stays a page.
   */
  wholeList?: true;
}
