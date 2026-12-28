/**
 * Canonical orientation / discovery service.
 *
 * ONE place that shapes the "lens map" an agent sees at session start:
 * workspaces (operational domains) + projects (cross-cutting initiatives) +
 * a representative profile sample + identity. Every entry point — the MCP
 * `synap_orient` tool, the Hub REST `GET /orient` route, and the CLI `orient`
 * command — routes through here so the disclosure never drifts.
 *
 * Disclosure (the good defaults the CLI already had, now shared):
 *   - detail:'light' (default) — names / ids / domain / live entity counts,
 *     onboarding trimmed to its `goal` line.
 *   - detail:'full' — adds workspace descriptions, the FULL onboarding spec,
 *     per-workspace profile lists (the old CLI `--details` fanout), the flat
 *     profile sample, and every workspace including the empty ones.
 *
 * ── WHY LIGHT SUBTRACTS (2026-09-05) ──────────────────────────────────────
 * Orient is the FIRST call of every session, so its payload is the agent's
 * whole first impression of the pod. Measured live, light was dominated by
 * INVENTORY rather than briefing: 26 profile rows (a schema listing that the
 * profile-listing tool already serves on demand), 4 workspaces holding zero
 * entities, and a `description` that was a rendering of the `domain` field
 * sitting on the same row ("Domain: personal" on 9 of 14). None of it helps
 * an agent decide where to write. Light now carries only what shapes the next
 * action; `detail:'full'` keeps returning everything, unchanged — which is
 * what makes the subtraction safe rather than lossy.
 */

import type { PodScopeText } from "@synap-core/types/pod-purpose";
import type { OwedByPerson } from "./owed-by-person.js";
import type { LooseEnds } from "./loose-ends.js";
import type { LibraryHealth } from "@synap-core/types/imports";
import type { SessionsOwingGrade } from "../focus-sessions/session-nudges.js";
import type { GoalRollup, ScopeRollup } from "../status/status-rollup.js";
import type { StatusOfAnswer } from "../status/status-read.js";
import type { StatusOfInclude } from "@synap-core/types/units";
import {
  db,
  entities,
  projects,
  workspaces,
  workspaceMembers,
  eq,
  and,
  or,
  isNull,
  inArray,
  drizzleSql,
  profileSlugScopeCondition,
} from "@synap/database";
import { readSpaceBrief, type SpaceBrief } from "@synap-core/types/space-brief";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import {
  hydrateUsedWorkspaces,
  listWorkspacesUsedByProjects,
  type UsedWorkspaceRef,
} from "../../utils/project-workspace.js";
import {
  getUserAccessibleWorkspaceIds,
  type HubProtocolCaller,
} from "../../routers/hub-protocol/rest/_shared.js";
import {
  formatTeamRosterBlock,
  loadTeamRosterForCapture,
} from "../team-roster-context.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import {
  resolveProfileDescription,
  resolveProfileIcon,
} from "../../utils/profile-presentation.js";
import { loadEntityUsage, usageByWorkspace } from "./usage-aggregate.js";
import {
  isDomainHomeWorkspace,
  type WorkspaceHomeSignals,
} from "../../lib/routing-candidates.js";
import { buildStartHere, readRankedLensProfiles } from "./start-here.js";
import {
  readPendingReviewState,
  type PendingReviewState,
} from "./pending-review.js";
import {
  buildSpaceBrief,
  resolveSpacePurpose,
  spacePurposeLine,
  type BuiltSpaceBrief,
} from "./space-brief.js";
import { readSpaceContractShared } from "../space-contract/space-start-read.js";
import {
  buildSpaceStart,
  type SpaceStart,
} from "../space-contract/space-start.js";
import type { SpaceContract } from "../space-contract/space-contract.js";
import { createLogger } from "@synap-core/core";
import {
  ONE_SPACE_PER_DOMAIN_REFLEX,
  ONE_SPACE_PER_DOMAIN_RULE,
} from "../one-space-per-domain.js";
import { isHiddenAsArchived } from "../../utils/workspace-archived.js";
import { clip } from "../../utils/section-excerpt.js";

const logger = createLogger({ module: "discover" });

/** Orient waits this long for the contract; then `start` says it took too long. */
const CONTRACT_ORIENT_TIMEOUT_MS = 2_500;

export type DiscoverDetail = "light" | "full";

/**
 * The ONE skill orient points at for concept depth. Constant, ~40 bytes: the
 * lens model is taught by the per-conversation instructions + this skill, never
 * re-taught in every orient response. A skill SLUG, not a tool name — tool
 * names are rewritten per door (`synap_x` / `pod__x`), slugs are not.
 */
export const ORIENT_LEARN_MORE_SKILL = "system/synap/lenses";

/** A briefing section that could not be read — never folded into "none". */
export interface StartHereUnavailable {
  status: "unavailable";
}

/**
 * The briefing orient LEADS with (founder decision D4 + research F2,
 * 2026-09-14): dynamic state only, in the order an agent should act on it —
 * pending review FIRST.
 */
export interface StartHere {
  /**
   * What this pod is FOR (R4, `podScopeText`): personal, or a team pod for
   * one company. FIRST, because it decides what belongs here at all, and a
   * client that drops the MCP `instructions` reads it only here.
   */
  pod: PodScopeText | StartHereUnavailable;
  pendingReview:
    | {
        count: number;
        oldestDays?: number;
        /** Deep link to the OLDEST pending proposal (the one to review first). */
        oldestLink?: string;
        /**
         * What the count covers: `authored` = proposals filed by this user or
         * an agent they own. The user's review queue may hold more from others.
         */
        lens: "authored";
        /**
         * Untouched durable proposals (7+ days) moved to Review later — NOT in
         * `count`. Absent when none.
         */
        reviewLater?: number;
      }
    | StartHereUnavailable;
  /**
   * Open BLOCKER-class `finding` entities — known defects in Synap itself the
   * agent is about to walk into. Pod-wide (findings are a pod-scoped kind, and
   * a broken door is not a fact about the caller's workspace lens). Each row
   * carries its own `surface` so the agent can match it against the door it is
   * about to use; orient runs before that door is chosen, so it cannot filter.
   */
  openFindings:
    | {
        /** Blocker-severity rows returned below — NOT all open findings. */
        count: number;
        /** True when `count` hit the read cap — "at least this many". */
        countIsLowerBound: boolean;
        /**
         * The severity `count`/`items` are filtered to. Stated so a reader can
         * never mistake this page for the whole set (finding 14005d59).
         */
        severity: "blocker";
        /** Open findings at ANY severity — the dedup denominator. */
        openTotal: number;
        items: Array<{
          id: string;
          /** `entities.title` is nullable — reported as null, never as "". */
          title: string | null;
          link: string;
          /** The door it was hit on (mcp, ask, capture…), or null if unset. */
          surface: string | null;
          /** What to do in the meantime, verbatim from the finding. */
          workaround: string | null;
        }>;
      }
    | StartHereUnavailable;
  /**
   * What the PERSON owes — owed slots (questions, decisions, hand-backs only
   * they can do), one row per session, newest first, each naming where the
   * person finds it (`needs-you` / `proposed`). Raise these with the person.
   * NOT `handedToYou`, which is the other direction (work handed to this
   * agent). See `owed-by-person.ts`.
   */
  owedByPerson: OwedByPerson | StartHereUnavailable;
  openSessions:
    | {
        count: number;
        /** True when `count` hit the read cap — "at least this many". */
        countIsLowerBound: boolean;
        newest?: { id: string; goal: string | null; startedAt: string | null };
      }
    | StartHereUnavailable;
  /**
   * The OPEN GOALS (tracks in a live status) the caller can see — the
   * project's when orient is scoped to one (`lens: "project"`), else pod-wide.
   * Newest activity first; `items` names the first few, `count` is capped
   * (`countIsLowerBound`). Work that serves one is filed into it with
   * `trackId` (`howTo`).
   */
  openGoals:
    | {
        count: number;
        countIsLowerBound: boolean;
        lens: "project" | "pod";
        items: Array<{
          id: string;
          name: string;
          status: string;
          projectId: string;
          /**
           * What "done" looks like — `null` when unsaid. Light cuts it at
           * {@link LIGHT_ROW_PROSE_MAX} chars (`truncated`, `more`).
           */
          endState: string | null;
          /** Light only, and only when `endState` was cut. */
          truncated?: true;
          /** With `truncated`: the read that returns it whole. */
          more?: string;
          /** How many criteria it declares (0 = a lasting goal). */
          criteria: number;
          /** Where it stands: since when, its work per category, moves, waits. */
          rollup: GoalRollup | StartHereUnavailable;
        }>;
        /** The window `rollup.moved` counts over. */
        rollupWindowDays: number;
        howTo: string;
      }
    | StartHereUnavailable;
  /**
   * What a person's wish can start: the goal templates the caller may use, as
   * "name: what it is for", and how many playbooks. `howTo` names the call
   * that finds the one that fits (`services/playbooks/startable.ts`). Absent
   * when there is nothing to start.
   */
  couldStart?:
    | {
        howTo: string;
        goals: string[];
        moreGoals?: number;
        playbooks: number;
      }
    | StartHereUnavailable;
  /**
   * Where the PINNED space or project stands (present only when orient is
   * pinned): things and work per category, moves this week, the stuck things,
   * what waits. See `services/status/status-rollup.ts`.
   */
  statusRollup?: ScopeRollup | StartHereUnavailable;
  /**
   * The answer to `statusOf`: where each asked id stands (present only when
   * asked). See `services/status/status-read.ts`.
   */
  statusOf?: StatusOfAnswer[] | StartHereUnavailable;
  /**
   * Open sessions the person HANDED TO THIS AGENT (the agent is on the
   * session's roster — e.g. relay Capture "Give to agent"), newest first, then
   * the ones that went `stale` in the last `HANDED_STALE_RESUME_DAYS` days.
   * Never a session the agent started itself. Present only when an agent
   * calls; a pull-only agent learns about work it was given HERE, since
   * nothing can wake it.
   */
  handedToYou?:
    | {
        count: number;
        countIsLowerBound: boolean;
        /**
         * The words of each role an item names (`items[].role.slug`), ONCE
         * per slug: the instructions to wear and the skills to load.
         * `available: false` = the person can no longer wear it (archived):
         * no instructions. Absent when no item names a readable role.
         */
        roles?: Record<
          string,
          { instructions: string | null; skills: string[]; available: boolean }
        >;
        items: Array<{
          id: string;
          goal: string | null;
          startedAt: string | null;
          /**
           * When THIS agent was last put on the session's roster (ISO, pod
           * clock): the add that put it there (a hand-off, `addAgentId`, a
           * roster set that brought it), else the session's start. A roster
           * patch that keeps it never moves it. Absent on an older pod.
           */
          handedAt?: string;
          /**
           * When the newest INPUT for this agent reached the session (ISO, pod
           * clock): an answer of the person (in Synap, or relayed by another
           * of their agents), their words in its room, a hand-off post from
           * another session, a decided proposal filed under it. Null when
           * none. A worker whose run of it ended before this starts it again
           * (`session-signal-at.ts`). Absent on an older pod.
           */
          signalAt?: string | null;
          /**
           * The ROLE this agent was handed the work in (a personality the
           * person can wear, `hand-role.ts`): wear its instructions and load
           * its skills (`roles[slug]`) for this session. Absent when the hand
           * named none. `status: "unavailable"` = the roles could not be
           * read: the slug is known, its words are not.
           */
          role?:
            | { slug: string; label: string }
            | { slug: string; status: "unavailable" };
          /**
           * A stale session: continue its existing conversation, never
           * launch it fresh (with no record of one, launch nothing).
           */
          resume?: true;
          /** With `resume`: its last activity (ISO); null when unmeasured. */
          quietSince?: string | null;
        }>;
      }
    /**
     * The agent is BOUND for dispatch: the pod hands it work through its
     * provider (THE route, reach 'dispatch'), never by pull. Nothing is listed
     * — a pulling worker for it must stop, or the same work would run twice.
     */
    | { status: "bound" }
    /**
     * A person PAUSED this agent: it takes no new work until resumed. A worker
     * idles (keeps polling) rather than launching anything. Its keys still work.
     */
    | { status: "paused" }
    | StartHereUnavailable;
  /**
   * The CALLING AGENT's own leftovers (W-B2): sessions it opened idle over a
   * week, asks it left owed on its ended sessions, its proposals pending over
   * a week, automations it made that never fired — each row with the call
   * that ends it. Present only when an agent calls. See `loose-ends.ts`.
   */
  looseEnds?: LooseEnds;
  /**
   * Open sessions the caller OWNS whose criteria are not all graded —
   * "grade with evaluate_session before you say done". Bounded read; the lens
   * is stated on the value (`owned-open`).
   */
  sessionsOwingGrade: SessionsOwingGrade | StartHereUnavailable;
  /** Most-used kinds (not roles), blended rank — the SAME rank discover lists by. */
  topKinds:
    | Array<{
        slug: string;
        name: string;
        entityCount: number;
        lastActivityAt: string | null;
        rank: number;
      }>
    | StartHereUnavailable;
  /** Runnable actions from the shared runnable projection. */
  actions:
    | {
        count: number;
        /** First three runnable action labels. */
        examples: string[];
        /** The lens the count was read at: a workspace id, or "pod". */
        lens: string;
      }
    | StartHereUnavailable;
  /**
   * The person's Library (what they KEEP, capture-vs-library decision, wave L5): items not
   * read yet, groups waiting to be built, the oldest wait. State, not a queue —
   * there is no inbox counter to clear. `library.health` is the same read.
   */
  library: LibraryHealth | StartHereUnavailable;
  /** `skill` = concept depth; `writing` = title rules + knowledge routing. */
  learnMore: { skill: string; writing: string };
  /**
   * The standing ask, carried by the pod rather than by a prompt: file what
   * broke before you finish. Constant text — it is an INSTRUCTION, not state,
   * and it is here because `orient` is the one door every agent already calls.
   * See the construction site in `start-here.ts` for why a playbook cannot do
   * this job.
   */
  beforeYouFinish: string;
}
export type DiscoverScope = "workspaces" | "projects" | "profiles";

const ALL_SCOPES: DiscoverScope[] = ["workspaces", "projects", "profiles"];

/**
 * A pinned `workspaceId` the caller cannot see. Thrown — never returned as an
 * empty success, which is the lie this class exists to prevent: orient is the
 * agent's FIRST call, so "0 workspaces" reads as "the pod is empty" and the
 * agent goes on to re-create data that already exists.
 *
 * Deliberately does NOT distinguish "no such workspace" from "exists but not
 * yours": we never load the row, and telling them apart would hand any caller
 * an existence oracle for workspace UUIDs. One condition, one message.
 */
export class WorkspaceNotAccessibleError extends Error {
  readonly code = "workspace_not_accessible";
  readonly workspaceId: string;
  constructor(message: string, workspaceId: string) {
    super(message);
    this.name = "WorkspaceNotAccessibleError";
    this.workspaceId = workspaceId;
  }
}

/**
 * Build the not-accessible error, naming the workspaces the caller DOES have.
 *
 * Ordering is load-bearing: the recovery advice comes BEFORE the workspace
 * list because the MCP error door (`mcp/tool-errors.ts`) truncates messages at
 * 500 chars — truncation must eat the tail of the list, never the fix.
 */
async function workspaceNotAccessible(
  workspaceId: string,
  accessibleIds: string[]
): Promise<WorkspaceNotAccessibleError> {
  const rows = accessibleIds.length
    ? await db
        .select({ id: workspaces.id, name: workspaces.name })
        .from(workspaces)
        .where(inArray(workspaces.id, accessibleIds))
    : [];
  const advice =
    `Workspace ${workspaceId} isn't accessible to you (it may not exist, or isn't shared with you). ` +
    `This pin — not an empty pod — is why nothing came back. ` +
    `If it came from your MCP URL's ?workspaceId= pin, that pin applies to every call: fix or remove it there. ` +
    `Otherwise retry without workspaceId. `;

  if (!rows.length) {
    return new WorkspaceNotAccessibleError(
      `${advice}You have no accessible workspaces.`,
      workspaceId
    );
  }

  // Fit whole entries inside the MCP door's 500-char cap rather than a guessed
  // count: a mid-UUID truncation would hand the agent an id it might copy.
  // Entries are dropped whole, and the remainder is always accounted for.
  const BUDGET = 500 - advice.length - "Yours: , +99 more.".length;
  const shown: string[] = [];
  let used = 0;
  for (const w of rows) {
    const entry = `${w.name.slice(0, 32)} (${w.id})`;
    if (used + entry.length + 2 > BUDGET) break;
    shown.push(entry);
    used += entry.length + 2;
  }
  const more =
    rows.length > shown.length ? `, +${rows.length - shown.length} more` : "";
  const yours = shown.length
    ? `Yours: ${shown.join(", ")}${more}.`
    : `You have ${rows.length} workspace(s) — retry without workspaceId to list them.`;

  return new WorkspaceNotAccessibleError(advice + yours, workspaceId);
}

interface DiscoverOptions {
  detail?: DiscoverDetail;
  scope?: DiscoverScope[];
  workspaceId?: string;
  projectId?: string;
  /** Ids to answer "where does it stand" for (`startHere.statusOf`). */
  statusOf?: string[];
  /** What each `statusOf` answer carries beyond its status (`include`). */
  statusOfInclude?: readonly StatusOfInclude[];
  /**
   * Include the lens-model concept prose in `note`. Implied by detail:'full'.
   * Off by default: the concept is taught once per conversation (instructions
   * + the `system/synap/lenses` skill), not on every orient call.
   */
  explain?: boolean;
}

export interface DiscoverParams extends DiscoverOptions {
  /** A hub-protocol caller (for profiles.listProfiles). Built by the call site. */
  caller: HubProtocolCaller;
  userId: string;
  /** The caller's auth scopes — echoed to `me.scopes` (NOT the section filter). */
  authScopes: string[];
  /**
   * The AGENT principal calling (an agent key), if any — `startHere.
   * handedToYou` lists the open sessions the person handed to it, then the
   * ones that went `stale` inside `HANDED_STALE_RESUME_DAYS`, marked `resume`.
   * Omit for a person's own orient.
   */
  agentUserId?: string | null;
}

/**
 * A profile in the orient sample. Carries the Kind + Facets discriminator so an
 * agent can tell a primary type (kind) from an attachable role (facet) at
 * orient time, before it lists profiles or creates entities.
 */
interface ProfileSample {
  slug: string;
  name: string;
  profileKind: "kind" | "role";
  applicableKinds?: string[] | null;
  /** Visibility — who can use the type (system|shared|workspace|user). */
  scope?: string | null;
  /** Placement — where its entities live (pod|workspace). */
  entityScope?: string | null;
  /** From `uiHints.description` — see `utils/profile-presentation.ts`. */
  description?: string | null;
  /** From `uiHints.icon` — see `utils/profile-presentation.ts`. */
  icon?: string | null;
}

interface DiscoverWorkspace {
  id: string;
  name: string;
  /** Operational-domain label: settings.workspaceSubtype ?? workspaceType. */
  domain: string | null;
  entityCount: number;
  /**
   * Present (and `false`) only when this workspace may NOT hold domain
   * entities — an admin/agent/operational surface (`isDomainHomeWorkspace`).
   * Listed anyway: a type is a property, not a filter. Absent = accepts.
   */
  acceptsEntities?: false;
  /**
   * Present (and `false`) only for an agent whose person is not a member: the
   * agent cannot write here until an owner of the space adds that person.
   * Absent = a member (or a person's own orient).
   */
  joined?: false;
  /**
   * Present (and `true`) only on a PINNED archived space — unpinned, an
   * archived space is not listed at all (`isHiddenAsArchived`).
   */
  archived?: true;
  /**
   * The stored brief, read through THE reader (`readSpaceBrief`): light
   * carries `{ goal }` only; full, the whole normalized brief.
   */
  onboarding?: SpaceBrief;
  /**
   * When-to-use for this domain. Full detail uses workspace.description;
   * light uses description or onboarding.goal so agents place work without
   * detail:full. Never invent product names — only live workspace metadata.
   */
  description?: string | null;
  /** full only — this workspace's profiles (slug + name + kind). */
  profiles?: ProfileSample[];
}

interface DiscoverProject {
  id: string;
  name: string;
  /** Light cuts it at {@link LIGHT_ROW_PROSE_MAX} chars (`truncated`, `more`). */
  description: string | null;
  /** Light only, and only when `description` was cut. */
  truncated?: true;
  /** With `truncated`: the read that returns it whole. */
  more?: string;
  status: string | null;
  workspaceId: string | null;
  homeWorkspace: string | null;
  /** INDEX: domains this engagement runs through (project --uses--> workspace). */
  usedWorkspaces: UsedWorkspaceRef[];
}

/**
 * Prompt-facing team roster (no emails). Same OUR TEAM context capture
 * injects into structure — agents that orient get it without a second call.
 */
export interface DiscoverTeamRoster {
  instructionBlock: string | null;
  /** Dedup aliases (names/handles) — emails stripped for prompt safety. */
  names: string[];
  members: Array<{ displayName: string; personId?: string | null }>;
}

export interface DiscoverResult {
  /** The briefing — first key on the wire, pending review first inside it. */
  startHere: StartHere;
  /**
   * The pinned space's brief (purpose, persona, expertise, collect, the kinds
   * that live there, its playbooks) — present only when orient was called
   * with a workspaceId. See `space-brief.ts`.
   */
  brief?: BuiltSpaceBrief | { status: "unavailable" };
  /**
   * The pinned space's CONTRACT (what the space is: objects and their paths,
   * rules and their readers, side spaces, surfaces, governance, automations),
   * derived from existing reads: `services/space-contract`. Present only on a
   * `detail: "full"` orient pinned to a space; `{ status: "unavailable" }`
   * when the derivation itself failed (each field also names its own state).
   */
  contract?: SpaceContract | { status: "unavailable"; error: string };
  /**
   * The pinned space's START BLOCK (L2): the small, never-trimmed read of what
   * to do first: purpose, the path of the main object and who moves each step,
   * what waits on a person, rules with their readers, always-on skills, side
   * spaces. Derived from the same contract as `contract`, each part marked
   * derived / missing / unavailable. Present on any orient pinned to a space
   * that lists workspaces; `{ status: "unavailable", error }` when the
   * derivation failed (never an empty block).
   */
  start?: SpaceStart | { status: "unavailable"; error: string };
  me: { userId: string; scopes: string[] };
  detail: DiscoverDetail;
  projects: DiscoverProject[];
  projectCount: number;
  workspaces: DiscoverWorkspace[];
  /** Workspaces ACTUALLY LISTED above (light hides empty ones — see below). */
  workspaceCount: number;
  /**
   * Empty domains hidden from the light list. Reported, never silently
   * swallowed: orient's whole failure mode is absence reading as emptiness.
   * Omitted when zero, and always zero under detail:'full'.
   */
  hiddenEmptyWorkspaceCount?: number;
  /**
   * Representative profile sample from the pinned / first workspace.
   * FULL only — or when the caller explicitly asked for scope:['profiles'].
   * The schema inventory is what the profile-listing tool is for; repeating it
   * on every session bootstrap paid ~26 rows × 6 fields for nothing.
   */
  profiles?: ProfileSample[];
  /**
   * Durable user model, as prose — the person, not the building. Sourced from
   * validated / high-confidence `user_observation` entities (the same rows the
   * IS bootstrap injects as "What I Know About You"). ABSENT when there are
   * none: an empty scaffold would teach the agent the pod knows nothing.
   */
  who?: string;
  /**
   * Pending-review backlog, omitted when empty. Surfaced here because the queue
   * is invisible to recall AND to dedup: unreviewed work reads as missing and
   * gets duplicated, and a pending template update keeps its capabilities off.
   */
  pendingReview?: { count: number; oldestDays: number; reviewLater: number };
  note: string;
  /**
   * Internal team for the pinned / sample workspace. Omitted when empty.
   * No emails — display names + person ids only.
   */
  teamRoster?: DiscoverTeamRoster;
}

/** The parts of a {@link DiscoverResult} that `briefing: false` leaves out. */
type BriefingPart =
  "startHere" | "start" | "who" | "pendingReview" | "teamRoster";

/**
 * A `briefing: false` answer: the map without the briefing, marked so the
 * absence is read as "not asked", never as "nothing waits".
 */
export type DiscoverMap = Omit<DiscoverResult, BriefingPart> & {
  briefing: false;
};

/** What the implementation builds: either answer. */
type DiscoverAnswer = Omit<DiscoverResult, "startHere"> & {
  startHere?: StartHere;
  briefing?: false;
};

/** Take listProfiles's `{ profiles }` shape → a light slug+name+kind list. */
function trimProfiles(res: unknown): ProfileSample[] {
  const list = ((res as { profiles?: unknown }).profiles ?? []) as Array<{
    slug?: string;
    name?: string;
    displayName?: string;
    profileKind?: "kind" | "role";
    applicableKinds?: string[] | null;
    scope?: string | null;
    entityScope?: string | null;
    uiHints?: unknown;
  }>;
  return list.flatMap((p) =>
    p.slug
      ? [
          {
            slug: p.slug,
            name: p.displayName ?? p.name ?? p.slug,
            // Kind + Facets discriminator (defaults to "kind" for legacy rows).
            profileKind: p.profileKind ?? "kind",
            applicableKinds: p.applicableKinds ?? null,
            // Visibility (who can see) + placement (where entities live).
            scope: p.scope ?? null,
            entityScope: p.entityScope ?? null,
            description: resolveProfileDescription(p),
            icon: resolveProfileIcon(p),
          },
        ]
      : []
  );
}

/**
 * The lens-model CONCEPT prose — served only on detail:'full' or explain:true.
 *
 * It used to ride in EVERY orient response (~1,000 static chars), even though
 * the comment on `buildNote` said the model is "taught once in the agent
 * prompt, not re-taught per call" (measured 2026-09-14: the lens model was
 * taught five times per MCP session). The concept now lives in the
 * per-conversation instructions + the `system/synap/lenses` skill; this copy is
 * the on-request version.
 */
function lensConceptNote(projectCount: number): string {
  return (
    `WRITE by kind/profile (+ roles as facets when known) — omit workspaceId unless deliberately pinning; ` +
    `server places via installed profile metadata (never invent a workspace name). ` +
    `Unless you pin workspaceId, a session's space comes from its playbook, subject, parent session, project or your focus. ` +
    `READ by name/id/role across everything you can access; pass workspaceId only to narrow a list. ` +
    (projectCount > 0
      ? // The project lens is the half agents never reach for. Measured: project
        // is set on ~7% of proposals and 0% of channels, while the SAME agents
        // place a workspace on essentially everything — because the workspace
        // lens is sticky (`set_workspace_focus`) and the project lens was not.
        // So SAY it is choosable, say it STICKS, and say the one thing that
        // makes project different from workspace: guessing it grants access.
        `A project is the home of all the work on a big thing, opened once, for ` +
        `as long as there is work — a thing has one workspace ` +
        `but can belong to several projects. Pin it with set_project_focus and ` +
        `every later write inherits it; pass projectId to narrow a read. NEVER ` +
        `infer a project from content — filing work into one grants access to ` +
        `its members, so unset is the correct answer when nobody said. `
      : ``) +
    `If a domain is missing for the job, propose installing/attaching a template — do not invent workspaces. ` +
    ONE_SPACE_PER_DOMAIN_RULE
  );
}

/**
 * The lens-map guidance note. Dynamic (counts) + action-oriented; the lens
 * model itself is taught once per conversation (instructions + the lenses
 * skill), and repeated here only on request — see `lensConceptNote`.
 */
function buildNote(
  projectCount: number,
  workspaceCount: number,
  pending:
    { count: number; oldestDays: number; reviewLater: number } | undefined,
  opts: { light: boolean; hiddenEmpty: number; explain: boolean }
): string {
  // ── THE REVIEW QUEUE, SURFACED AT THE ONE CALL EVERY SESSION MAKES ─────────
  // Live dogfood (2026-07-24) proved the review queue is a uniform BLIND SPOT:
  // `ask` does not recall pending proposals, capture's dedup does not see them,
  // and `resolve_identity` answered match:"none" for a company sitting in TWO
  // pending proposals. So an unreviewed queue makes the pod amnesiac about its
  // own recent work AND mechanically drives the next agent to duplicate it.
  //
  // Worse, the queue gates the PLATFORM: a workspace-template update carrying
  // the user's `exa` capability sat unreviewed for days, so an agent correctly
  // reported the capability as unavailable — it was, pending one click.
  //
  // Indexing pending proposals into recall/dedup is the real fix. This is the
  // cheap half: `orient` is the mandated first call of every session, so naming
  // the backlog here turns every session start into a review nudge.
  const queue =
    pending && pending.count > 0
      ? `⚠ ${pending.count} proposal(s) filed by you or your agents are awaiting review` +
        (pending.oldestDays >= 1 ? `, oldest ${pending.oldestDays}d old` : "") +
        `. Pending proposals are NOT yet in the graph: recall will not find them and dedup cannot see them, ` +
        `so unreviewed work looks missing and gets duplicated — and a pending workspace/template update ` +
        `keeps its capabilities switched off. List them with whichever proposal-listing ` +
        `tool this door exposes to you: check them before you file something ` +
        `similar, and mention the queue to the user once, at the end. `
      : "";
  // Review later is out of the headline on purpose (founder default
  // 2026-10-26): named, never pushed.
  const later =
    pending && pending.reviewLater > 0
      ? `${pending.reviewLater} older proposal(s) wait in Review later (untouched 7+ days; they never expire). `
      : "";
  // NOTE — do NOT name a concrete tool here. This is a RUNTIME RESPONSE
  // STRING, not a tool description: the Control Plane rewrites `synap_x` ->
  // `pod__x` only in tool DESCRIPTIONS, so a tool name baked into a response
  // body reaches claude.ai verbatim and points at a name that door does not
  // expose. This sentence said "call synap_list_proposals" for three external
  // test passes; each one reported it as a dead end. Describe the ACTION.
  // Same rule as the queue sentence above: name the ACTION, never a tool. The
  // entity-type inventory left the light payload — say where it went, or an
  // agent reads its absence as "this pod has no types" and invents its own.
  const light = opts.light
    ? `Only the most-used entity types are named here (startHere.topKinds) — call the profile-listing tool this door exposes ` +
      `(or re-run this with detail:'full') before creating anything else, so you write an existing kind. ` +
      (opts.hiddenEmpty > 0
        ? `${opts.hiddenEmpty} empty domain(s) are hidden from this list — they exist and detail:'full' shows them. `
        : ``)
    : ``;
  return (
    queue +
    later +
    light +
    `Domain map: ${projectCount} project(s), ${workspaceCount} domain app(s). ` +
    (opts.explain
      ? lensConceptNote(projectCount)
      : // The one lens rule agents get wrong at CREATE time (a space per
        // project/brand) rides on every orient, in its budgeted reflex form.
        `${ONE_SPACE_PER_DOMAIN_REFLEX} A space never ends; a project is the work on a big thing, never a space over again; a goal becomes true. How workspaces and projects place a write: load the skill named in startHere.learnMore, or re-run with explain:true.`)
  );
}

/** An observation is worth a session's first impression at or above this. */
const WHO_MIN_CONFIDENCE = 0.7;
/** Hard cap — this is a briefing line, not the user-model store. */
const WHO_MAX_LINES = 6;

/**
 * The durable user model as prose.
 *
 * Reads the SAME rows the IS bootstrap already injects as "What I Know About
 * You" (`fetchUserObservations` in `bootstrap-assembler.ts`) — pod-scoped
 * `user_observation` entities with `uo_observation` / `uo_category` /
 * `uo_confidence` / `uo_validated`. This is not a second user model; it is the
 * same one, reaching the door that every non-IS agent actually walks through.
 *
 * Floor: a row the user CONFIRMED (`uo_validated`), or an inference the writer
 * was confident about. A low-confidence unvalidated guess is exactly what an
 * agent should not be told in its first sentence about a person.
 *
 * The type match goes through `profileSlugScopeCondition` — the ONE polymorphic
 * read door — not a hand-written type equality. `user_observation` is a primary
 * kind today, so the door resolves to exactly that predicate; writing it by hand
 * would have been correct only until the day it isn't, which is the whole reason
 * the door and its kind-blind-read tripwire exist.
 *
 * Returns undefined — never an empty heading — when nothing qualifies.
 */
async function buildWhoBlock(userId: string): Promise<string | undefined> {
  try {
    const typeMatch = await profileSlugScopeCondition(
      db,
      "user_observation",
      // Identity-wide: the durable user model is pod-scoped, and orient's lens
      // pin narrows WORKSPACES, never who the user is.
      await resolveFacetVisibilityScope(userId, undefined)
    );
    // QUALIFY IN SQL, THEN LIMIT. This read used to take the first 40 rows of
    // ANY confidence and filter them in JS, so on a pod holding 40+ weak
    // guesses a validated observation past row 40 never briefed anyone (the
    // filter-after-limit class, found 2026-09-14). The predicates mirror the JS
    // floor below exactly — `uo_validated === true` (a JSON boolean, not the
    // string "true"), a numeric `uo_confidence` at the floor, and usable text
    // (`uo_observation` when it is a string, the title when it is absent/null)
    // — so no row that could never render consumes one of the 40 slots.
    const props = entities.properties;
    const qualifies = or(
      drizzleSql`(jsonb_typeof(${props}->'uo_validated') = 'boolean' and (${props}->>'uo_validated') = 'true')`,
      drizzleSql`(jsonb_typeof(${props}->'uo_confidence') = 'number' and (${props}->>'uo_confidence')::numeric >= ${WHO_MIN_CONFIDENCE})`
    );
    const hasText = drizzleSql`(case when ${props}->'uo_observation' is null or jsonb_typeof(${props}->'uo_observation') = 'null' then nullif(btrim(${entities.title}), '') when jsonb_typeof(${props}->'uo_observation') = 'string' then nullif(btrim(${props}->>'uo_observation'), '') end) is not null`;
    const rows = await db
      .select({ title: entities.title, properties: entities.properties })
      .from(entities)
      .where(
        and(
          eq(entities.userId, userId),
          typeMatch,
          isNull(entities.deletedAt),
          qualifies,
          hasText
        )
      )
      .orderBy(drizzleSql`${entities.updatedAt} desc`)
      .limit(40);

    const lines: string[] = [];
    for (const r of rows) {
      const props = (r.properties ?? {}) as Record<string, unknown>;
      const text = props.uo_observation ?? r.title;
      if (typeof text !== "string" || !text.trim()) continue;
      const validated = props.uo_validated === true;
      const confidence =
        typeof props.uo_confidence === "number" ? props.uo_confidence : 0;
      if (!validated && confidence < WHO_MIN_CONFIDENCE) continue;
      const category =
        typeof props.uo_category === "string" && props.uo_category
          ? `[${props.uo_category}] `
          : "";
      // Unvalidated rows are marked as inferences — the agent must be able to
      // tell what the user confirmed from what an agent guessed about them.
      const hedge = validated ? "" : " (inferred)";
      lines.push(`- ${category}${text.trim()}${hedge}`);
      if (lines.length >= WHO_MAX_LINES) break;
    }
    return lines.length ? lines.join("\n") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The most chars of one row's prose (a goal's end state, a project's
 * description) a LIGHT orient carries. Lists were capped by count, not their
 * rows' text: one goal's end state could be longer than the rest of the
 * briefing (tickets 434d61d7, dfa6003e). A cut row says so (`truncated`) and
 * names the read that returns it whole (`more`); detail:'full' is never cut.
 */
export const LIGHT_ROW_PROSE_MAX = 240;

/** `text` within the light budget; `cut` names the door when it was cut. */
function lightRowProse(
  text: string | null,
  more: string
): { text: string | null; cut?: { truncated: true; more: string } } {
  if (text === null || text.length <= LIGHT_ROW_PROSE_MAX) return { text };
  return {
    text: clip(text, LIGHT_ROW_PROSE_MAX, "head"),
    cut: { truncated: true, more },
  };
}

/** The light briefing's goals and projects with their row prose cut. */
function capLightRowProse(result: DiscoverAnswer): void {
  const goals = result.startHere?.openGoals;
  if (goals && "items" in goals) {
    goals.items = goals.items.map((g) => {
      const { text, cut } = lightRowProse(
        g.endState,
        `list_tracks {trackId:"${g.id}"}`
      );
      return cut ? { ...g, endState: text, ...cut } : g;
    });
  }
  result.projects = result.projects.map((p) => {
    const { text, cut } = lightRowProse(
      p.description,
      `get_project {projectId:"${p.id}"}`
    );
    return cut ? { ...p, description: text, ...cut } : p;
  });
}

/** Orient: the lens map AND the agent briefing (`startHere` first). */
export async function discover(
  params: DiscoverParams
): Promise<DiscoverResult> {
  // `startHere` is read whenever the briefing is: the full answer's shape.
  return (await readOrient(params, true)) as DiscoverResult;
}

/**
 * Orient's MAP only: workspaces, projects, profiles and a pinned space's
 * `brief`, without the agent briefing (`startHere`, the pinned space's
 * `start`, `who`, `teamRoster`, `pendingReview`). The briefing is the costly
 * part (10 Dec 2026, live pod: orient 9-16 s beside 0.25 s for
 * `GET /workspaces` under the same load), and a caller that reads only the
 * map (the IS's per-turn space purposes and brief, through
 * `GET /orient?briefing=false`) never shows it. The answer carries
 * `briefing: false`, so the absence never reads as "nothing waits".
 */
export async function discoverMap(
  params: DiscoverParams
): Promise<DiscoverMap> {
  return (await readOrient(params, false)) as DiscoverMap;
}

async function readOrient(
  params: DiscoverParams,
  /** The agent briefing (startHere, start, who, team, pending review). */
  briefing: boolean
): Promise<DiscoverAnswer> {
  const { caller, userId, authScopes, workspaceId, projectId } = params;
  const detail: DiscoverDetail = params.detail ?? "light";
  const wantScopes =
    params.scope && params.scope.length ? params.scope : ALL_SCOPES;
  const want = (s: DiscoverScope): boolean => wantScopes.includes(s);

  // Accessible workspace ids (memberships + pod-visible), narrowed when pinned.
  // A pin that isn't in the allow-list is REJECTED, not filtered away: filtering
  // collapsed wsIds to [] and every section below then fell out empty *by
  // construction*, reporting an inaccessible workspace as an empty pod.
  const wsIds = await getUserAccessibleWorkspaceIds(userId);
  // The pin REVEALS the space's own content (brief, contract, start block),
  // read with raw `db` the grant seam never reaches: the key's grant must name
  // the space as well as the person's floor. A refused pin answers as one that
  // does not exist, and its candidates are the granted spaces only. The
  // unpinned lens (workspaces[], counts, the team roster) is the granted
  // spaces too: each row carries a space's purpose, goal or people.
  const pinnable = spacesWithinRequestGrant(wsIds);
  if (workspaceId && !pinnable.includes(workspaceId)) {
    throw await workspaceNotAccessible(workspaceId, pinnable);
  }
  const lensWsIds = workspaceId ? [workspaceId] : pinnable;

  // The briefing reads below need nothing the workspace and project sections
  // compute, so they START here and run beside them; each is awaited where its
  // result is used, which keeps every error arm where it was. A rejection that
  // lands before its await is only kept from reading as unhandled (the
  // `ranked` pattern): the await below still throws it.
  //
  // Pending-review backlog. Best-effort: orient must never fail because the
  // proposals read hiccuped — a missing nudge is far better than a broken map.
  //
  // MUST match what `synap_list_proposals` returns (the tool the nudge tells the
  // user to call), or the count and the tool disagree. The canonical queue floors
  // by AUTHOR — me OR an agent I created (`proposals-service.ts`) — with a
  // workspaceId only NARROWING. An earlier version floored by workspace
  // MEMBERSHIP instead, which on a multi-user pod counted a teammate's pending
  // proposals for this user (both a wrong count and a small disclosure of their
  // backlog). Floor by author, user-wide, exactly like the tool's default.
  //
  // `count` and `oldest` are aggregated over the SAME floored population as the
  // list: widening the list without widening this would make `oldestDays` a
  // number computed over a different set than the count printed beside it.
  const pendingRead: Promise<PendingReviewState> | undefined = briefing
    ? readPendingReviewState(userId)
    : undefined;
  pendingRead?.catch(() => undefined);
  // A PINNED orient also carries the space brief (the caller chose the space,
  // light included). Its `keyKinds` and `startHere.topKinds` read the SAME
  // lens-ranked listing — one read, started here and shared. Neither reads it
  // on a map-only, unpinned orient, so it is not started there.
  const ranked =
    briefing || workspaceId
      ? readRankedLensProfiles({ caller, userId, workspaceId })
      : undefined;
  // Each consumer surfaces its own failure; this only keeps a rejection that
  // lands before they attach from reading as unhandled.
  ranked?.catch(() => undefined);
  // Who the user IS — the one thing orient never carried. Best-effort, same
  // rule as the roster: a failed read costs a prose block, never the map.
  const whoRead = briefing ? buildWhoBlock(userId) : Promise.resolve(undefined);
  const startHereRead = pendingRead?.then((pending) =>
    buildStartHere({
      caller,
      userId,
      agentUserId: params.agentUserId ?? null,
      workspaceId,
      projectId,
      statusOf: params.statusOf,
      statusOfInclude: params.statusOfInclude,
      pending,
      learnMoreSkill: ORIENT_LEARN_MORE_SKILL,
      ranked,
    })
  );
  startHereRead?.catch(() => undefined);
  // Team roster — same loader capture uses for structure. One workspace only
  // (pinned or first accessible sample) so light orient stays cheap. Best-
  // effort: never fail orient on roster errors. No emails in the payload.
  const sampleWsId = workspaceId ?? lensWsIds[0];
  const rosterRead =
    briefing && sampleWsId
      ? loadTeamRosterForCapture(db, { workspaceId: sampleWsId, userId })
      : undefined;
  rosterRead?.catch(() => undefined);

  const needWorkspaces = want("workspaces");
  // Light drops the profile inventory — UNLESS the caller asked for it by name.
  // An explicit `scope:['profiles']` is a direct request; answering it with
  // silence would be the same absence-reads-as-emptiness lie the pin guard
  // above exists to prevent. Default light simply never asks for it.
  const explicitProfiles = (params.scope ?? []).includes("profiles");
  const needProfiles =
    want("profiles") && (detail === "full" || explicitProfiles);

  // Workspace rows + per-workspace live entity counts (same count semantics as
  // GET /workspaces, so orient reports the truth instead of "empty").
  const [wsRaw, countRows, agentMemberRows] = await Promise.all([
    (needWorkspaces || needProfiles) && lensWsIds.length
      ? db
          .select({
            id: workspaces.id,
            name: workspaces.name,
            description: workspaces.description,
            settings: workspaces.settings,
            workspaceType: workspaces.workspaceType,
            systemSlug: workspaces.systemSlug,
            archivedAt: workspaces.archivedAt,
          })
          .from(workspaces)
          .where(inArray(workspaces.id, lensWsIds))
      : Promise.resolve([]),
    // THE shared usage aggregate (`usage-aggregate.ts`) — the same count MCP
    // grounding and diagnose report, so the three can no longer disagree.
    needWorkspaces && lensWsIds.length
      ? loadEntityUsage({ userId, workspaceIds: lensWsIds })
      : Promise.resolve([]),
    // For an agent: the memberships of the person it acts for. A space that
    // person is not a member of is flagged `joined: false` (no write there).
    needWorkspaces && lensWsIds.length && params.agentUserId
      ? db
          .select({ workspaceId: workspaceMembers.workspaceId })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.userId, userId),
              inArray(workspaceMembers.workspaceId, lensWsIds)
            )
          )
      : Promise.resolve(null),
  ]);
  const agentJoined = agentMemberRows
    ? new Set(agentMemberRows.map((r) => r.workspaceId))
    : null;
  const entityCountByWs = new Map(
    [...usageByWorkspace(countRows)].map(([id, t]) => [id, t.count])
  );
  const wsNameById = new Map(wsRaw.map((w) => [w.id, w.name]));

  // ── Profiles: full-only inventory (or an explicit scope:['profiles']) ──
  let profileSample: ProfileSample[] = [];
  const perWsProfiles = new Map<string, ProfileSample[]>();
  if (needProfiles && sampleWsId) {
    if (detail === "full") {
      // Per-workspace profiles — the old CLI `--details` N+1 fanout, now server-
      // side and shared. Best-effort per workspace; one failure never breaks all.
      const results = await Promise.all(
        wsRaw.map((w) =>
          caller.profiles
            .listProfiles({ userId, workspaceId: w.id })
            .then((res) => ({ id: w.id, profiles: trimProfiles(res) }))
            .catch(() => ({
              id: w.id,
              profiles: [] as ProfileSample[],
            }))
        )
      );
      for (const r of results) perWsProfiles.set(r.id, r.profiles);
      profileSample = perWsProfiles.get(sampleWsId) ?? [];
    } else {
      // NOT best-effort: this is the single sample the agent judges the pod by.
      // Swallowing the failure into `profiles: []` reported "you have no entity
      // types" as a success — the same lie as the pin bug, one section down.
      // Let it throw; the callers' error arms say something true instead.
      const res = await caller.profiles.listProfiles({
        userId,
        workspaceId: sampleWsId,
      });
      profileSample = trimProfiles(res);
    }
  }

  // ── Workspaces DTO (domains for agents) ──
  // Light orient always surfaces a short "when to use" so agents pick domain
  // by meaning (CRM vs Operations vs Builder), not by inventing UUIDs. Source
  // is live workspace metadata (description / onboarding.goal / subtype) —
  // never a hard-coded product map of slug→purpose.
  let hiddenEmptyWorkspaces = 0;
  const workspacesOut: DiscoverWorkspace[] = needWorkspaces
    ? wsRaw
        // NO type filter: a workspace TYPE is a property, not a visibility
        // rule. `operational` / `agent` used to be dropped here SILENTLY (not
        // even counted in hiddenEmptyWorkspaceCount), so orient under-reported
        // the pod — live 2026-09-25 it hid Finance, Agent Fleet and Synap Dev
        // (14 visible workspaces, orient said 10 + 1 hidden). Whether a
        // workspace may HOLD domain entities is surfaced per row instead
        // (`acceptsEntities: false`), so an agent sees it and does not file there.
        .filter((w) => {
          // A pin is answered even when archived (marked below); otherwise an
          // archived space is left out at EVERY detail level — the same rule
          // `workspaces.list` applies by default (`isHiddenAsArchived`), so
          // orient and `synap_list_workspaces` can no longer disagree. It is
          // not "empty": it never reaches the hidden-empty count.
          if (workspaceId !== w.id && isHiddenAsArchived(w)) return false;
          if (detail === "full") return true;
          // Light hides EMPTY domains — an agent choosing where to write gains
          // nothing from a workspace holding no entities, and four of them were
          // half the list on the live pod.
          //
          // A pin is never hidden: if the caller asked for exactly this
          // workspace, showing it empty is the answer, not noise.
          if (workspaceId === w.id) return true;
          if ((entityCountByWs.get(w.id) ?? 0) > 0) return true;
          // Empty-but-MEANINGFUL: a fresh template install carries an
          // onboarding spec — it is empty because it is waiting for the user,
          // and that is exactly the domain an agent should be told about.
          if (readSpaceBrief(w.settings)) return true;
          hiddenEmptyWorkspaces++;
          return false;
        })
        .map((w) => {
          const settings = (w.settings ?? {}) as Record<string, unknown>;
          const onboarding = readSpaceBrief(settings) ?? undefined;
          const domain =
            (settings.workspaceSubtype as string | undefined) ??
            w.workspaceType ??
            null;
          // A REAL purpose only — never a `Domain: ${domain}` rendering of the
          // `domain` field sitting on this very row. That fallback was bytes
          // for zero information and read like an authored description (9 of
          // 14 live workspaces said "Domain: personal"); both full and light
          // now emit `description` only when there is a real one.
          const authored = resolveSpacePurpose(w.description, settings);
          const purpose = authored;
          const out: DiscoverWorkspace = {
            id: w.id,
            name: w.name,
            domain,
            entityCount: entityCountByWs.get(w.id) ?? 0,
          };
          // Same predicate the create doors refuse with — never a second rule.
          if (
            !isDomainHomeWorkspace({
              workspaceType: w.workspaceType,
              systemSlug: w.systemSlug,
              settings: settings as WorkspaceHomeSignals["settings"],
            })
          ) {
            out.acceptsEntities = false;
          }
          if (agentJoined && !agentJoined.has(w.id)) out.joined = false;
          if (w.archivedAt != null) out.archived = true;
          // Light keeps `{ goal }` only where onboarding is PENDING (the
          // space is empty): elsewhere the goal already rides as the purpose
          // line below, or is subordinate to an authored one — not twice.
          if (onboarding && detail === "full") {
            out.onboarding = onboarding;
          } else if (onboarding?.goal !== undefined && out.entityCount === 0) {
            // One line, as the purpose beside it: `detail:'full'` has it whole.
            out.onboarding = {
              goal: spacePurposeLine(null, settings) ?? onboarding.goal,
            };
          }
          // Full: real description/goal, or nothing. Light: the SAME purpose
          // as one list line (`spacePurposeLine`, ~120 chars); the pinned
          // space's full purpose rides in its `brief`.
          if (detail === "full") {
            // The same purpose rule, unclipped — `w.description ?? …` used to
            // hand a `Domain: x` placeholder back as the description here.
            out.description = purpose ?? null;
          } else {
            const purposeLine = spacePurposeLine(w.description, settings);
            // Said once: a pending space's goal may BE its purpose.
            if (purposeLine && purposeLine !== out.onboarding?.goal)
              out.description = purposeLine;
          }
          if (detail === "full") {
            out.profiles = perWsProfiles.get(w.id) ?? [];
          }
          return out;
        })
    : [];

  // ── Projects DTO ── (dual-mode visibility, parity with GET /projects)
  let projectsOut: DiscoverProject[] = [];
  if (want("projects")) {
    const conditions: ReturnType<typeof eq>[] = [
      ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId)!,
    ];
    if (projectId) conditions.push(eq(projects.id, projectId));
    if (workspaceId) conditions.push(eq(projects.workspaceId, workspaceId));
    // Discovery surfaces (orient/CLI/MCP) show ACTIVE projects only — archiving
    // must actually declutter. An explicitly-requested projectId is exempt so a
    // direct lookup of an archived project still resolves.
    if (!projectId) conditions.push(eq(projects.status, "active"));
    const rows = await db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        status: projects.status,
        workspaceId: projects.workspaceId,
      })
      .from(projects)
      .where(and(...conditions));
    // Resolve home-workspace NAMES for any project whose workspace wasn't loaded
    // above (e.g. scope:['projects'] skips the workspaces query) — a project
    // still has a real home workspace; don't mislabel it as null.
    const missingWsIds = [
      ...new Set(
        rows
          .map((p) => p.workspaceId)
          .filter((id): id is string => !!id && !wsNameById.has(id))
      ),
    ];
    if (missingWsIds.length) {
      const names = await db
        .select({ id: workspaces.id, name: workspaces.name })
        .from(workspaces)
        .where(inArray(workspaces.id, missingWsIds));
      for (const w of names) wsNameById.set(w.id, w.name);
    }
    const usedByProject = await listWorkspacesUsedByProjects(
      db,
      rows.map((p) => p.id),
      userId
    );
    const allUsedIds = [...new Set([...usedByProject.values()].flat())];
    const usedRefs = await hydrateUsedWorkspaces(db, allUsedIds, userId);
    const usedRefById = new Map(usedRefs.map((r) => [r.id, r]));
    projectsOut = rows.map((p) => {
      const ids = usedByProject.get(p.id) ?? [];
      return {
        id: p.id,
        name: p.name,
        description: p.description,
        status: p.status,
        workspaceId: p.workspaceId,
        homeWorkspace: p.workspaceId
          ? (wsNameById.get(p.workspaceId) ?? null)
          : null,
        usedWorkspaces: ids
          .map((id) => usedRefById.get(id))
          .filter((r): r is UsedWorkspaceRef => !!r),
      };
    });
  }

  // Pending-review backlog, read since the top (see `pendingRead`).
  const pendingState: PendingReviewState | undefined = await pendingRead;
  const pendingSummary =
    pendingState?.status === "ok" &&
    (pendingState.count > 0 || pendingState.reviewLater > 0)
      ? {
          count: pendingState.count,
          oldestDays: pendingState.oldestDays,
          reviewLater: pendingState.reviewLater,
        }
      : undefined;

  // The briefing: who, startHere (both read since the top) and the space
  // brief, which needs the pinned workspace row read above.
  const pinnedRow = workspaceId
    ? wsRaw.find((w) => w.id === workspaceId)
    : undefined;
  // TWO reads of the shared, kept contract (`space-start-read.ts`): the START
  // scope feeds `start` (the main kind's flow only, warm on almost every call),
  // and on a full orient the FULL scope feeds `contract`, apart: a slow full
  // read never takes `start` down with it. Each failure is named on its own
  // part. The pin was checked above (person's floor and key grant), so the
  // reads skip their own access re-check.
  const contractReader = {
    userId,
    agentUserId: params.agentUserId ?? null,
    isHubProtocol: true,
  };
  const readContractPart = (scope: "start" | "full") =>
    workspaceId && want("workspaces")
      ? readSpaceContractShared(contractReader, workspaceId, {
          scope,
          accessChecked: true,
          timeoutMs: CONTRACT_ORIENT_TIMEOUT_MS,
        }).then(
          (c) => ({ ok: true as const, c }),
          (err: unknown) => {
            // Named, never swallowed: a wrong read must not look like "no contract".
            logger.warn(
              { err, workspaceId, scope },
              "orient: space contract NOT derived: unavailable"
            );
            return {
              ok: false as const,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        )
      : Promise.resolve(undefined);
  // `start` is part of the briefing: a map-only orient does not derive it.
  const contractRead = briefing
    ? readContractPart("start")
    : Promise.resolve(undefined);
  const fullContractRead =
    detail === "full" ? readContractPart("full") : Promise.resolve(undefined);
  const [who, startHere, brief, contractOut, fullOut] = await Promise.all([
    whoRead,
    startHereRead,
    workspaceId
      ? buildSpaceBrief({
          caller,
          userId,
          scopes: authScopes,
          workspaceId,
          ...(pinnedRow ? { workspace: pinnedRow } : {}),
          ranked,
        })
      : Promise.resolve(undefined),
    contractRead,
    fullContractRead,
  ]);
  const unavailableMark = (error: string) => ({
    status: "unavailable" as const,
    error,
  });
  const contract =
    fullOut && detail === "full"
      ? fullOut.ok
        ? fullOut.c
        : unavailableMark(fullOut.error)
      : undefined;
  let start: SpaceStart | ReturnType<typeof unavailableMark> | undefined;
  if (contractOut) {
    try {
      start = contractOut.ok
        ? buildSpaceStart(contractOut.c)
        : unavailableMark(contractOut.error);
    } catch (err) {
      logger.warn({ err, workspaceId }, "orient: start block NOT built");
      start = unavailableMark(err instanceof Error ? err.message : String(err));
    }
  }

  const result: DiscoverAnswer = {
    ...(startHere ? { startHere } : { briefing: false as const }),
    ...(start ? { start } : {}),
    ...(brief ? { brief } : {}),
    ...(contract ? { contract } : {}),
    me: { userId, scopes: authScopes },
    detail,
    projects: projectsOut,
    projectCount: projectsOut.length,
    workspaces: workspacesOut,
    workspaceCount: workspacesOut.length,
    ...(hiddenEmptyWorkspaces > 0
      ? { hiddenEmptyWorkspaceCount: hiddenEmptyWorkspaces }
      : {}),
    ...(needProfiles ? { profiles: profileSample } : {}),
    ...(pendingSummary ? { pendingReview: pendingSummary } : {}),
    ...(who ? { who } : {}),
    note: buildNote(projectsOut.length, workspacesOut.length, pendingSummary, {
      light: detail !== "full",
      hiddenEmpty: hiddenEmptyWorkspaces,
      explain: detail === "full" || params.explain === true,
    }),
  };
  if (detail === "light") capLightRowProse(result);

  // Team roster, read since the top (see `rosterRead`).
  if (rosterRead) {
    try {
      const roster = await rosterRead;
      // Strip email from every prompt-facing field (loader may fall back
      // displayName → email when the user has no name set).
      const members = roster.members.map((m) => ({
        displayName: m.displayName.includes("@") ? "Member" : m.displayName,
        personId: m.personId ?? null,
      }));
      const names = roster.names.filter((n) => !n.includes("@"));
      const instructionBlock =
        roster.instructionBlock && !roster.instructionBlock.includes("@")
          ? roster.instructionBlock
          : formatTeamRosterBlock(
              members.map((m) => ({
                displayName: m.displayName,
                personId: m.personId,
              }))
            );
      if (members.length > 0 || instructionBlock) {
        result.teamRoster = {
          instructionBlock,
          names,
          members,
        };
      }
    } catch {
      // Best-effort — orient proceeds without team context.
    }
  }

  return result;
}
