/**
 * W1 — the door fence for SCOPED keys.
 *
 * A grant is enforced on reads by two seams (scopedDb, accessScopeWhere) and on
 * writes by the governed-write gate. The 2026-10-06 inventory found 101
 * key-reachable READ doors that read through neither seam, so a grant would
 * not bound them. Until each is migrated, a key whose grant is not the
 * explicit full-access `*` may only READ through doors known to be seamed;
 * every other read door answers 403 GRANT_DOOR_UNSUPPORTED. Fail closed: a
 * new read door is refused until someone verifies it and lists it here.
 *
 * Writes on Hub REST and MCP pass to the gate, whose rung 0 denies an
 * out-of-grant write. Closed by default (R1, 2 Nov 2026): an MCP tool that is
 * declares its `access` (`defineTool`: a WRITE or a read door), and
 * every served non-GET Hub route is a declared read, names its gate, or sits
 * in a shrink-only baseline (the classification tripwire). The free-form
 * `POST /proposals` passes no gate, so it runs rung 0 itself on an allowlist
 * (`fenced-proposal.ts`, 2026-10-28). A person's app token (`app_person`)
 * is refused every route still in that baseline (`appPersonWriteAllowed`,
 * plan a640c5bb A1 step 1, 18 Nov 2026). A DESTRUCTIVE write (a hard purge
 * of a space or a project) is refused to every credential that is not the
 * person's own (`destructiveDoorAllowed`, finding c26c9a96, 15 Dec 2026),
 * whatever its grant. On the Bearer tRPC door (S7,
 * 2026-10-20) a mutation passes only when `TRPC_KEY_MUTATION_DOORS` says the
 * gate really bounds it; every other one needs an unbounded `*` key.
 *
 * P2b — an AGGREGATE read door (ask, orient, find, …) cannot narrow its
 * results row by row yet, so it DECLARES the grant subjects it reads
 * (`READS`). A fenced key passes it when one of its scopes reads EVERY
 * declared subject with no narrowing (every kind, every workspace, project
 * and object) — then the grant would remove no row the door returns, so the
 * door is bounded by it exactly. A door read through the seams is `SEAMED`.
 * Every MCP tool declares its door as `access` on its definition (required
 * by the type; `grant-door-classification.tripwire.test.ts` checks a read
 * tool never declares WRITE).
 *
 * Inventory + migration order: the W1 grants design of 2026-10-06 (team pod).
 */

import { isFullAccessGrant, type KeyGrant } from "@synap/database";
import {
  allowedQualifiers,
  patternMatches,
  QUALIFIED_GRANT_SUBJECTS,
  type GrantScope,
} from "@synap/governance-policy/grants";
import {
  WORK_RELEASE_SOURCE_STATES,
  type WorkReleasePart,
} from "@synap-core/types/work-release";
import {
  AI_MARKET_VERBS,
  AI_WEB_VERBS,
  holderOfGrant,
  parsePlace,
  parsePermission,
} from "@synap-core/types/grants";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import {
  HEALTH_READ_PERMISSION,
  PERF_READ_PERMISSION,
} from "../services/access-requests/decider.js";
import { UNCLASSIFIED_WRITE_ROUTES } from "./grant-door-write-baseline.js";

/** How a fenced read door is bounded by a grant. */
export type FencedReadDoor =
  | { readonly bound: "seamed" }
  | { readonly bound: "reads"; readonly subjects: readonly string[] }
  | { readonly bound: "person"; readonly subject: string }
  | {
      readonly bound: "narrowed";
      readonly subject: string;
      readonly full: readonly string[];
      readonly action: string;
      /**
       * Also admit a key that reads every `full` subject unbounded (it gets
       * the whole answer), when the door served such keys before it was
       * narrowed for one that holds `<subject>.<action>` only.
       */
      readonly orReadsFull?: boolean;
      /**
       * Also admit a key holding one of these NAMED permissions
       * (`<subject>.<action>`, an unqualified subject): a door whose route
       * answers that key a narrower request of its own, checked there
       * against the same permission (`/capabilities/execute` and the
       * marketplace verbs, `FENCED_RAW_VERBS`).
       */
      readonly orHolds?: readonly string[];
    }
  | { readonly bound: "refused"; readonly reason: string };

export const SEAMED: FencedReadDoor = { bound: "seamed" };
export const READS = (...subjects: string[]): FencedReadDoor => ({
  bound: "reads",
  subjects,
});
/**
 * A door that reads the PERSON's own account-level rows, which no space,
 * project or object holds (which accounts are connected) — so no pin can
 * narrow it, and `READS` (which a pinned key never passes) would refuse every
 * app, whose grant is always pinned to spaces. Bounded when one live scope's
 * permissions grant `<subject>.read`, whatever that scope is pinned to: an app
 * asks for it and the person ticks it like any permission (founder decision
 * 3, 2026-10-26). A deny-all scope grants nothing.
 */
export const PERSON = (subject: string): FencedReadDoor => ({
  bound: "person",
  subject,
});
/**
 * A door whose ROUTE narrows its own answer to the key's grant. The row is
 * read through the grant-aware predicate of `subject` (a row the grant does
 * not reach is a 404), and the parts that read `full` are added only when one
 * scope reads every one of them unbounded (`READS(...full)`); otherwise the
 * route says they were withheld, never an empty section. Admitted when one
 * live scope grants `<subject>.<action>` (`read` unless named), pinned or not:
 * an app, whose grant is always pinned to spaces, reads the row the list door
 * already gives it. For a QUALIFIED subject any one qualifier suffices
 * (`capability.publish_post.run` admits a `capability … run` door): the route
 * then checks the qualifier and the space it was asked about.
 */
export const NARROWED = (
  subject: string,
  full: readonly string[],
  action = "read",
  opts: { orReadsFull?: boolean; orHolds?: readonly string[] } = {}
): FencedReadDoor => ({
  bound: "narrowed",
  subject,
  full,
  action,
  ...(opts.orReadsFull ? { orReadsFull: true } : {}),
  ...(opts.orHolds?.length ? { orHolds: opts.orHolds } : {}),
});
/**
 * The capability verbs a key the fence bounds may still ask for BY NAME at
 * `POST /capabilities/execute`, outside the intent form, each with the ONE
 * named permission that admits it. A short named list, never a wildcard:
 * every verb not listed here stays intent-only for such a key.
 *
 *  - `market.search` (a read of the catalog) and `market.install` (an
 *    install through a limited key ALWAYS files a `capability.install`
 *    proposal: an agent's past the approval rows, a person's or an app's by
 *    the capability gate's LIMITED_KEY_INSTALL floor, `runMarketInstall`):
 *    F2, permission wave 19 Dec 2026 ("Synap AI agents ask for permission
 *    instead of saying I can't"). The permission IS the verb id: the AI
 *    preset holds both (`AI_GATE_VERBS`), and the route checks it through the
 *    write gate's grant rung (`grantWriteDenial`), which files the key's
 *    access request when it is missing.
 *  - `web.search` (founder, 28 Dec 2026: every AI's default): it runs the
 *    person's own search provider through that verb's gate and writes nothing.
 *    The permission IS the verb id, checked like the marketplace's.
 *  - `pod_health.read_section` (founder decision, 22 Dec 2026: "agents with
 *    health.read"): no intent fits a pod-internal health read
 *    (INTENTIONALLY_UNROUTABLE in the intent-reachability tripwire), so a
 *    playbook's agent names it. Admitted on `health.read`, read exactly as
 *    the verb's own read does (`holdsHealthRead`: a pattern naming `health`,
 *    never a bare `*`); the read keeps its pod-admin floor. Without it the
 *    route refuses with `GRANT_PERMISSION_MISSING` naming `health.read` and
 *    files the key's access request.
 *  - `perf.report` (founder decision, 25 Dec 2026): admitted on `perf.read`,
 *    a permission the owner gives to one agent (in no preset). The route asks
 *    the read's own rule (`perfReadRefusal`): the person is a pod admin, the
 *    key has no space, project or object limit, and a pattern names `perf`.
 */
export const FENCED_RAW_VERB_PERMISSIONS: Readonly<Record<string, string>> =
  Object.freeze({
    ...Object.fromEntries(
      [...AI_MARKET_VERBS, ...AI_WEB_VERBS].map((verb) => [verb, verb])
    ),
    "pod_health.read_section": HEALTH_READ_PERMISSION,
    "perf.report": PERF_READ_PERMISSION,
  });

/** The permission an intent's run needs (`capability.<intent>.run`). */
export const intentRunPermission = (intent: string) =>
  `capability.${intent}.run`;

/** The verbs of {@link FENCED_RAW_VERB_PERMISSIONS}. */
export const FENCED_RAW_VERBS: readonly string[] = Object.keys(
  FENCED_RAW_VERB_PERMISSIONS
);

/** The permission that admits a fenced key's raw verb, or null: not one. */
export function fencedRawVerbPermission(verbId: string): string | null {
  return Object.hasOwn(FENCED_RAW_VERB_PERMISSIONS, verbId)
    ? FENCED_RAW_VERB_PERMISSIONS[verbId]!
    : null;
}

/**
 * The named permissions that open `POST /capabilities/execute` to a key
 * holding no `capability … run`: those of {@link FENCED_RAW_VERB_PERMISSIONS}.
 * The route then checks the ONE the named verb needs.
 */
const FENCED_RAW_VERB_HOLDS: readonly string[] = [
  ...new Set(Object.values(FENCED_RAW_VERB_PERMISSIONS)),
];

export const REFUSED = (reason: string): FencedReadDoor => ({
  bound: "refused",
  reason,
});

/**
 * The flow read (`flow.of`): Hub `GET /flow` and MCP `synap_get_flow` call the
 * same `readFlowOf`, which narrows a fenced key itself
 * (`readProfileUnderGrant`), so they share this one declaration. Admitted
 * when one live scope grants `entity.<some kind>.read`, as `/lifecycle`.
 */
export const FLOW_OF = NARROWED("entity", []);

/**
 * THE SCHEMA DOOR (`GET /discover`, founder decision D3, pod session
 * 171ed5f8): the kinds with their schemas, roles and links, the relation
 * vocabulary, and each kind's usage counted over the person's floor. It is a
 * `NARROWED` door like `/flow`: admitted when one live scope grants
 * `entity.<some kind>.read`, pinned or not, and the ROUTE narrows itself
 * (`discoverGrantReach`): a key that reads every kind unbounded gets the whole
 * answer as before; any other fenced key gets only what its counting scopes
 * read: in the space it names (its spaces scopes there, and its pod-wide
 * reads beside them), or with no space the base lens (its pod-wide reads):
 * those kinds (`entity.<kind>.read`; `facet.read` for a role; never the
 * person's own `user` kinds through `entity.read`), no slug of another kind
 * (targets, a role's kinds, links, origin groups), the relation vocabulary only
 * with `relation.read` or `relation_def.read`, and counts read through the
 * entity floor that ANDs its grant (`ownerPrivateVisibleWhere` → the grant
 * hook). Every refusal is one constant answer (`DISCOVER_GRANT_REFUSAL`).
 */
export const DISCOVER = NARROWED("entity", ["entity", "relation_def"], "read", {
  orReadsFull: true,
});

/**
 * THE DIAGNOSE DOOR (Hub `POST /diagnose`, MCP `synap_diagnose`): a MIXED door,
 * refused for some arguments and answered for others, so the fence cannot
 * decide it from the route alone. It is a `NARROWED` door like `flow.of`: the
 * fence admits a key that reads entities, and the service narrows ITSELF to the
 * grant, per mode (`services/diagnose/fenced-modes.ts` is the one table): the
 * health of a space the grant names, the review queue, running sessions and the
 * session and playbook run feeds (each read through the grant, or WITHHELD when
 * the key does not read that subject), and a summary of those. Every mode that
 * reads the whole pod throws a refusal naming the mode and what the key may
 * use; a bare id of any other kind answers as an absent id.
 */
export const DIAGNOSE = NARROWED("entity", []);

/**
 * What a frame read of a cell, page, board or draft reads, pod-wide: the ten
 * subjects the door's procedures are not narrowed to a grant row by row for.
 * A key that reads every one unbounded is the whole-floor caller (the desktop,
 * pod admin, a pod-wide key); any other fenced key is a ROOM caller only
 * ({@link frameReadsWhole}).
 */
export const FRAME_READ_FULL = [
  "entity",
  "document",
  "view",
  "session",
  "proposal",
  "channel",
  "playbook",
  "project",
  "track",
  "widget",
] as const;

/**
 * THE FRAME READ DOOR (Hub `POST /frame/read`, tRPC `surfaces.frameRead`): a
 * `NARROWED` door like {@link DIAGNOSE}. Admitted on `channel.read` (an app's
 * room: pinned or not) or when the key reads all ten of {@link FRAME_READ_FULL}
 * unbounded; the SERVICE then refuses a key that does not read the whole floor
 * every surface but `room` and the pod's command bar cell before any load,
 * bounds each room op by the grant (`frame-room-grant.ts`), and reads the bar
 * only in a space the key reads whole (`frame-bar-grant.ts`). The fence sees method, path and grant only,
 * never the body, so it cannot decide by surface.
 */
export const FRAME_READ = NARROWED("channel", [...FRAME_READ_FULL], "read", {
  orReadsFull: true,
});

/**
 * Does this caller read the whole frame floor (every surface)? A person's own
 * session or an unfenced key, or a key that reads all ten of
 * {@link FRAME_READ_FULL} pod-wide, unpinned. Every other key is bounded by
 * its grant and reads a room only.
 */
export function frameReadsWhole(grant: KeyGrant | null | undefined): boolean {
  return (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...FRAME_READ_FULL), grant as KeyGrant)
  );
}

/**
 * THE HOMES READS (`services/lifecycle/homes.ts`): Hub `GET /lifecycle/home`
 * and `GET /lifecycle/moving`, and MCP `synap_get_home` (`view` home or
 * moving), all over the SAME `readHome` / `readMoving`, so they share this one
 * declaration. Their rows go through the seams (things: `accessScopeWhere`;
 * sessions: `sessionReadableWhere`; a moving thing's role facet:
 * `grantReadPredicate(entityFacets)`), and the reads narrow the rest for a
 * fenced key themselves (`homesGrantOf`): Home lists only the (space, kind)
 * pairs its grant reads (`entity.<kind>.read`, `facet.read` for a role, in
 * that space) and withholds the needs-you numbers unless it reads them whole
 * (`needsYouReadableWhole`), being-worked without `session.read`, and the
 * person's last-seen stamp; Moving needs `session.read`. Admitted when one
 * live scope grants `entity.<some kind>.read`, as `/lifecycle` and `/flow`.
 */
export const HOMES = NARROWED("entity", []);

/**
 * THE PROCESS READ (`services/playbooks/process-read.ts`, Process wave W2):
 * one playbook seen whole composes its automations, its run sessions, its
 * skills and the tools covering its needs, beside the playbook. Hub
 * `GET /playbooks/:id/process` and `GET /processes` declare those subjects;
 * MCP `synap_list_playbooks({ playbookId })` (classified `playbook`) attaches
 * the process only for a key this door bounds, and says `processWithheld`
 * otherwise (`processReadableByGrant`).
 */
export const PROCESS_READ = READS(
  "playbook",
  "automation",
  "session",
  "skill",
  "tool"
);

/** May this request's key read a whole process (null grant = a person, always)? */
export function processReadableByGrant(
  grant: KeyGrant | null | undefined
): boolean {
  return !isFencedGrant(grant) || grantBoundsDoor(PROCESS_READ, grant!);
}

/**
 * THE RUNS DIGEST (`services/playbooks/runs-digest.ts`): MCP
 * `synap_list_playbooks({ playbookId, runs: 'digest' })` (classified
 * `playbook`) counts the playbook's run sessions and their verdicts. A key
 * this door does not bound gets `runsDigestWithheld`, never a digest of zero
 * runs.
 */
export const RUNS_DIGEST_READ = READS("playbook", "session");

/** May this request's key read a playbook's runs digest (null grant = a person, always)? */
export function runsDigestReadableByGrant(
  grant: KeyGrant | null | undefined
): boolean {
  return !isFencedGrant(grant) || grantBoundsDoor(RUNS_DIGEST_READ, grant!);
}

/**
 * The board read (`readBoardScene`): Hub `GET /whiteboards/:viewId/scene` and
 * MCP `synap_read_board` call the same function, so they share this one
 * declaration.
 */
export const BOARD_SCENE = READS("view", "document", "entity");
/**
 * The surface find (`surfacesForObject`): Hub `GET /surfaces` and MCP
 * `synap_find_surfaces` share it. Most stores go through `scopedDb` (views,
 * documents, artifacts, cell instances, relations, Sites, the anchor), but the
 * renderer ladder and a space's settings (start page, a kind's bento) are read
 * outside the seams, so a fenced key passes only when it reads every subject
 * unnarrowed.
 */
export const SURFACES_FIND = READS(
  "view",
  "document",
  "entity",
  "renderer",
  "artifact",
  "cell",
  "relation",
  "share"
);
/**
 * The surface inspect (`inspectSurface`): Hub
 * `GET /surfaces/inspect` and MCP `synap_inspect_surface` share it. The view,
 * the page and the cell instance are read through `scopedDb`; the cell type
 * (`widget_definitions`) and the frame read log are read outside the seams
 * (the log floored on the caller's spaces), so a fenced key passes only when
 * it reads every subject unnarrowed.
 */
export const SURFACES_INSPECT = READS("view", "document", "cell", "widget");

/**
 * ONE proposal by id: tRPC `proposals.get`, the row on the person's
 * visibility floor (`assertProposalVisibleTo`, no grant clause) with the names
 * of the objects it touches. MCP `synap_get_proposal` and Hub
 * `GET /proposals/:id` call that same procedure, so they share this one
 * declaration: a key that reads a proposal over MCP can also wait on it over
 * REST (`synap proposals await`, `synap app connect`), where it was refused
 * as undeclared (finding 9a415c59).
 */
export const PROPOSAL_GET = READS("proposal", "entity");

/**
 * Load an instruction skill: MCP `synap_load_skill` and its REST twins
 * (`GET /agent-skills`, `/agent-skills/by-slug/:slug`, `/agent-skills/:id`,
 * the CLI's `synap skill get|suggest`). Each reads only ACTIVE, APPROVED
 * instruction skills on the person's floor (`visibleSkillsWhere`): system
 * runbooks and the person's own. Skills have no read subject in the read hook,
 * so any key that holds a live permission may load one; one declaration, so
 * REST and MCP answer the same for every key (the CLI's own key was refused
 * `synap skill get` while it could load the same skill over MCP).
 */
export const LOAD_SKILL = READS();

/**
 * Read one guarded write's operation: MCP `synap_get_operation` and Hub
 * `GET /operations/:id` (`services/write-receipts/write-requests.ts`). It
 * returns only the answer of a write the SAME caller made (the read is
 * floored on the write's principal), which that write's own gate already
 * admitted; no row of anyone else's. Any key that holds a live permission
 * may read its own operations, as LOAD_SKILL.
 */
export const OPERATION_GET = READS();

/**
 * THE AI TURN'S SKILLS READ (`GET /agent-skills/executable` and
 * `/agent-skills/executable/:id`, hub `skills.getSkills` / `getSkill`): what
 * the AI service's skill loader reads at the start of every turn, the
 * person's runnable code skills (wrapped as tools) and instruction skills and
 * rules (put in the prompt). Admitted when one live scope grants
 * `skill.read`, pinned or not (founder decision 88c51839 #1); the hub door
 * then keeps only the rows that scope's place reaches
 * ({@link skillReadableByGrant}): an unpinned scope (or an app's pod-wide
 * read) reads every skill on the person's floor, a scope pinned to spaces
 * reads the skills stored in those spaces, never a pod-wide or personal one,
 * nor a skill shared into the space from elsewhere (fail closed), and a
 * project or object pin reads none. Asked for a place no scope reaches, the
 * door refuses, naming 'skill.read', never an empty list.
 *
 * Reading a CODE skill under `skill.read` widens nothing: the door returns
 * the row (its code and declared parameters), the same text `skill.read`
 * already lets this key read; it runs nothing. When the AI service runs it,
 * it runs in a V8 isolate (isolated-vm: memory and time caps, no host access
 * beyond its bridges), and every pod read or write its bridges make goes out
 * on the SAME turn's delegation (`bindRequestCustomerContext`), so it meets
 * this fence and the write gate under the same grant. The loader asks for
 * approved skills only (`approved=true`), so what runs is what the person
 * approved.
 */
const EXECUTABLE_SKILLS = NARROWED("skill", []);

/**
 * May this request's key read a skill stored in `workspaceId` (`null`: a
 * pod-wide or personal skill, in no space) through EXECUTABLE_SKILLS? Every
 * unfenced caller may; a fenced key when one scope grants `skill.read` and
 * its place reaches there (`grantReadsInSpace`).
 */
export function skillReadableByGrant(
  grant: KeyGrant | null | undefined,
  workspaceId: string | null
): boolean {
  return (
    !isFencedGrant(grant) || grantReadsInSpace(grant!, ["skill"], workspaceId)
  );
}

/**
 * The refusal of a skills list whose asked place no `skill.read` scope
 * reaches: a refusal naming the permission, never an empty list.
 */
export function skillsOutsideGrantMessage(workspaceId: string | null): string {
  const where = workspaceId
    ? ` in space ${workspaceId}`
    : " outside a space (pod-wide and personal skills)";
  return `This key's grant does not let it read skills${where}: it needs 'skill.read' there. Nothing was read: this is a refusal, not an empty list. The person can widen this access in pod admin.`;
}

/**
 * Recall the person's remembered facts (`knowledge_facts`, owner-pinned):
 * `POST /memory/search` (by embedding) and its full-text twin `GET /memory`
 * (`knowledgeRepository.searchFacts`), which the Raycast extension's recall
 * calls. The same rows, so one declaration.
 */
const MEMORY_RECALL = READS("entity", "preference");

/*
 * MCP read tools whose Hub REST twin calls the SAME reader, so one
 * declaration rules on both doors (as PROPOSAL_GET): a key that may call the
 * tool over MCP may call its route over REST, and no other. The Raycast
 * extension calls the REST twins with its own scoped key, which was refused
 * every one of them while the same key could call the MCP tools.
 */
/** The lens map: MCP `synap_orient` and Hub `GET /orient` both call `discover()`. */
export const ORIENT = READS(
  "entity",
  "project",
  "session",
  "proposal",
  "track"
);
/** The kinds and roles: both call tRPC `profiles.listProfiles`. */
export const LIST_PROFILES = READS("entity");
/** A space's automations: both call tRPC `automations.listAutomations`. */
export const LIST_AUTOMATIONS = READS("automation");
/** One thread's context: both call tRPC `context.getThreadContext`. */
export const THREAD_CONTEXT = READS("channel", "entity", "document");
/**
 * The person's own personal channel, GET-OR-CREATE: MCP `synap_get_channel`
 * (`channels.ensurePersonal`) and Hub `GET /channels/personal` resolve or
 * create it through the same `resolveOrCreateChannel(…, PERSONAL,
 * orchestrator)`. The door of what it returns: a channel row.
 */
export const GET_CHANNEL = READS("channel");

/**
 * The find door (`findForCaller`): MCP `synap_find` and Hub `GET /find` call
 * the same function, so they share this one declaration. The subjects are
 * the catalogs that read on the person's floor with no grant clause:
 * runnable verbs (`tool`, `command`), playbooks, and automations. The object
 * catalogs (skills and rules, automations, sessions, goals, projects, views,
 * documents; `find-objects.ts`) AND the key's grant row by row
 * (`grantReadPredicate`; guarded by
 * `services/capabilities/__tests__/find-objects.grants.pglite.test.ts`),
 * except skills, which have no read subject yet (as LOAD_SKILL). The
 * libraries catalog (`services/libraries/discover.ts`) ANDs the key's grant on
 * entities and on the Personal library's documents the same way. The spaces
 * catalog reads the person's member spaces (name, purpose, kinds), which no
 * subject here names (`/workspaces` declares entity, project, proposal). A key
 * pinned to a space, project or object never passes it.
 */
export const FIND = READS("tool", "command", "playbook", "automation");

/**
 * THE WORKERS READ (`listWorkersDoor`, Hub `GET /workers`): a playbook's
 * enabled workers, each with its trigger, state, last and next run, run
 * health and the approvals it waits on. Its playbooks are read through the
 * `playbook` grant clause (`visiblePlaybooks`, `scopedDb`), so the door is
 * `NARROWED("playbook", WORKER_VIEW_SUBJECTS)`: admitted on `playbook.read`,
 * pinned or not. What a worker shows beyond its playbook lives in that
 * playbook's space and reads no seam: its automation and runs (`automation`)
 * and its pending approvals (`proposal`). A scoped key gets a worker only
 * when it reads both there (`grantReadsInSpace`); the others are counted as
 * withheld, never answered as an empty list. MCP `synap_list_workers` keeps
 * its stricter `READS` declaration.
 */
export const WORKER_VIEW_SUBJECTS: readonly string[] = [
  "automation",
  "proposal",
];
const LIST_WORKERS = NARROWED("playbook", WORKER_VIEW_SUBJECTS);

/**
 * Does the grant read every one of `subjects` in space `workspaceId`? For
 * each subject, one live scope that grants `<subject>.read` and whose place
 * (the ONE parse, `parsePlace`) is anywhere (unbounded, or an app's pod-wide
 * read: no space pins it, as the grant clause reads it), or spaces that
 * include `workspaceId` (as the grant clause reads a table with a workspace
 * column: `grantReadClause`). A scope pinned to projects or objects never
 * qualifies (fail closed: a space-wide row such as an automation has no
 * project or object path), nor any pinned scope for a row in no space
 * (`null`). A scope whose place does not parse (an empty space list)
 * reaches nothing.
 */
export function grantReadsInSpace(
  grant: KeyGrant,
  subjects: readonly string[],
  workspaceId: string | null
): boolean {
  const holder = holderOfGrant(grant);
  const reaches = (scope: GrantScope): boolean => {
    if (scope.projectIds || scope.entityIds) return false;
    let place: ReturnType<typeof parsePlace>;
    try {
      place = parsePlace(scope, holder);
    } catch {
      return false; // not a place (PlaceError): it reaches no space
    }
    if (place.kind === "unbounded" || place.kind === "pod") return true;
    return (
      place.kind === "spaces" &&
      workspaceId !== null &&
      place.ids.includes(workspaceId)
    );
  };
  return subjects.every((subject) =>
    grant.scopes.some(
      (scope) =>
        reaches(scope) &&
        scope.permissions.some((p) =>
          patternMatches(p, { subject, action: "read" })
        )
    )
  );
}

/**
 * What a fenced key reads of the SCHEMA (`GET /discover`, founder decision
 * D3) in space `workspaceId`, or with `null` at the base lens (no space).
 *
 * Which scopes count (security review S3):
 *  - a scope pinned to SPACES counts for a space it names, never at the base
 *    lens;
 *  - an app's POD-WIDE read (`place: pod`: named kinds, no space) never reaches
 *    a space BY ITSELF: it counts in a space only beside a spaces scope that
 *    reaches it (an app granted that space), and at the base lens;
 *  - an unbounded scope (a key's, no pin) counts everywhere;
 *  - a scope pinned to projects or objects, a deny-all scope or one whose
 *    place does not parse never counts (fail closed, as `grantReadsInSpace`:
 *    a kind's schema and its counts are space-wide).
 *
 *  - `reachesSpace`: one counting scope exists (else the door refuses);
 *  - `kinds`: the kinds they read (`entity.<kind>.read`; `all` for
 *    `entity.read` / `*`), the union;
 *  - `roles`: they read roles (`facet.read`);
 *  - `relations`: they read the relation vocabulary (`relation.read` or
 *    `relation_def.read`).
 */
export function discoverGrantReach(
  grant: KeyGrant,
  workspaceId: string | null
): {
  reachesSpace: boolean;
  kinds: "all" | ReadonlySet<string>;
  roles: boolean;
  relations: boolean;
} {
  const holder = holderOfGrant(grant);
  const placed = grant.scopes.flatMap((scope) => {
    if (scope.permissions.length === 0) return [];
    if (scope.projectIds || scope.entityIds) return [];
    try {
      return [{ scope, place: parsePlace(scope, holder) }];
    } catch {
      return []; // not a place (PlaceError): it reaches nothing
    }
  });
  const spacesReach = placed.some(
    ({ place }) =>
      place.kind === "spaces" &&
      workspaceId !== null &&
      place.ids.includes(workspaceId)
  );
  const reaching = placed
    .filter(({ place }) =>
      place.kind === "unbounded"
        ? true
        : place.kind === "pod"
          ? workspaceId === null || spacesReach
          : place.kind === "spaces" &&
            workspaceId !== null &&
            place.ids.includes(workspaceId)
    )
    .map(({ scope }) => scope);
  let kinds: "all" | Set<string> = new Set<string>();
  for (const scope of reaching) {
    const allowed = allowedQualifiers(scope, "entity", "read");
    if (allowed === "all") {
      kinds = "all";
      break;
    }
    for (const k of allowed) kinds.add(k);
  }
  const reads = (subject: string) =>
    reaching.some((scope) =>
      scope.permissions.some((p) =>
        patternMatches(p, { subject, action: "read" })
      )
    );
  return {
    reachesSpace: reaching.length > 0,
    kinds,
    roles: reads("facet"),
    relations: reads("relation") || reads("relation_def"),
  };
}

/**
 * What an entity LIST (`GET /entities`, `GET /users/:id/entities`) asks of a
 * fenced grant that NO scope of it can answer, or `null` when one scope
 * might return a row. The list reads through the entity floor with the grant
 * ANDed, so a list the grant cannot reach at all would answer `200 []`: an
 * empty list where the truth is "not allowed" (finding 88167026: Synap AI
 * said "zero tasks across the pod"). The door refuses it instead, naming the
 * permission that would open it (`entity.<kind>.read`).
 *
 * Refuse only when certain: a scope reads the list when it reads entities of
 * `profileSlug` (any kind when none is asked) AND its place reaches the asked
 * space: anywhere (unbounded, or an app's pod-wide read), spaces that include
 * it, or a project or object pin (those may hold rows in any space; the floor
 * narrows them). Without a `workspaceId` any place reaches. A scope whose
 * place does not parse reaches nothing.
 */
export function entityListOutsideGrant(
  grant: KeyGrant,
  query: { profileSlug?: string; workspaceId?: string | null }
): { missing: string; workspaceId: string | null } | null {
  const holder = holderOfGrant(grant);
  const workspaceId = query.workspaceId ?? null;
  const readsKind = (scope: GrantScope): boolean => {
    const kinds = allowedQualifiers(scope, "entity", "read");
    if (kinds === "all") return true;
    return query.profileSlug
      ? kinds.includes(query.profileSlug)
      : kinds.length > 0;
  };
  const reachesSpace = (scope: GrantScope): boolean => {
    if (workspaceId === null || scope.projectIds || scope.entityIds)
      return true;
    let place: ReturnType<typeof parsePlace>;
    try {
      place = parsePlace(scope, holder);
    } catch {
      return false; // not a place (PlaceError): it reaches no space
    }
    if (place.kind === "unbounded" || place.kind === "pod") return true;
    return place.kind === "spaces" && place.ids.includes(workspaceId);
  };
  if (grant.scopes.some((s) => readsKind(s) && reachesSpace(s))) return null;
  return {
    missing: `entity.${query.profileSlug ?? "*"}.read`,
    workspaceId,
  };
}

/** The 403 message of a list {@link entityListOutsideGrant} refused. */
export function entityListOutsideMessage(refusal: {
  missing: string;
  workspaceId: string | null;
}): string {
  const where = refusal.workspaceId ? ` in space ${refusal.workspaceId}` : "";
  return `This key's grant does not let it list these records${where}: it needs '${refusal.missing}'${where ? " there" : ""}. Nothing was read: this is a refusal, not an empty list. The person can widen this access in pod admin.`;
}

/** Does one live scope grant `<subject>.read`, whatever it is pinned to? */
function grantReadsSubject(grant: KeyGrant, subject: string): boolean {
  return grant.scopes.some((scope) =>
    scope.permissions.some((p) =>
      patternMatches(p, { subject, action: "read" })
    )
  );
}

/**
 * Does one live scope grant `<subject>.<action>`, whatever it is pinned to?
 * For a qualified subject, on at least one qualifier (an intent, a kind).
 */
export function grantHoldsAction(
  grant: KeyGrant,
  subject: string,
  action: string
): boolean {
  const qualified = (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(
    subject
  );
  return grant.scopes.some((scope) => {
    if (!qualified)
      return scope.permissions.some((p) =>
        patternMatches(p, { subject, action })
      );
    const allowed = allowedQualifiers(scope, subject, action);
    return allowed === "all" || allowed.length > 0;
  });
}

/**
 * Is ONE scope pinned to some spaces, projects or objects? A project pin is
 * narrowed exactly like a space pin (app-permission plan 8189ae7c, W1): the
 * row reads behind `SEAMED` and `NARROWED` doors AND the grant clause, and
 * `grant-read.ts` gives sessions, proposals, channels, views, goals, records,
 * their bodies and edges a project path (`projectReach`), so a project-pinned
 * key passes those doors and reads the project's rows. An aggregate `READS`
 * door cannot narrow row by row, so it refuses a project pin as it refuses a
 * space pin. Events have no project path (`scopeReadsDevEvents`).
 */
function scopeIsPinned(scope: GrantScope): boolean {
  return Boolean(scope.workspaceIds || scope.projectIds || scope.entityIds);
}

/** Does ONE scope read `subject` everywhere (every kind, no narrowing)? */
function scopeReadsUnbounded(scope: GrantScope, subject: string): boolean {
  if (scopeIsPinned(scope)) return false;
  if ((QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(subject))
    return allowedQualifiers(scope, subject, "read") === "all";
  return scope.permissions.some((p) =>
    patternMatches(p, { subject, action: "read" })
  );
}

/** Is a key bounded on this door by its grant? */
export function grantBoundsDoor(
  door: FencedReadDoor | undefined,
  grant: KeyGrant
): boolean {
  if (!door || door.bound === "refused") return false;
  if (door.bound === "seamed") return true;
  if (door.bound === "person") return grantReadsSubject(grant, door.subject);
  if (door.bound === "narrowed")
    return (
      grantHoldsAction(grant, door.subject, door.action) ||
      (door.orReadsFull === true &&
        door.full.length > 0 &&
        grantBoundsDoor(READS(...door.full), grant)) ||
      (door.orHolds ?? []).some((permission) => {
        const dot = permission.indexOf(".");
        return grantHoldsAction(
          grant,
          permission.slice(0, dot),
          permission.slice(dot + 1)
        );
      })
    );
  // A deny-all scope (`permissions: []`) reads nothing — `every` over a door
  // that declares no subject would otherwise let it through.
  return grant.scopes.some(
    (scope) =>
      scope.permissions.length > 0 &&
      door.subjects.every((s) => scopeReadsUnbounded(scope, s))
  );
}

/**
 * A grant that bounds nothing beyond the human floor needs no fence. ANY limit
 * counts as narrowing — a `*` pinned to a space, project or object is fenced
 * like any scoped key (S1, 2026-10-20; `isFullAccessGrant` sees the pin).
 */
export function isFencedGrant(grant: KeyGrant | null | undefined): boolean {
  return Boolean(grant) && !isFullAccessGrant(grant!);
}

/**
 * May this request's key read a session's HOLDER (`session-holder.ts`) beside
 * the row, when the packet is withheld? The holder names the agent on the
 * session, its computer and whether anything runs it: the person's agent
 * roster, what GET /agent-users serves. Every unfenced caller may; a fenced
 * key when it reads `agent`, bounded as that door (PERSON).
 */
export function sessionHolderReadable(
  grant: KeyGrant | null | undefined
): boolean {
  return !isFencedGrant(grant) || grantBoundsDoor(PERSON("agent"), grant!);
}

/**
 * The person's devices beside the agent roster (`synap_list_agents`
 * `devices[]`): `devices` rows, read under `installation` (GRANT_READ_SPECS).
 * The roster's `computers[]` is not narrowed by a grant, so `devices[]` is
 * given only to a key that reads it whole: one scope reading `installation`
 * with no narrowing. Any other fenced key is told it is not granted, never
 * handed an empty list.
 */
const DEVICES_READ = READS("installation");

/** May this request's key read `devices[]` (null grant = a person, always)? */
export function devicesReadableByGrant(
  grant: KeyGrant | null | undefined
): boolean {
  return !isFencedGrant(grant) || grantBoundsDoor(DEVICES_READ, grant!);
}

/**
 * What is installed on the person's computers (installations, 0409), read
 * under `installation` like a PERSON door: the person's own rows, which no
 * space holds. MCP `synap_list_installations` is exactly this door.
 */
export const INSTALLATIONS_READ = PERSON("installation");

/**
 * May this request's key read the person's installations through the owner
 * floor and its grant (`listInstallations`)? Every unfenced caller may; a
 * fenced key when its grant reads `installation`, bounded as that PERSON
 * door. `GET /installations` admits one more caller on its own floor: a
 * computer's own key reading what is installed on ITSELF (owner and machine,
 * as the host-job routes floor), whatever its grant names. A key minted
 * before `installation` joined the AI preset (2026-11-07) carries no such
 * permission, and the CLI's `synap tools list` is that key's read.
 */
export function installationsReadableByGrant(
  grant: KeyGrant | null | undefined
): boolean {
  return !isFencedGrant(grant) || grantBoundsDoor(INSTALLATIONS_READ, grant!);
}

/**
 * An id in a REST path: uuid-shaped, so a future static sibling
 * (`/projects/summary`, `/focus-sessions/<word>`) is NOT admitted by a
 * declaration that names an id. Every id below is a uuid; a door whose id is
 * not one names its own pattern (`/users/me`, `/package-updates/<slug>`).
 */
const ID = "[0-9a-fA-F-]{36}";
/** A declared path, `:id` standing for one uuid, an optional trailing `/`. */
const route = (path: string): RegExp =>
  new RegExp(`^${path.replace(/:id/g, ID)}/?$`);

/** Hub REST GET routes that read only through a seam (relative to /api/hub). */
export const GRANT_SAFE_REST_READS: readonly RegExp[] = [
  // Self-introspection: the caller's own identity and key, from the request
  // context — no row a grant bounds. Every key must be able to ask "who am I"
  // (the CLI's agent installers do, right after a device-flow approval).
  /^\/users\/me\/?$/,
  /^\/auth\/status\/?$/,
  // What the calling credential holds, by place (`describeOwnGrant`): the
  // grant entered for this request and the names of the spaces it already
  // names — an app reads it to say what it can see.
  /^\/auth\/grant\/?$/,
  // What the pod is for (R4, `podScopeText`): the pod's own setting, no row
  // a grant bounds. Every AI must know it before it reads anything else.
  /^\/pod\/purpose\/?$/,
  // `userId` is the caller's own id or `me` (rest/entities.ts).
  new RegExp(`^/users/(?:me|${ID})/entities/?$`),
  // The list door. Every branch reads through `entities.getEntities` (the
  // seamed `entities.list` floor), and full-text `q` ranks in Typesense, then
  // `search.search` re-reads its hits through that same floor for a fenced
  // grant (`withinGrantSearchHits`, services/retrieval/). `filters` are
  // ANDed inside that floor (only narrow); `includeWorkspace` names only the
  // spaces of the rows returned (entities.filters-space-names.pglite.test.ts).
  // `includeRelations` reads each row's edges through `scopedDb(relations)`
  // and names the other end only through the `GET /entities/{id}` floor,
  // both with the grant ANDed (services/links/relation-ends.ts;
  // graph-reads.pglite.test.ts).
  /^\/entities\/?$/,
  // The count door (`entities.countEntities` → `entities.count`): the SAME
  // WHERE as the list (`entityListConditions`: the seamed floor, the grant
  // ANDed, the filters), with no row read — it counts only what the list door
  // above would return to this key.
  /^\/entities\/counts\/?$/,
  // The time window (`entities.windowEntities` → `entities.window`,
  // services/time-window/read-time-window.ts): every row it returns is an
  // entity read through the list's floor (`entityLensWhere` /
  // `entityReadVisibleWhere`, the grant ANDed by `userVisibleWhere`, then
  // `projectLensWhere` and `listableEntityWhere`); a role's date is read only
  // on a facet under `facetVisibilityConditions` with the request's
  // `grantSpaces`. It also reads which properties declare a temporal role
  // (schema, as the list reads a kind's slug). Pinned with a scoped grant in
  // entities/window.pglite.test.ts.
  /^\/entities\/window\/?$/,
  // `GET /search` (`search.search`): the same floor as the list door's `q`. Typesense ranks what the PERSON may see, then
  // for a fenced grant the page's entity hits are re-read through the entity read floor and EVERY other hit (documents,
  // views, channels, agents) is dropped (`withinGrantSearchHits`, finding cce86e6b), so a scoped key gets only entity
  // hits its grant reads. The AI service's `search_unified` tool calls it. Its siblings do NOT go through that floor and
  // stay unclassified: `/search/collection`, `/search/documents`, `/vector-search`.
  /^\/search\/?$/,
  route("/entities/:id"),
  route("/entities/:id/connections"),
  route("/entities/:id/facets"),
  route("/documents/:id"),
  route("/documents/:id/raw"),
  // A file entity's signed GET: `signFileEntityUrl` → `loadSignableFileEntity`
  // reads the entity through `scopedDb` (grant ANDed), then only the document
  // that entity's OWNER owns — no row beyond the granted entity is reached.
  route("/files/:id/url"),
  // `relations.list` (`scopedDb(relations)` + `readDependencyRelations`);
  // `sourceIds` / `targetIds` only narrow it, and `includeEnds` names an end
  // only through the `GET /entities/{id}` floor, the grant ANDed
  // (services/links/relation-ends.ts).
  /^\/relations\/?$/,
  route("/projects/:id/outputs"),
  /^\/tracks\/?$/,
  route("/tracks/:id"),
  /^\/artifacts\/?$/,
  /^\/commands\/?$/,
  route("/commands/:id"),
  // `listPlaybooksDoor` / `getPlaybookDoor` → `playbooks.listAllPage` /
  // `playbooks.get`: `scopedDb(...).predicate(playbooks)` / `findFirst`
  // (subject `playbook`), and the method's project count reads tracks and
  // projects with their grant clauses (`countProjectsUsingMethods`).
  /^\/playbooks\/?$/,
  route("/playbooks/:id"),
  // A corpus import's poll (rest/capture.ts): the job its caller submitted
  // (`data.userId`, the 404 floor) and, for a scoped key, the job that key
  // queued (`data.apiKeyId`, stamped by `/import/enqueue-corpus`). Its run
  // progress is read owner-floored on the job's own session; the queue
  // counts it adds are numbers only, never another job's data.
  route("/import/corpus-job/:id"),
  /^\/brand\/kit\/?$/,
  // Read only through the grant-aware channel / session helpers
  // (utils/channel-visibility.ts, access/session-visibility.ts):
  /^\/channels\/?$/,
  /^\/threads\/?$/,
  route("/threads/:id/messages"),
  // An object's comment threads (`listObjectComments`, rest/comments.ts): the
  // object through its read floor (`assertObjectReadable`: `scopedDb` for an
  // entity, grant ANDed; `loadReadableDocument` for a document), its room
  // through `canUserSeeChannel`, then only that room's anchored messages. A
  // session's screen comments: the session through `sessionReadableWhere`
  // (owner + the key's grant, `session` subject), then its room the same way.
  /^\/comments\/?$/,
  route("/threads/:id/branches"),
  /^\/messaging\/channels\/?$/,
  /^\/messaging\/linked-unread\/?$/,
  /^\/focus-sessions\/?$/,
  // What waits on the caller (`listNeedsYouOwed`): focus_sessions floored by
  // `sessionReadableWhere` (owner + the key's grant, `session` subject); an
  // ask's `lookedAt` titles through `scopedDb`; and the display name of each
  // returned session's first roster agent (the `agentIds` the list door above
  // already returns, named).
  /^\/focus-sessions\/owed\/?$/,
  // Read only through ownerPrivateVisibleWhere (grant hook, `project` subject)
  // plus seamed entity reads:
  /^\/projects\/?$/,
  route("/projects/:id"),
  route("/projects/:id/digest"),
  // The caller's own webhook subscriptions: a key lists only those it
  // created (S2) — no row a grant bounds.
  /^\/webhooks\/?$/,
  // Key requests (keys plan Decision 4): the keys THIS caller requested
  // (`key_requests.requester_user_id`) and the templates it may request from
  // (built-ins + the person's own roles) — no row a grant bounds. A computer's
  // key is fenced, and `synap keys list|templates` must still answer.
  /^\/keys\/requested\/?$/,
  /^\/keys\/templates\/?$/,
  // A pod app reads its OWN ask for one more thing (`readAppAccessAsk`,
  // services/app-access-ask.ts): the ask must be of the app the caller's
  // grant names, filed for the caller (else 404) — no row a grant bounds.
  // An app whose grant does not yet reach a space must read whether its
  // person allowed it.
  route("/apps/access-requests/:id"),
  // An agent reads its OWN ask the same way (`readAgentAccessAsk`,
  // services/agent-access-ask.ts): an ask of the agent whose key calls,
  // filed for the person the key acts for (else 404) — no row a grant bounds.
  route("/agents/access-requests/:id"),
  /^\/views\/?$/, // hub views.listViews: viewReadableWhere + grantReadPredicate(views)
  /^\/proposals\/?$/, // hub proposals.listProposals: proposalUserFloor (+ grant)
  // The built-in skill packages' SKILL.md files, read from the image's
  // `skills/` folder (`getSkillPackages`): no pod row at all. The CLI's
  // skills installer reads them with the computer's key.
  /^\/skills\/system\/?$/,
];

/**
 * What GET /focus-sessions/:id reads beyond the row: the continuation packet
 * (continuation-packet.ts: proposals, links, sessions, projects, room
 * messages, playbook runs) and the outcomes (session-outputs.ts: artifacts,
 * links, proposals, entities, documents, views, automations, playbooks,
 * tracks, projects). The same projection as MCP `synap_get_session`.
 */
export const SESSION_PACKET_SUBJECTS: readonly string[] = [
  "session",
  "channel",
  "proposal",
  "document",
  "entity",
  "artifact",
  "link",
  "view",
  "automation",
  "playbook",
  "track",
  "project",
];

/** What the package preview reads from the pod (POST /packages/preflight). */
export const PACKAGE_PREFLIGHT_SUBJECTS: readonly string[] = [
  "entity",
  "project",
  "proposal",
];

/**
 * May this request's key read the pod's parts of a package preview (the
 * target space, the kinds it would reuse, the rows an update would change)?
 * Every unfenced caller may; a fenced key only when one scope reads every
 * subject unbounded. Otherwise POST /packages/preflight answers what the
 * package brings and says the rest was withheld.
 */
export function packagePreflightReadable(
  grant: KeyGrant | null | undefined
): boolean {
  return (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...PACKAGE_PREFLIGHT_SUBJECTS), grant!)
  );
}

/**
 * May this request's key read a session's whole packet? Every unfenced
 * caller may (a person, a full-access key); a fenced key only when one scope
 * reads every subject of it unbounded. Otherwise GET /focus-sessions/:id
 * answers the row alone and says the packet was withheld.
 */
export function sessionPacketReadable(
  grant: KeyGrant | null | undefined
): boolean {
  return (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...SESSION_PACKET_SUBJECTS), grant!)
  );
}

/**
 * What THE work graph (`buildWorkGraph`, work-graph.ts) reads WHOLE: session
 * rows (sessionListConditions), links (blocked_by, spawned_from,
 * targets/produced), the next move's reads (proposals, room inboxes,
 * cross-kind blockers on entities and tracks), liveness (chat turns, events,
 * proposals) and the derived interactions (events, automation runs). MCP
 * `synap_get_work_graph` admits only a key that reads all of it unbounded.
 */
export const WORK_GRAPH_SUBJECTS: readonly string[] = [
  "session",
  "link",
  "proposal",
  "channel",
  "event",
  "automation",
  "entity",
  "track",
];

/**
 * What one key's grant lets the work graph draw (Operations view, founder
 * decision D1, 17 Nov 2026). A key that reads every subject unbounded (and
 * every unfenced caller) gets the graph whole. Any other key the fence
 * admitted (`NARROWED("session", …)`: it holds `session.read`) gets:
 *  - the SESSIONS its grant reads (`sessionReadableWhere` ANDs the grant), and
 *    how many the person could see in the same window that it does not;
 *  - the edges BETWEEN two of those sessions (`spawned_from`, `blocked_by`):
 *    the same session-to-session reads the packet's `children` and `parent`
 *    floor on the session rule alone;
 *  - each session's standing hold (its own row's status);
 *  - the PRs the sessions RECORDED (their own outcome slots), without the
 *    recorded PR facts (events anywhere in the pod: no pinned key reads them);
 *  - who holds each session only when the key reads `agent` (the PERSON door
 *    `sessionHolderReadable`, as GET /focus-sessions/:id does);
 *  - never the next move, the derived interactions, the waits on another
 *    session's output, or the goals: their reads cross subjects the key does
 *    not hold. Each is said withheld, never an empty answer.
 */
export type WorkGraphReach =
  { whole: true } | { whole: false; holder: boolean; goals: boolean };

export function workGraphReach(
  grant: KeyGrant | null | undefined
): WorkGraphReach {
  if (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...WORK_GRAPH_SUBJECTS), grant!)
  ) {
    return { whole: true };
  }
  return {
    whole: false,
    holder: sessionHolderReadable(grant),
    // The goals are read through the track floor with the grant ANDed; served
    // only when that floor removes nothing (one scope reads `track` unbounded).
    goals: grantBoundsDoor(READS("track"), grant!),
  };
}

/**
 * What `readStatusOf` (services/status/status-read.ts) reads WHOLE when asked
 * for every part: the things, goals, sessions and runs it names, and what each
 * part reads about them (proposals, links, rooms, dev events, playbook runs,
 * projects). `GET /orient?statusOf=` is the aggregate door (ORIENT: a pinned
 * key never passes it); `GET /status-of` is the per-subject door beside it.
 */
export const STATUS_OF_SUBJECTS: readonly string[] = [
  "entity",
  "session",
  "track",
  "proposal",
  "channel",
  "link",
  "event",
  "playbook",
  "project",
];

/**
 * The `include` parts `GET /status-of` answers a key that does not read
 * {@link STATUS_OF_SUBJECTS} unbounded. `moves` (its step's declared options)
 * and `history` (the timeline kept to status events and its stage ledger)
 * read only the named subject's own floored record. `work` is answered as a
 * PROJECTION (`status-of-narrowed-work.ts`, D7, 21 Nov 2026): the sessions
 * listed are read through the session floor, which ANDs the key's grant, and
 * each field is an allow-listed copy of what that session row (or its stage
 * ledger) already says; the gate proposals it names are kept only when the
 * access layer's proposal floor (which ANDs the grant) reads them, a runner's
 * name only when the key reads the person's agents
 * ({@link sessionHolderReadable}); proposals, the next move, the hold's
 * reference and the last completion are withheld. Every other part (`signals`,
 * `links`, `rollup`, `reactions`) reads rows beyond the subject that no grant
 * clause bounds, and is withheld.
 */
export const STATUS_OF_NARROWED_INCLUDES: readonly string[] = [
  "moves",
  "history",
  "work",
];

/**
 * What one key's grant lets `GET /status-of` answer. Whole for an unfenced
 * caller or a key reading every subject unbounded. Any other key the fence
 * admitted (it holds `entity.read`) gets, for each id its grant reads (an
 * entity, goal, session or run through the floors that AND the grant; an id
 * it cannot read is `unknown`, as one that does not exist), the answer
 * without what reads past the subject: the parts in
 * {@link STATUS_OF_NARROWED_INCLUDES} only, and no `waitingOn`, `blocker`,
 * `nextMove`, `hold`, `roles` or `account` on the subject itself (each reads
 * proposals, slots, holds or roles by subject id with no grant clause); its
 * `work` is the floored projection named on that constant.
 */
export type StatusOfReach = { whole: true } | { whole: false };

export function statusOfReach(
  grant: KeyGrant | null | undefined
): StatusOfReach {
  return !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...STATUS_OF_SUBJECTS), grant!)
    ? { whole: true }
    : { whole: false };
}

/** What `readTimeline` (services/timeline/read-timeline.ts) reads WHOLE. */
export const TIMELINE_SUBJECTS: readonly string[] = [
  "track",
  "session",
  "event",
  "proposal",
];

/**
 * What one key's grant lets the timeline read. Whole for an unfenced caller or
 * a key reading every subject unbounded. Any other key the fence admitted
 * (it holds `session.read`) reads only a SESSION's timeline, through the
 * session floor with its grant: the session's start, its status and stage
 * moves, its slots' history (the session's own rows) and the children it
 * spawned (under the same floor); the decisions filed in it only when one
 * scope reads `proposal` unbounded; its room posts only when one scope reads
 * `channel` unbounded; its runners only when it reads the person's agents
 * (`sessionHolderReadable`); never the dev facts of its PRs and jobs (events
 * anywhere in the pod). A goal's or a PR's timeline is refused it (403): both
 * read only rows outside the session floor.
 */
export type TimelineReach =
  | { whole: true }
  | {
      whole: false;
      decisions: boolean;
      roomPosts: boolean;
      runners: boolean;
    };

export function timelineReach(
  grant: KeyGrant | null | undefined
): TimelineReach {
  if (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...TIMELINE_SUBJECTS), grant!)
  ) {
    return { whole: true };
  }
  return {
    whole: false,
    decisions: grantBoundsDoor(READS("proposal"), grant!),
    roomPosts: grantBoundsDoor(READS("channel"), grant!),
    runners: sessionHolderReadable(grant),
  };
}

/**
 * What THE needs-you read (`signals.needsYou`: Hub `GET /needs-you`, MCP
 * `synap_needs_you`) reads WHOLE: sessions and their asks, proposals, the
 * room-pointer notifications and the things they are about. MCP admits only a
 * key that reads all of it unbounded; Hub REST also admits a key holding
 * `session.read` and NARROWS the read for it (`needsYouWithheld`, signals).
 */
export const NEEDS_YOU_SUBJECTS: readonly string[] = [
  "session",
  "proposal",
  "channel",
  "entity",
];

/**
 * May this request's key read the whole needs-you read? Every unfenced caller
 * may (a person, a full-access key); a fenced key only when one scope reads
 * every subject of it unbounded (the MCP door's rule). Any other key the fence
 * admitted (`NARROWED("session", …)`) gets the halves its grant bounds, the
 * rest said withheld.
 */
export function needsYouReadableWhole(
  grant: KeyGrant | null | undefined
): boolean {
  return (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...NEEDS_YOU_SUBJECTS), grant!)
  );
}

/**
 * What the LENS PAGE (`signals.list({ lens: "page" })`: Hub `GET
 * /attention/lens-page`) reads WHOLE: the needs-you subjects plus the data
 * `event`s of its Happened class (`events.read`, floored on the person only).
 * A key the fence admitted (`NARROWED("session", …)`) that does not read every
 * one unbounded gets the halves its grant bounds (`needsYouWithheld`), the
 * ledger and Produced through the session / proposal / run floors that AND
 * its grant, and `withheld` naming the rest (the data events among them).
 */
export const LENS_PAGE_SUBJECTS: readonly string[] = [
  ...NEEDS_YOU_SUBJECTS,
  "event",
];

export function lensPageReadableWhole(
  grant: KeyGrant | null | undefined
): boolean {
  return (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...LENS_PAGE_SUBJECTS), grant!)
  );
}

/**
 * What a playbook run's FULL detail (`getRun`, GET /runs/:id) reads beyond the
 * run row: its session card, room activity and agents, the records it
 * produced, its proposals, its turn ledger and telemetry events.
 */
export const RUN_DETAIL_SUBJECTS: readonly string[] = [
  "playbook",
  "session",
  "channel",
  "proposal",
  "entity",
  "link",
  "event",
  "agent",
];

/**
 * May this request's key read a run's whole detail? Every unfenced caller
 * may; a fenced key only when one scope reads every subject of it unbounded.
 * Otherwise GET /runs/:id answers a ONE-SHOT run's record alone (its
 * `generation`, about a subject the grant reaches) and says the rest was
 * withheld (`run-record-for-key.ts`).
 */
export function runDetailReadable(grant: KeyGrant | null | undefined): boolean {
  return (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...RUN_DETAIL_SUBJECTS), grant!)
  );
}

/**
 * What `readWorkRelease` (services/dev-loop/work-release.ts) reads: the
 * `dev.repo_snapshot` events, the sessions the PRs belong to, and their
 * liveness (chat turns, events, proposals, room notes).
 */
export const WORK_RELEASE_SUBJECTS: readonly string[] = [
  "event",
  "session",
  "channel",
  "proposal",
];

/** What one key's grant lets the release read draw. */
export interface WorkReleaseReach {
  /**
   * Nothing narrowed: a person, an unfenced key, or a key with one scope
   * that reads every subject unbounded (the door's rule before it was
   * narrowed).
   */
  full: boolean;
  /**
   * The spaces whose snapshots it reads: the pins of every scope that reads
   * `event` on the `dev` family (or every family); `"all"` when one such
   * scope has no space pin, or when `full`. Empty = none (withheld).
   */
  snapshotSpaces: "all" | readonly string[];
  /** The parts it does not reach. Empty when `full`. */
  withheld: readonly WorkReleasePart[];
  /**
   * Which recorded PR facts it reads:
   *  - `"all"`: every fact of every PR its snapshots name (`full`, or a scope
   *    reading every dev event);
   *  - `"merge"`: only the MERGE facts (state, when, into the default branch,
   *    live on this pod) of the PRs drawn as ROWS of the snapshots it reads
   *    (`prs`, `mergedToday`): PRs it already sees, number, title and url;
   *  - `"none"`: `pullRequests` is withheld.
   */
  factsRead: "all" | "merge" | "none";
}

/**
 * Does this scope read the `dev.*` events (the snapshots)? Its `event` read
 * names the `dev` family or every family, and it is pinned to nothing an
 * event row cannot be matched on: an event has a space but no project path
 * and no object id a project or object pin could name.
 */
function scopeReadsDevEvents(scope: GrantScope): boolean {
  if (scope.projectIds || scope.entityIds) return false;
  const families = allowedQualifiers(scope, "event", "read");
  return families === "all" || families.includes("dev");
}

/**
 * May this scope RECORD a `dev.*` event (`event.create`, `event.dev.create`,
 * `*`), whatever its pins? Such a key could post a snapshot of its own naming
 * any PR, so a snapshot it reads proves nothing about what it already sees.
 */
function scopeCreatesDevEvents(scope: GrantScope): boolean {
  const families = allowedQualifiers(scope, "event", "create");
  return families === "all" || families.includes("dev");
}

/**
 * THE release read's rule for a key (founder finding 4d14ce47, 2026-10-30).
 * A key that reads every subject unbounded keeps the whole read. Any other
 * key the fence admitted (`NARROWED("event", …)`) reads:
 *  - SNAPSHOTS stamped in the spaces of a scope that reads `dev` events. A
 *    snapshot posted pod-wide (no space) is a personal event, which no pinned
 *    grant reaches, as for every event: the producer stamps a space
 *    (`SNAPSHOT_WORKSPACE_ID`) for that space's apps to read it. A scope
 *    reading `dev` events with no space pin reads every snapshot.
 *  - SESSIONS through their grant clause (`sessionReadableWhere`), when a
 *    scope reads `session`.
 *  - the recorded PR FACTS (`dev.pr_*`, `ci.finished`): they are recorded
 *    anywhere in the pod (the producers stamp no space). A scope that reads
 *    every dev event (no space pin) reads them all. A key pinned to spaces
 *    reads only the MERGE facts (merged or closed, when, into the default
 *    branch, live on this pod) of the PRs it ALREADY SEES: the rows of the
 *    snapshots it reads, whose number, title and url it holds (founder,
 *    option B, 2 Dec 2026). Never their checks, never a PR its snapshots do
 *    not draw as a row (a `dependsOn` or `fixedBy` reads as the snapshot
 *    says). Withheld from a key that may itself record dev events: a snapshot
 *    it wrote could name any PR.
 *  - never the HOLDERS: "working now" is measured from activity anywhere in
 *    the pod (events, proposals, room turns of the session), which a narrowed
 *    key cannot all see, and a partial measure would read "quiet" while an
 *    agent works. Withheld, never guessed.
 */
export function workReleaseReach(
  grant: KeyGrant | null | undefined
): WorkReleaseReach {
  if (
    !isFencedGrant(grant) ||
    grantBoundsDoor(READS(...WORK_RELEASE_SUBJECTS), grant!)
  ) {
    return {
      full: true,
      snapshotSpaces: "all",
      withheld: [],
      factsRead: "all",
    };
  }
  const snapshotScopes = grant!.scopes.filter(scopeReadsDevEvents);
  const snapshotSpaces = snapshotScopes.some((s) => !s.workspaceIds)
    ? "all"
    : [...new Set(snapshotScopes.flatMap((s) => [...s.workspaceIds!]))];
  const readsSnapshots = snapshotSpaces === "all" || snapshotSpaces.length > 0;
  // DEFAULT-CLOSED: every part is classified here, and `satisfies` makes a
  // part added to `WORK_RELEASE_SOURCE_STATES` without a line below a BUILD
  // error. A part is withheld unless its predicate says the grant reads it.
  const mayRead = {
    snapshots: () => readsSnapshots,
    sessions: () => grantReadsSubject(grant!, "session"),
    // Never for a narrowed key (see the rule above).
    holders: () => false,
    // Every fact with a scope reading every dev event; else the merge facts
    // of its snapshots' rows, only when it reads a snapshot it cannot have
    // written (see the rule above).
    pullRequests: () =>
      snapshotSpaces === "all" ||
      (readsSnapshots && !grant!.scopes.some(scopeCreatesDevEvents)),
  } satisfies Record<WorkReleasePart, () => boolean>;
  // Derived from the parts themselves, so a part with no predicate at runtime
  // (a stale build) is withheld, never served.
  const readable: Partial<Record<WorkReleasePart, () => boolean>> = mayRead;
  const withheld = (
    Object.keys(WORK_RELEASE_SOURCE_STATES) as WorkReleasePart[]
  ).filter((part) => !readable[part]?.());
  const factsRead = withheld.includes("pullRequests")
    ? "none"
    : snapshotSpaces === "all"
      ? "all"
      : "merge";
  return { full: false, snapshotSpaces, withheld, factsRead };
}

/**
 * Hub REST GET routes that are AGGREGATE reads (P2b): each DECLARES the grant
 * subjects it reads, like `GRANT_REST_POST_READS` and an MCP tool's `access`. A
 * fenced key passes when one of its scopes reads EVERY declared subject with
 * no narrowing — then the grant would remove no row the route returns. A key
 * pinned to a space / project / object, or missing one subject, is refused.
 *
 * These are the routes a scoped AGENT key needs to read the session it works
 * on over REST (the CLI's `session get` / `session wait`), as it already can
 * over MCP (`synap_get_session`). Each route stays owner-floored on the key's
 * LINKED HUMAN (`effectiveUserId`): a declaration bounds WHICH subjects a key
 * reads, never WHOSE rows — no agent reads another person's session here.
 *
 * Subjects were read from the code (2026-10-23); completeness is a review
 * question the classification tripwire cannot see.
 */
export const GRANT_REST_GET_READS: ReadonlyArray<
  readonly [RegExp, FencedReadDoor]
> = [
  // Which messaging accounts the person connected (provider, name, status;
  // never a credential — messaging.accounts-read.pglite.test.ts pins the key
  // set). `messaging` is the subject `messaging_accounts` already reads under
  // (grant-read.ts); the send through one is `messaging.send`.
  // The AI models the pod has enabled, selectable for a chat turn (id, label,
  // provider name, default mark; never a key, base URL or priority, the
  // columns are not even read). No row a grant bounds: a pod-level list, so
  // the gate is the verb that lets an app use it, `chat.stream` (an app that
  // may not run a turn has no use for the list), as POST /chat/stream.
  [/^\/ai-providers\/available\/?$/, NARROWED("chat", [], "stream")],
  // Dictation status (rest/media-transcribe.ts): no pod content; whether an
  // app that may spend the person's AI can record. The POST's gate.
  [/^\/media\/transcribe\/?$/, NARROWED("chat", [], "stream")],
  // GET /chat/turns/:turnId/events (the replay of an app's durable turn): the
  // turn is found through the grant's person and refused when its workspace is
  // beyond `chat.stream` (`findAppTurn`, rest/chat.ts), so the verb that lets an
  // app run a turn is the verb that lets it follow one.
  [/^\/chat\/turns\/[^/]+\/events\/?$/, NARROWED("chat", [], "stream")],
  [/^\/messaging\/accounts\/?$/, PERSON("messaging")],
  // How the person's connected tools are doing (finding 67b6c332, founder,
  // 2026-11-17: an agent could not tell whether a Google connection kept
  // failing to refresh, nor list which providers are connected). The
  // sync-status rows (`getConnectionSyncStatus`, scoped to the CALLER's own
  // connections by `scopeSyncStatusToUser`) carry phase, counts, the
  // `needs_reauth` connection state and the failure class and sentence; the
  // providers list carries provider, connected and the connection id. Neither
  // returns a credential or a token. They are the person's own account-level
  // rows, which no space holds, so a PERSON door on `tool` (the subject
  // `tools` and `mcp_servers` read under, grant-read.ts): the key needs
  // `tool.read`, which the AI read preset holds, whatever it is pinned to.
  // `/connectors/broker-diagnostics` (pod admin only) and
  // `/connectors/connections/:provider` stay unclassified: they are not the
  // health read.
  // GET /connectors/sources/:id/items (Sources S6b): what one feed source
  // brought. Three reads, each through the access layer's grant-aware
  // predicate: the source (`source`), the arrival events of its subscriptions
  // (`event`) and the records they made (`entity`). The subscription ids are
  // read by the source's id once it is visible. A key bounded on any of the
  // three could not see every row the route returns by the same rule, so it is
  // declared READS: a fenced key passes only when one scope reads all three
  // unnarrowed.
  [route("/connectors/sources/:id/items"), READS("source", "event", "entity")],
  [/^\/connectors\/sync-status\/?$/, PERSON("tool")],
  [/^\/connectors\/providers\/?$/, PERSON("tool")],
  // Which agents the person has (id, name, agent type, presence; never a
  // key): an app that hands a run to one of them (`handToAgentId` on
  // POST /playbooks/:id/run) must name it. The person's own roster, which no
  // space holds, so it is a PERSON door: the app asks for `agent.read` and the
  // person ticks it. `agent` is the subject `agent_configs` reads under.
  [/^\/agent-users\/?$/, PERSON("agent")],
  // The same roster with roles and the designated orchestrator (0534),
  // lean by default (`rest/agents.ts`, `readAgentsForHandoff`): what an
  // orchestrator (the intelligence service, an agent) reads to choose who
  // takes work. The person's own roster, which no space holds: the same
  // PERSON door on `agent`, as GET /agent-users and the run-choice read.
  [/^\/agents\/roster\/?$/, PERSON("agent")],
  // The personalities Synap AI can wear on a chat turn (0471, design
  // 880e6ec7): the pod-wide ones and the person's own (registry rule on
  // `personalities`). The person's roster, which no space holds: a PERSON door
  // on `agent`, the subject `personalities` reads under (grant-read.ts).
  [/^\/personalities(?:\/[^/]+)?\/?$/, PERSON("agent")],
  // The person's ONE "last seen" marker (`rest/users.ts`, `user_preferences`
  // owner row): the person's own account-level row, which no space holds, so
  // an app (always pinned to spaces) reads it with `preference.read`. Its write
  // half, `PUT /users/me/seen`, names the gate itself (`preference.update`).
  [/^\/users\/me\/seen\/?$/, PERSON("preference")],
  // What is installed on the person's computers (installations, 0409). The
  // ROUTE bounds it (`rest/installations.ts`), as the waker poll below: a
  // key whose grant reads `installation` (`installationsReadableByGrant`,
  // the PERSON door MCP `synap_list_installations` is) reads through the
  // owner floor and its grant; a computer's own key reads only what is
  // installed on itself (its person's rows on that computer, the host-job
  // floor); every other scoped key is refused there before a row is read.
  [/^\/installations\/?$/, SEAMED],
  // Which of those agents the person assigned to one target (a playbook, a
  // kind, a project, a space): the person's own `assigned_to` row on a target
  // they can see (`readAgentAssignment`), the read half of
  // PUT /agent-users/:id/assignment. Same subject, same PERSON door.
  [/^\/agent-users\/assignments\/?$/, PERSON("agent")],
  // One host job's log (`rest/host-jobs.ts`), the log a computer sent on
  // request: the person's own job of an installation on one of their
  // computers, which no space holds, read through the owner floor. Read under
  // `installation`, the subject `host_jobs` reads under (grant-read.ts).
  [/^\/host-jobs\/[^/]+\/logs\/?$/, PERSON("installation")],
  // Who runs a playbook for the person (`playbooks.runChoice`, slice 5a): the
  // playbook through `scopedDb` (its own grant ANDed, `playbook`), plus the
  // person's remembered choice (their `assigned_to` row) and their agents
  // with each one's wake mark — the roster GET /agent-users serves. Same
  // subject, same PERSON door: an app that asks "who runs this" before a
  // run asks for `agent.read`.
  [route("/playbooks/:id/run-choice"), PERSON("agent")],
  // The person's spaces with their template health (`synap market update`,
  // `market installed`, `orient`): the spaces the person can open, each one's
  // live entity count and the pod-wide count (entities, through
  // `readWorkspaceEntityStats`), the projects using it
  // (`listProjectsUsingWorkspaces`) and where its last template apply stands,
  // with the proposals it waits on (`templateStepsByWorkspace`). The same
  // rule as MCP `synap_list_workspaces`, plus `proposal` for the steps. A
  // space carries no grant subject of its own, so the route cannot narrow
  // its list to a pin: a key pinned to a space, project or object stays
  // refused (finding de33a075: a computer's key, unpinned, was refused).
  [/^\/workspaces\/?$/, READS("entity", "project", "proposal")],
  // A frame's context (`resolveSurfaceContext`, frame contract v3): the
  // anchor (an entity, a document, a project, a goal, a session, a playbook,
  // a view, a space or a kind), the space and project it sits in, and the
  // project's brand (rows of the Brand space). Most of it reads through
  // `scopedDb` (grant ANDed), but a space and a kind have no grant subject
  // and the brand reads the Brand space's rows: a key pinned to a space,
  // project or object stays refused, as for `/workspaces`.
  [
    /^\/surfaces\/context\/?$/,
    READS(
      "entity",
      "document",
      "project",
      "track",
      "session",
      "playbook",
      "view"
    ),
  ],
  // What is installed, every kind (`installed.ts`): the spaces' template
  // state and steps (proposals), capabilities (subject `tool`, as MCP
  // `synap_list_capabilities`), views, skills, automations and cells
  // (`widget`), in the person's spaces and pod-wide. `?drift=true` adds the
  // write-free reconcile preview, which reads the same views, skills and
  // automations.
  [
    /^\/installed\/?$/,
    READS("proposal", "tool", "view", "skill", "automation", "widget"),
  ],
  // The one verdict of "this installed package has an update"
  // (`services/package-updates/`, `synap market update`, pod admin's
  // Updates): the spaces' template state (read under `proposal`, as
  // `/installed`), capability containers (`tool`), and the source-linked
  // views, skills and automations; `/:slug` plans one of them over the same
  // rows. Without it a computer's key (finding de33a075) could not run
  // `synap market update`, which reads this list.
  // A space's needs (0426): the playbooks and automations of the space that
  // name a need, the space's bindings (`installation_bindings`, read under
  // `installation`) and the installed capabilities that could fill one
  // (`tool`).
  [
    /^\/workspaces\/[^/]+\/needs\/?$/,
    READS("playbook", "automation", "installation", "tool"),
  ],
  [
    /^\/package-updates\/?$/,
    READS("proposal", "tool", "view", "skill", "automation"),
  ],
  [
    /^\/package-updates\/[^/]+\/?$/,
    READS("proposal", "tool", "view", "skill", "automation"),
  ],
  // The session row, narrowed by the route (`sessionPacketReadable`): the
  // packet is added only for a key that reads all of it.
  [route("/focus-sessions/:id"), NARROWED("session", SESSION_PACKET_SUBJECTS)],
  // One run (`getRun`), narrowed by the route (`runDetailReadable`): a key
  // that does not read every subject of the detail gets a ONE-SHOT run's
  // record only (`readRunRecordForKey`: the run row through `scopedDb`,
  // subject `playbook`, and its subject entity through `accessScopeWhere`,
  // both with the grant ANDed), the rest said withheld. Admitted when one
  // scope grants `playbook.read`: the app that ran a one-shot action reads
  // what it cost and what it was made of (plan 08e4fba7 §3.5).
  [route("/runs/:id"), NARROWED("playbook", RUN_DETAIL_SUBJECTS)],
  // The row + its `session_evaluations` (subject `session`, grant-read.ts).
  [route("/focus-sessions/:id/evaluations"), READS("session")],
  // The review bundle of one output (`readSessionReviewBundle`): a subset of
  // the packet (outcomes and their records, the proposals that claim the
  // output, the room, runners, PR and devbox facts), so the packet's floor.
  [route("/focus-sessions/:id/review"), READS(...SESSION_PACKET_SUBJECTS)],
  // `listSessionAnswers`: the row (sessionReadableWhere) + the room's messages.
  [route("/focus-sessions/:id/answers"), READS("session", "channel")],
  // `waitForSessionAnswers` / `listSessionChanges`: answers + room messages +
  // proposals filed under the session (`proposal_decided`), the dev facts of
  // its PRs and jobs (`pr_*`, `checks_finished`: events) and the ends of the
  // sessions it waits on (`blocker_ended`: its `blocked_by` links).
  [
    route("/focus-sessions/:id/answers/wait"),
    READS("session", "channel", "proposal", "event", "link"),
  ],
  // `readSessionDocument`: the row, the designating artifact, the document.
  [
    route("/focus-sessions/:id/document"),
    READS("session", "artifact", "document"),
  ],
  // `buildWorkGraph` (work-graph.ts): session rows (sessionListConditions),
  // links (blocked_by, spawned_from, targets/produced), the next move's reads
  // (proposals, room inboxes, cross-kind blockers on entities and tracks),
  // liveness (chat turns, events, proposals) and the derived interactions
  // (events, automation runs). Same projection as MCP `synap_get_work_graph`.
  // Narrowed by the route (`workGraphReach`): a key reading every subject
  // unbounded gets it whole; a key holding `session.read` (a pod app) gets
  // the sessions its grant reads, the edges between them, how many it does
  // not read, and the rest said withheld (founder decision D1, 17 Nov 2026).
  [/^\/focus-sessions\/graph\/?$/, NARROWED("session", WORK_GRAPH_SUBJECTS)],
  // Intent actions (decision 3A, 2026-10-28): which of the person's tools can
  // do ONE intent, for a key holding `capability.<intent>.run`. The route
  // narrows itself (`capabilities-intent.ts`): `intent` and `workspaceId`
  // are required, the grant must permit that intent in that space, and only
  // that intent's actions come back, each with the intent's input — never a
  // verb's raw parameters. The labels are the pod's own.
  [/^\/capabilities\/actions\/?$/, NARROWED("capability", [], "run")],
  // A kind's or role's DECLARED stages (`lifecycle.get`): the profile's
  // lifecycle (key, label, category, tone, humanOnly), definition data with no
  // entity row. The route narrows itself: a fenced key must name `workspaceId`
  // and hold `entity.<profileSlug>.read` (`facet.read` for a role) there, so an app reads the stages of
  // the kinds it may already read, never another kind's. Admitted when one live
  // scope grants `entity.<some kind>.read`.
  [/^\/lifecycle\/?$/, NARROWED("entity", [])],
  // THE FLOW READ (`readFlowOf`, services/lifecycle/flow-read.ts): a kind's
  // or role's states, the stages owning them, its things by state and the
  // flows working it. The read narrows itself through the SAME check as
  // `/lifecycle` (`readProfileUnderGrant`): a fenced key names `workspaceId`
  // and holds `entity.<profileSlug>.read` (`facet.read` for a role) there.
  // Its rows go through the seams (things: `accessScopeWhere`; flows and
  // runs: `scopedDb`, subject `playbook`); flows without `playbook.read`
  // and the workers (no seam) come back `withheld`. Same as MCP `synap_get_flow`.
  [/^\/flow\/?$/, FLOW_OF],
  // THE HOMES READS (`readHome`, `readMoving`): see `HOMES`. Same as MCP
  // `synap_get_home`.
  [/^\/lifecycle\/home\/?$/, HOMES],
  [/^\/lifecycle\/moving\/?$/, HOMES],
  // THE DESIGN DOOR (Hub `rest/designs.ts`, the service behind design.read and
  // design.catalog). One design is read through `entityReadVisibleWhere`
  // (`accessScopeWhere`, the key's grant ANDed: a design it does not reach is
  // a 404). The catalog is the installed `design` capability's snapshot (no
  // person's row): given to a key that reads some kind, the designs it
  // validates. Admitted when one live scope grants `entity.<some kind>.read`.
  [/^\/designs\/catalog\/?$/, NARROWED("entity", [])],
  // An app's kit file (W6, `services/designs/app-kit.ts`): the app read
  // through `entityReadVisibleWhere`, each file through `readableFileEntity`
  // (`scopedDb`, the key's grant ANDed). Same admission as the catalog.
  [/^\/designs\/kit\/?$/, NARROWED("entity", [])],
  [route("/designs/:id"), NARROWED("entity", [])],
  // THE PROCESS READ (one playbook whole, or a space's process cards): see
  // `PROCESS_READ` for the subjects it composes.
  [route("/playbooks/:id/process"), PROCESS_READ],
  [/^\/processes\/?$/, PROCESS_READ],
  // `readWorkRelease` (services/dev-loop/work-release.ts), narrowed by the
  // read itself (`workReleaseReach`): a key reading every subject unbounded
  // gets it whole; one pinned to spaces gets the snapshots and sessions its
  // grant reaches, the merge facts of the PRs those snapshots list, and the
  // rest said withheld. Admitted when one scope reads
  // some `event` family. Same as MCP `synap_get_work_release`.
  [/^\/work-release\/?$/, NARROWED("event", WORK_RELEASE_SUBJECTS)],
  // THE needs-you read (`signals.needsYou`), narrowed by the read itself
  // (`needsYouWithheld`, routers/signals.ts): a key reading every subject
  // unbounded gets it whole, as over MCP; any other key holding
  // `session.read` gets the session halves (asks, sessions to review, runs
  // waiting on a permission, drafts' asks), read through the session floor
  // that ANDs its grant (`sessionReadableWhere`: only the spaces, projects
  // and objects it names), the proposals only with `proposal.read` (through
  // the proposal floor with its grant), and the rest said `withheld`:
  // notifications (owner-floored, no grant clause) and the person's or pod's
  // own rows that live in no space. The same folds and words as the pod.
  [/^\/needs-you\/?$/, NARROWED("session", NEEDS_YOU_SUBJECTS)],
  // THE lens page (`signals.list({ lens: "page" })`), narrowed by the read
  // itself (`lensPageReadableWhole` + `needsYouWithheld`, routers/signals.ts):
  // a key reading every subject unbounded gets it whole; any other key
  // holding `session.read` gets Needs you / Proposed as `GET /needs-you`,
  // Happening and Produced through the session floor (grant ANDed), Happened's
  // ledger through the session, run and proposal floors (grant ANDed), and
  // `withheld` names the rest (notifications, captures, invites, the data
  // events). Pinned in intent-surfaces.lens-page.app-grant.pglite.test.ts.
  [/^\/attention\/lens-page\/?$/, NARROWED("session", LENS_PAGE_SUBJECTS)],
  // `readTimeline` (services/timeline/read-timeline.ts): a goal's history (the
  // track, its sessions, their proposals and evaluations), a session's
  // transition log, dev facts and proposals, or a PR's dev facts. Same as MCP
  // `synap_get_timeline`. Narrowed by the route (`timelineReach`): a key
  // holding `session.read` reads a session's own history under its grant,
  // the rest said withheld; a goal's or a PR's is refused it.
  [/^\/timeline\/?$/, NARROWED("session", TIMELINE_SUBJECTS)],
  // One proposal: the same door as MCP `synap_get_proposal` (PROPOSAL_GET).
  [route("/proposals/:id"), PROPOSAL_GET],
  // One guarded write's operation: the same door as MCP `synap_get_operation`.
  [route("/operations/:id"), OPERATION_GET],
  // The capability catalog of one space (`synap connect <tool>`, `synap
  // capability`; finding 3122ba42): `buildCapabilityCatalog` reads the
  // capability containers (subject `tool`, as `/installed`), their
  // `member_of` links, the member tools and skills, and the connection state
  // of each card: which of the person's own (or pod-wide) vault credentials a
  // container names exists, its name and service, and whether it needs
  // reauth — never a secret's value; `buildAutomationCatalog` reads the
  // space's automations. Every read is on the person's floor
  // (`userVisibleWhere`), none through a grant clause, so a pinned key is
  // refused.
  [
    /^\/capabilities\/catalog\/?$/,
    READS("tool", "skill", "link", "automation"),
  ],
  // Runtime discovery (finding cce86e6b: Raycast's Search Synap, agents'
  // session bootstrap): the kinds and roles with their property schemas
  // (`profiles.listProfiles`), the relation types of the lens
  // (`listEffectiveRelationTypes`) and each kind's usage, counted over its
  // entities (`loadProfileFill`). Narrowed by the route for a key that does
  // not read every kind unbounded: see `DISCOVER` (founder decision D3).
  [/^\/discover\/?$/, DISCOVER],
  // Find by words (`findForCaller`): the same door as MCP `synap_find` (FIND).
  [/^\/find\/?$/, FIND],
  // Full-text recall of remembered facts: the twin of POST /memory/search.
  // GET only: every other /memory route is an owner-wide write
  // (GRANT_OWNER_WIDE_REST_WRITES).
  [/^\/memory\/?$/, MEMORY_RECALL],
  // Load a skill over REST: the same door as MCP `synap_load_skill`.
  [/^\/agent-skills\/?$/, LOAD_SKILL],
  // A slug may hold `/`; the client encodes it (`%2F`), and the fence sees
  // the path undecoded (`decodeURI` leaves `%2F`), so one segment.
  [/^\/agent-skills\/by-slug\/[^/]+\/?$/, LOAD_SKILL],
  [route("/agent-skills/:id"), LOAD_SKILL],
  // The versions of one skill or rule (C1): same lens as loading it. The ref
  // is an id or a slug the client encodes (`%2F`), so one segment.
  [/^\/skills\/[^/]+\/versions\/?$/, LOAD_SKILL],
  // The AI turn's skills: the rows `skill.read` reaches (EXECUTABLE_SKILLS).
  [/^\/agent-skills\/executable\/?$/, EXECUTABLE_SKILLS],
  [route("/agent-skills/executable/:id"), EXECUTABLE_SKILLS],
  // The pod's stored cell sources (finding 7da9c21f). `GET /cells` and
  // `GET /cells/:typeKey` read the active frame / iframe `widget_definitions`
  // of one space (person's membership checked) or pod-wide, THROUGH the
  // grant clause of `widget` (`grantReadPredicate(widgetDefinitions)`), so a
  // key pinned to spaces (every pod app) reads the cells of its spaces and no
  // other: NARROWED, admitted on `widget.read` (design b199a3a4, slice 4).
  // A typeKey is one path segment (`generated%3Ax`). `GET
  // /widget-definitions` (the built-in catalog plus the installed rows,
  // `listRenderables`) reads on no grant clause, so a pinned key is refused.
  [/^\/cells\/?$/, NARROWED("widget", [])],
  [/^\/cells\/[^/]+\/?$/, NARROWED("widget", [])],
  [/^\/widget-definitions\/?$/, READS("widget")],
  // Poll a bulk import (`rest/import-units.ts`): the pg-boss job the caller
  // enqueued, its state and per-unit outcome (`entityId` | `proposalId` |
  // `error`), never the payload; another person's job is the same 404 as a
  // missing one. Admitted to the keys that can enqueue one, which
  // POST /import/enqueue-units checks as `entity.<kind>.create`: a key that
  // could not start an import has nothing to poll.
  [route("/import/units-job/:id"), NARROWED("entity", [], "create")],
  // A project's site (`siteStatus`, services/sharing/site-service.ts): its id,
  // state, config, collection counts and one page of its members; never a
  // token. Admitted to the keys that may change a site, which
  // POST /shares/sites and /shares/sites/:id/publish check as `share.create`
  // (a pod app acting as the person needs to read the config it edits,
  // finding f4f0cbf4). The read narrows itself: the site's home space and
  // project must be in that key's `share.create` grant (otherwise the same
  // 404 as a missing site), and only the members of the spaces it reaches
  // are listed.
  [/^\/shares\/sites\/?$/, NARROWED("share", [], "create")],
  [route("/shares/sites/:id"), NARROWED("share", [], "create")],
  // Server faults (0392, `services/server-faults/read.ts`): the exact cause of
  // every 5xx on the pod, whoever met it. Pod owner or admin only, like
  // `/usage`; no grant can narrow it, so a scoped key is refused.
  // A computer's waker poll (`rest/computer-wakes.ts`). The computer's own
  // device-flow key IS a scoped key: `machine-connect.ts` mints it as a
  // `user_pat` carrying the "AI — read & propose" grant
  // (`aiDefaultCapabilities()`), so refusing the door here refused every real
  // computer. The ROUTE admits only that caller: a computer principal
  // (`agentType` machine) of its own person, holding `hub-protocol.read`, on
  // a device session that is not stale (`refuseStaleDeviceSession`). Any
  // other key (a person's, an agent's, an app's) is refused there before a
  // row is read, so no grant makes a key a computer's waker. Its long-poll
  // (`/computers/me/wakes/wait`) is the same caller, the same list.
  [/^\/computers\/me\/wakes(?:\/wait)?\/?$/, SEAMED],
  // The installed agent templates (`rest/agent-templates.ts`): pod-wide
  // catalog rows (no space, no grant subject) a computer reads to run the
  // program it hosts. Its device-flow key is a scoped key (see the waker poll
  // above), so refusing the door here would refuse every real computer. The
  // ROUTE admits only a computer's own key or the person's (a person's key or
  // session), holding `hub-protocol.read`; an agent's, an app's or a
  // service's key is refused there before a row is read.
  [/^\/agent-templates\/?$/, SEAMED],
  [/^\/agent-templates\/.+$/, SEAMED],
  [
    /^\/errors\/[^/]+\/?$/,
    REFUSED("Pod internals: the cause of every server error on the pod."),
  ],
  // The installed renderer bundle's host modules (`rest/renderers.ts`): the
  // licensed kit's code (React, the kit, the tokens CSS), served only to a
  // full key's host. A narrowly scoped key (an app, a site) never fetches it.
  [
    /^\/renderers\/host-modules\/?$/,
    REFUSED("The renderer kit's code: only a full key's host fetches it."),
  ],
  // The pod's renderer pack choices (`rest/renderers.ts`, decision d69849d3):
  // pod configuration for a full key's host, as the kit above.
  [
    /^\/renderers\/choices\/?$/,
    REFUSED(
      "The pod's renderer pack choices: only a full key's host reads them."
    ),
  ],
  // A person's channels (`listPersonChannels`, services/channels/
  // person-channels.ts): the record through `entityReadVisibleWhere`, its
  // channels through `channelVisibilityWhere` (the person's own, narrowed by
  // grant-read.ts), their last messages through the one history door, the
  // pending proposed-message counts through `proposalUserFloor`: each read
  // carries the key's grant, so the answer is what the grant reaches. An app
  // asks for `channel.read` (consent for the person's DMs), so a key without
  // it is refused here rather than told "no conversation".
  [/^\/entities\/[0-9a-fA-F-]{36}\/channels\/?$/, NARROWED("channel", [])],
  // A channel's proposed messages (`listProposedMessages`): the channel under
  // `channelVisibilityWhere` (404 when the grant does not reach it), the
  // pending send proposals under `proposalUserFloor`. Admitted for a key
  // holding `proposal.read`; the channel check asks `channel.read` too.
  [
    /^\/channels\/[0-9a-fA-F-]{36}\/proposed-messages\/?$/,
    NARROWED("proposal", []),
  ],
  // A draft's versions (`deriveDraftVersions`, services/channels/
  // draft-versions.ts): the channel through `canUserSeeChannel` (404 when the
  // grant does not reach it), the one draft through `proposalUserFloor`
  // (`findDraftOnChannel`), derived from that row only. Admitted for a key
  // holding `proposal.read`, like the channel's proposed messages.
  [
    /^\/channels\/[0-9a-fA-F-]{36}\/drafts\/[0-9a-fA-F-]{36}\/versions\/?$/,
    NARROWED("proposal", []),
  ],
  // A space's conversations (`listSpaceConversations`, services/channels/
  // space-conversations.ts, CRM Messages contract A): the people through
  // `entityReadVisibleWhere` + `roleInWorkspaceLensWhere`, their channels
  // through `channelVisibilityWhere`, their drafts through
  // `proposalUserFloor`, each carrying the key's grant (a key without
  // `proposal.read` sees no drafts). Admitted for `channel.read`; the route
  // then requires it in the space asked about.
  [/^\/channels\/conversations\/?$/, NARROWED("channel", [])],
  // The REST twins of MCP read tools, one declaration each (see ORIENT):
  [/^\/orient\/?$/, ORIENT],
  // WHERE EACH ID STANDS, per subject (`readStatusOf`, the reader behind
  // `GET /orient?statusOf=`, which stays refused to a pinned key). Narrowed
  // by the route (`statusOfReach`): every id is read through the floors that
  // AND the key's grant (entity, session, goal, run), and one it cannot read
  // is `unknown`, as one that does not exist. A key reading every subject
  // unbounded gets the whole answer; any other key holding `entity.read` the
  // moves and history of what it reads, the rest said withheld.
  [/^\/status-of\/?$/, NARROWED("entity", STATUS_OF_SUBJECTS)],
  [/^\/profiles\/?$/, LIST_PROFILES],
  [/^\/automations\/?$/, LIST_AUTOMATIONS],
  // A playbook's (or a goal's, a project's) workers (`listWorkersDoor`): the
  // playbooks through the `playbook` grant clause, and a worker only where
  // the key reads its automation and approvals too (LIST_WORKERS). A pod
  // app's "Runs on its own" (Content Studio, plan e51783ca J2-be).
  [/^\/workers\/?$/, LIST_WORKERS],
  [route("/threads/:id/context"), THREAD_CONTEXT],
  [/^\/channels\/personal\/?$/, GET_CHANNEL],
  // A board's content (`readBoardScene`, services/whiteboards/): the view row
  // and its document's tldraw records (live room or stored file), floored on
  // the person by the room's own predicate (`resolveDocumentRoomAccess`), not
  // through a grant clause. The scene names entities (card ids, their titles
  // as drawn), so `entity` is declared too. A pinned key is refused. Same as
  // MCP `synap_read_board` (BOARD_SCENE).
  [route("/whiteboards/:id/scene"), BOARD_SCENE],
  // One view's row (title, space, document id, the place it is the board of):
  // what the list door already gives, read through the same floor and the
  // grant's view clause. A row the grant does not reach is a 404.
  [route("/whiteboards/:id/state"), NARROWED("view", [])],
  // The surface find, the twin of MCP `synap_find_surfaces` (SURFACES_FIND).
  [/^\/surfaces\/?$/, SURFACES_FIND],
  // The surface inspect, the twin of MCP `synap_inspect_surface`.
  [/^\/surfaces\/inspect\/?$/, SURFACES_INSPECT],
];

/**
 * Hub REST POST routes that READ. Every other POST is a write, bounded by the
 * gate; the classification tripwire (`grant-door-classification`) checks that
 * each served non-GET route is a declared read, names its write gate, or sits
 * in its shrink-only baseline. Matched in order; the first match classifies
 * the route.
 */
export const GRANT_REST_POST_READS: ReadonlyArray<
  readonly [RegExp, FencedReadDoor]
> = [
  // POST /chat/stream (an app's chat turn). It is not a read: it reserves a
  // chat turn and runs the IS turn, whose hub calls are bounded by the
  // turn's own grant (the `app_grant` claim, `hub-protocol/_middleware/auth.ts`).
  // The route itself checks `chat.stream` in the workspace the turn runs in
  // (`permits`, rest/chat.ts), so it is NARROWED on that gate verb, not READS.
  [/^\/chat\/stream\/?$/, NARROWED("chat", [], "stream")],
  // POST /chat/turns and POST /chat/turns/:turnId/cancel (an app's DURABLE chat
  // turn and its cancel). Same gate as /chat/stream: `chat.stream` in the
  // turn's workspace (`chatStreamPermitted`, rest/chat.ts), and the person's own
  // AI conversations only.
  [/^\/chat\/turns(?:\/[^/]+\/cancel)?\/?$/, NARROWED("chat", [], "stream")],
  // POST /commands/:id/run (an AI command run, founder 22 Dec 2026: "Like a
  // chat turn: runs at once"). The chat turn's gate: `chat.stream` in the
  // space the run's thread is made in (`chatStreamPermitted`,
  // rest/commands.ts), and the AI reads under the person's Synap AI ceiling.
  // It writes (its thread and run): guarded by the write wrapper
  // (`GUARDED_FENCE_READ_ROUTES`).
  [route("/commands/:id/run"), NARROWED("chat", [], "stream")],
  // POST /capabilities/:capabilityId/credentials/:id/check (decision
  // 746c54ba): tests a saved key by running its package's ONE declared read
  // (a GET or a GraphQL query, no parameters) with that key, and answers
  // whether the service took it. It writes nothing and files nothing. Reads
  // the capability's tool and skill through their `member_of` links and the
  // caller's own (or pod-wide) credential row; none through a grant clause,
  // so a pinned key is refused.
  [
    route("/capabilities/:id/credentials/:id/check"),
    READS("tool", "skill", "link", "vault"),
  ],
  [
    /^\/knowledge\/(search|ask|answer)\/?$/,
    READS(
      "entity",
      "document",
      "relation",
      "proposal",
      "preference",
      "project"
    ),
  ],
  [/^\/entities\/retrieve\/?$/, READS("entity", "document", "relation")],
  // `hybridRecall` ranks ids, then the rows are read under
  // `ownerPrivateVisibleWhere`, which ANDs the key's grant (`grantReadClauseFor`):
  // only rows the grant reads come back.
  [/^\/entities\/recall\/?$/, SEAMED],
  // `resolveIdentity` reads candidates under `accessScopeWhere` (the grant
  // seam), as MCP `synap_resolve_identity` (SEAMED) does.
  [/^\/identity\/resolve\/?$/, SEAMED],
  // No pod row: the static routing rules, the text sent classified, the tabs
  // sent clustered by the intelligence service.
  [/^\/routing\/resolve\/?$/, SEAMED],
  // A pod app's live-room ticket (0438). Writes no pod data (the ticket row
  // only): the document is read through `resolveDocumentRoomAccess`, i.e.
  // `scopedDb` with the key's grant ANDed (a view-owned canvas through its
  // view), and edit needs the grant's `document.update` / `view.update_content`
  // (`grantDeniedKey`, services/realtime/room-ticket.ts).
  [/^\/realtime\/room-ticket\/?$/, SEAMED],
  // A pod app's presence ticket for ONE channel (0552, the room package).
  // Writes no pod data (the ticket row only): the channel is judged by
  // `canRead` of its `channel:` room with the key's grant and binding
  // (`services/realtime/presence-ticket.ts`), the rule the `/presence` gate
  // asks again as the key.
  [/^\/realtime\/presence-ticket\/?$/, SEAMED],
  [/^\/rules\/classify\/?$/, SEAMED],
  [/^\/capture\/cluster-tabs\/?$/, SEAMED],
  // Writes nothing: reads one file entity through `scopedDb` (grant ANDed,
  // `readableFileEntity`) and that entity's owner-locked document, then calls
  // the transcription provider (rate class `ai_interactive`).
  [route("/files/:id/transcribe"), SEAMED],
  // Dictation (rest/media-transcribe.ts): reads and stores no pod object, so
  // no read grant could bound the spend: `chat.stream`, as an app's chat turn.
  [/^\/media\/transcribe\/?$/, NARROWED("chat", [], "stream")],
  [/^\/memory\/search\/?$/, MEMORY_RECALL],
  // THE frame read door (`frameRead`, services/surfaces/frame-read.ts): writes
  // no pod data (its own `frame_read_log` line only). It runs one frame read
  // op as the person through the tRPC procedure a host maps it to: entities,
  // documents, views, sessions and their needs-you (proposals, rooms),
  // playbooks, projects and goals, and the cell type it loads (`widget`).
  // Those procedures are not all narrowed to a grant row by row, so a key
  // passes only when it reads every one of them unbounded; a pinned key is
  // refused (the desktop and pod admin read as the person).
  //
  // A key that holds `channel.read` (an app's room, pinned to its spaces) is
  // admitted too: the door cannot see the body, so `frameRead` itself refuses
  // that key every surface but `room` and the pod's command bar FIRST,
  // before any load or log (`frameReadsWhole`,
  // `services/surfaces/frame-room-grant.ts`), judges each room op against the
  // key's grant, and reads the bar only in a space the key reads whole
  // (`services/surfaces/frame-bar-grant.ts`). A key that reads all ten pod-wide
  // passes as it always did ({@link FRAME_READ}).
  [/^\/frame\/read\/?$/, FRAME_READ],
  // A read (no `install`) and a governed install (TEMPLATE-LIFECYCLE B). The
  // standing names a space only when the person's floor AND the key's grant
  // reach it (`readTemplateStanding`); a holder it hides is answered as absent
  // and never installed over (fence1).
  [/^\/workspaces\/ensure-template\/?$/, SEAMED],
  // The write-free preview of `/packages/apply` (finding 634bbbfc): the target
  // space and its template state (`resolvePreflightComposeTarget`,
  // `previewTemplateApply`: proposals), the pod's kinds, and the rows an update
  // would change (`pendingTemplateDataChanges`, every entity of the package's
  // kinds, read with no floor). No pin narrows those, so a key gets them only
  // when it reads them unbounded (`packagePreflightReadable`). A key that may
  // ask to install (`package.install`, an app: its grant is always pinned) is
  // admitted too and gets what the package itself brings, the pod's parts
  // said withheld (L7 "Add to my pod").
  [
    /^\/packages\/preflight\/?$/,
    NARROWED("package", PACKAGE_PREFLIGHT_SUBJECTS, "install", {
      orReadsFull: true,
    }),
  ],
  // "Recall again" (`recallSessionAgain`): runs the session's recall as its
  // OWNER, pod-wide (`retrieve()`, the engine behind `synap_ask`), and writes
  // what it found into the session and its room, which the key then reads. So
  // the key must read the session, its room and every subject recall reads,
  // unnarrowed.
  [
    route("/focus-sessions/:id/recall"),
    READS(
      "session",
      "channel",
      "entity",
      "document",
      "relation",
      "proposal",
      "preference",
      "project"
    ),
  ],
  // Writes nothing (a dry run), but a code skill runs as the PERSON
  // (`runSkill`), its reads bounded by no grant; the skill row itself is read
  // on the person's floor (`visibleSkillsWhere` with `allSpaces`).
  [
    route("/skills/:id/dry-run"),
    REFUSED("Runs the skill as you: what it reads is not bounded by a grant."),
  ],
  // Admitted for a key that reads entities; the SERVICE (`diagnoseRouter`)
  // answers a fenced key ONE thing, the health of a space its grant names
  // (`diagnoseFenced`), and refuses every other mode ({@link DIAGNOSE}).
  [/^\/diagnose\/?$/, DIAGNOSE],
  // Writes no person's row and returns none: it re-reads the public official
  // catalog into the pod's mirror (`cp_catalog_cache`), the run the 10-min
  // schedule makes anyway, single-flight with a 20 s floor. Pod admins only
  // (the route checks `assertPodAdmin`).
  [/^\/catalog\/refresh\/?$/, SEAMED],
  // Runs a capability. A key the fence bounds may only run an INTENT action
  // (decision 3A, 2026-10-28): the route refuses any other body for it, checks
  // `capability.<intent>.run` on the verb's own intent in the named space, and
  // an app's outward run always files a proposal (the capability gate). So it
  // is admitted for a key holding some `capability … run`, or one of the
  // marketplace verbs it may ask for by name (F2, 19 Dec 2026): searching
  // the marketplace (a read of the public catalog) and installing from it
  // (an install through a limited key is ALWAYS a proposal, the capability
  // gate's LIMITED_KEY_INSTALL floor and `runMarketInstall`), and reading a
  // pod health section on `health.read` (`pod_health.read_section`, 22 Dec
  // 2026) or the perf report on `perf.read` (25 Dec 2026). The route checks the ONE permission the named verb needs again
  // (`fencedRawVerb`, `admitFencedRawVerb`).
  [
    /^\/capabilities\/execute\/?$/,
    NARROWED("capability", [], "run", { orHolds: FENCED_RAW_VERB_HOLDS }),
  ],
  // Measure one person's LinkedIn reach (`readLinkedinReach`, services/
  // channels/linkedin-reach-read.ts, finding 491ba787). It writes, but only
  // machine-written system facts no editor or agent writes (the reach fact,
  // an empty `linkedinProviderId`, the `linkedin:<id>` identity signal), from
  // one provider read: the daily sweep's writes, for one person, now. The
  // person is read through `entityReadVisibleWhere` (the key's grant ANDed;
  // a person it does not reach is a 404) and must be the caller's own; the
  // read spends the owner's LinkedIn lookup budget. Admitted for a key
  // holding `channel.read` (the person's messaging consent, as the
  // conversations door that shows reach).
  [route("/channels/linkedin-reach/:id"), NARROWED("channel", [])],
];

let doorActions: ReadonlyMap<string, ReadonlySet<string>> | null = null;

/**
 * Every subject a door of this fence checks by name → the actions it checks
 * (`chat` → `stream`, `package` → `install`, `health` → `read`), read from the
 * door tables themselves: a door added to them is known here.
 */
export function doorCheckedActions(): ReadonlyMap<string, ReadonlySet<string>> {
  if (doorActions) return doorActions;
  const out = new Map<string, Set<string>>();
  const add = (subject: string, action: string) =>
    out.set(subject, (out.get(subject) ?? new Set<string>()).add(action));
  const addNamed = (permission: string) => {
    const segs = parsePermission(permission);
    add(segs[0]!, segs[segs.length - 1]!);
  };
  for (const [, door] of [...GRANT_REST_GET_READS, ...GRANT_REST_POST_READS]) {
    if (door.bound === "person") add(door.subject, "read");
    if (door.bound === "reads") for (const s of door.subjects) add(s, "read");
    if (door.bound === "narrowed") {
      add(door.subject, door.action);
      door.orHolds?.forEach(addNamed);
    }
  }
  Object.values(FENCED_RAW_VERB_PERMISSIONS).forEach(addNamed);
  doorActions = out;
  return out;
}

/** How an MCP tool is bounded for a fenced key: a write, or a read door. */
export type McpToolDoor = { readonly bound: "write" } | FencedReadDoor;
/** A write: it reaches the governed-write gate, whose rung 0 bounds it. */
export const WRITE: McpToolDoor = { bound: "write" };

/** tRPC QUERIES (by procedure path) that read only through a seam. */
export const GRANT_SAFE_TRPC_QUERIES: ReadonlySet<string> = new Set([
  "entities.getEntities",
  "entities.countEntities",
  "documents.getDocument",
  "relations.listRelations",
  "relations.listRelationsPodWide",
  "automations.listRuns",
  "automations.getRun",
  "commands.listCommands",
  "commands.getCommand",
  "views.listViews",
  "proposals.listProposals",
]);

export const GRANT_DOOR_UNSUPPORTED =
  "This door does not support scoped keys yet: its reads are not bounded by a grant, so no permission opens it to this key (there is nothing to ask for). Use a door that does, for example the ask, orient or find tools.";

/** The code of a fence refusal no permission opens: a true dead end. */
export const GRANT_DOOR_UNSUPPORTED_CODE = "GRANT_DOOR_UNSUPPORTED" as const;
/**
 * The code of a fence refusal that NAMES what would open it (`missing`, in
 * the grant grammar): a permission to ask for, one approval away, never
 * "closed to agents" (root causes ed69d327, 22 Dec 2026). Before it, both
 * answered `GRANT_DOOR_UNSUPPORTED`, and a reader of the code alone (the AI
 * service with no `request` back) told the person no permission opens it.
 */
export const GRANT_PERMISSION_MISSING_CODE =
  "GRANT_PERMISSION_MISSING" as const;

/** The code a fence refusal answers: does it name a missing permission? */
export function fenceRefusalCode(
  missing: readonly string[] | null | undefined
): typeof GRANT_DOOR_UNSUPPORTED_CODE | typeof GRANT_PERMISSION_MISSING_CODE {
  return missing && missing.length > 0
    ? GRANT_PERMISSION_MISSING_CODE
    : GRANT_DOOR_UNSUPPORTED_CODE;
}

/**
 * What a READ door asks of a grant that does not hold it, in the grant
 * grammar (`installation.read`), or `null` when no permission would open it:
 * the door is unclassified or refused, or it reads pod-wide (`READS`) and
 * every scope of this key is pinned to some spaces, projects or objects.
 */
function readDoorMissing(
  door: FencedReadDoor | undefined,
  grant: KeyGrant
): string[] | null {
  if (!door || door.bound === "refused" || door.bound === "seamed") return null;
  if (door.bound === "person") return [`${door.subject}.read`];
  if (door.bound === "narrowed") return [`${door.subject}.${door.action}`];
  const unpinned = grant.scopes.find((scope) => !scopeIsPinned(scope));
  if (!unpinned || door.subjects.length === 0) return null;
  return door.subjects
    .filter((subject) => !scopeReadsUnbounded(unpinned, subject))
    .map((subject) => `${subject}.read`);
}

/**
 * Why `mcpToolAllowed` refused a scoped key this tool, in words the agent can
 * act on. A door that DOES support scoped keys, refused because this key's
 * grant lacks a permission, says which one: "does not support scoped keys
 * yet" sent agents (and the person) looking for a missing feature when the
 * fix was one permission on the key (`synap_list_installations` and
 * `installation.read`, finding 92708a1e). Any other refusal keeps
 * {@link GRANT_DOOR_UNSUPPORTED}.
 *
 * Access P3 (founder decision 3): the refusal files ONE request that widens
 * this key. When the door knows its id (`filedRequestId`) it says so, with
 * the request's review page in pod admin (`reviewUrl`) when the pod has one,
 * so the agent can hand the person a link; else it points at
 * `synap_request_access`, never only at "the person can add it".
 */
export function mcpToolRefusal(
  toolName: string,
  door: McpToolDoor | undefined,
  grant: KeyGrant,
  filedRequestId?: string | null,
  reviewUrl?: string | null
): string {
  const missing = mcpToolMissingPermissions(door, grant);
  if (!missing) return GRANT_DOOR_UNSUPPORTED;
  const them = missing.length > 1 ? "them" : "it";
  const needs = `This key's grant does not let it call ${toolName}: it needs ${missing.map((p) => `'${p}'`).join(" and ")}.`;
  const where = reviewUrl ? ` at ${reviewUrl}` : "";
  return filedRequestId
    ? `${needs} Filed a request: ${filedRequestId}. The person allows it with one approval${where}, and this same key gets ${them} (no new key). Nothing was read.`
    : `${needs} Ask for ${them} with synap_request_access: one approval from the person widens this same key. Nothing was read.`;
}

/**
 * The permissions this key lacks for this tool, or null when no permission
 * would open it (a door that is not one of a missing permission). What the
 * refusal names and what the pod records as the refusal (Access P3).
 */
export function mcpToolMissingPermissions(
  door: McpToolDoor | undefined,
  grant: KeyGrant
): string[] | null {
  const missing =
    door && door.bound !== "write" ? readDoorMissing(door, grant) : null;
  return missing && missing.length > 0 ? missing : null;
}

/**
 * Hub REST doors (every method, relative to /api/hub) whose EFFECT spans the
 * whole owner and that no grant can narrow — so neither the fence's "writes
 * are bounded by the gate" rule nor a workspace/project/object pin applies.
 *
 *  - `/webhooks/:id/<anything>` (the delivery log): read by owner only
 *    (tRPC `deliveries`), not by the subscription's key. `/webhooks` and
 *    `/webhooks/:id` themselves are NOT owner-wide since S2/D7 (2026-10-20):
 *    a key's subscription is bound to that key (it lists / deletes only its
 *    own, `rest/webhooks.ts`) and delivers only what the key's grant reads
 *    while the key lives (`utils/webhook-delivery.ts`, jobs
 *    `webhook-worker.ts`). Creating one still needs `hub-protocol.write`.
 *  - `/calendar/feed` (+ `/rotate`): mints a bearer URL whose `.ics` read
 *    carries NO key and so no grant — it serves every calendar entity the
 *    person can read (`calendar-feed.ts` `loadOwnedCalendarEntities`), every
 *    workspace. The credentialless `/calendar/feed/<token>.ics` read is not
 *    matched (it skips auth; no grant reaches it).
 *  - `/agents/sync`: rewrites the pod's agent roster for an intelligence
 *    service and creates agent users owned by the pod owner — direct writes,
 *    no gate. Its caller is the IS's `is_internal` key (full, unbounded `*`).
 *
 * Only a key whose grant is UNBOUNDED full access (`*`, no narrowing) may use
 * them — exactly the keys `isFencedGrant` does not fence (S1: a pinned `*` is
 * fenced, so it is refused here too).
 */
export const GRANT_OWNER_WIDE_REST_DOORS: readonly RegExp[] = [
  // `/automations/dry-run` and `/automations/:id/dry-run`: an automation's
  // read steps run AS its owner and their output comes back, and an unsaved
  // definition names what they read; no grant narrows them. The tRPC door
  // asserts the same owner authority (`assertKeyMayActAsFlowOwner`).
  /^\/automations\/(?:[^/]+\/)?dry-run\/?$/,
  // `/automations/convert-starters`: reads every live starter of the pod and
  // files writes on playbooks and automations beyond any one grant's reach.
  /^\/automations\/convert-starters\/?$/,
  /^\/webhooks\/[^/]+\/.+$/,
  /^\/calendar\/feed(?:\/rotate)?\/?$/,
  /^\/agents\/sync\/?$/,
  // `GET /connectors/sources` (Sources U2, 21 Dec 2026): one list over the
  // person's connections, webhook subscriptions, tool webhooks and feed
  // source configs, in EVERY space they belong to (`listSources`), with no
  // grant narrowing; a key pinned to one space would see the others' webhook
  // and feed rows. Pod admin reads it over tRPC (`connectors.sources`).
  /^\/connectors\/sources\/?$/,
];

/**
 * Owner-wide WRITES (non-GET/HEAD only — the same paths carry reads the generic
 * fence already rules on). Each handler writes directly, never passes the
 * gate, and its effect is not narrowed by any grant (lane/sec-w3, 2026-10-19):
 *
 *  - `/capabilities/:id/credentials[/:id]` POST/PATCH/DELETE: the credential
 *    row is the owner's for EVERY workspace (`workspaceId: null`); a pod-wide
 *    one needs pod admin but no grant check.
 *  - `DELETE /vault/secrets/:id`: any secret the person can write, in any
 *    workspace. It passes the gate since 29 Dec 2026 (an agent's call is a
 *    `secret/delete` proposal, the grant judged in the secret's space); kept
 *    here so a limited key does not even ask. `POST /vault/secrets` is
 *    NOT here — agents store credentials they hold, bounded by the key's
 *    grant (`secret.create` in the row's workspace, S4; the AI preset holds
 *    it). `/vault/secrets/:id/grant` is gated (`checkPermissionOrPropose` →
 *    `grantWriteDenial`).
 *  - `DELETE /connectors/connections/:id`, `POST /connectors/disconnect`:
 *    revokes the account at the provider and detaches it from every
 *    capability (`detachNangoConnectionRegistry`). They pass the gate since
 *    30 Dec 2026 (`connection/delete_account`: an agent's call is a proposal).
 *  - `POST /connectors/connect`, `POST /connectors/session` (2026-10-26, task
 *    d890410b): start an OAuth session that connects an account to the
 *    PERSON, usable in every space; only the pod's own service keys name
 *    another person (`onBehalfOfUserId`).
 *  - `DELETE /messaging/accounts/:id` (disconnects the person's messaging
 *    account at the provider; since 2026-11-04 it also passes the gate,
 *    `messaging/delete_account`, so an unbounded agent key's call is a
 *    proposal), `POST /messaging/accounts/sync` (rewrites the person's
 *    account mirror, registers provider webhooks). The send through
 *    an account is NOT here: it checks `messaging.send` in the conversation's
 *    space (`sendExternalMessage`). Neither is `POST
 *    /messaging/accounts/:id/import-history` (founder, 2026-11-03): its
 *    handler names the gate (`messaging/import_history`), so an agent's ask
 *    becomes a proposal the person approves, and a narrowed key that is not an
 *    agent's is refused there — no grant narrows what the import reads.
 *  - `/memory` writes (`POST /memory`, `/memory/turns|sessions|writes`,
 *    `DELETE /memory/:id`; S5 2026-10-20): `knowledge_facts` about the
 *    person, recalled in EVERY workspace, written directly — no grant narrows
 *    them. `POST /memory/search` is a read (GRANT_REST_POST_READS). Agents
 *    remember a fact through MCP `synap_remember_fact` (a governed write).
 *  - `PUT` / `DELETE /knowledge/:key` (S6 2026-10-20): rewrite or archive a
 *    pod-wide `knowledge_keys` runbook BY KEY — no owner check, recalled by
 *    every agent everywhere. `/knowledge/(search|ask|answer)` are reads;
 *    `POST /knowledge` (create) is governed (`checkPermissionOrPropose`).
 *
 * Callers checked: the IS (unbounded keys), the browser/app (tRPC session),
 * the CLI cap flows (reach these only after a fenced read, so only with an
 * unbounded key today). No narrowed-grant caller works today.
 */
export const GRANT_OWNER_WIDE_REST_WRITES: readonly RegExp[] = [
  /^\/capabilities\/[^/]+\/credentials(?:\/[^/]+)?\/?$/,
  /^\/vault\/secrets\/[^/]+\/?$/,
  /^\/connectors\/connections\/[^/]+\/?$/,
  /^\/connectors\/disconnect\/?$/,
  /^\/connectors\/(?:connect|session)\/?$/,
  /^\/messaging\/accounts\/[^/]+\/?$/,
  /^\/memory(?:\/(?!search\/?$)[^/]+)?\/?$/,
  /^\/knowledge\/(?!(?:search|ask|answer)\/?$)[^/]+\/?$/,
];

/**
 * Owner-wide writes whose ROUTE answers a limited key itself, and acts on
 * nothing for it: starting a connection (`POST /connectors/connect`, `POST
 * /connectors/session`). Connecting an account is the PERSON's act (they
 * sign in to the provider in their own session), so an agent or a limited
 * key is answered `needs_person` with a pod-admin link and a
 * provide-a-connection ask, and no OAuth session is minted for it
 * (`connectors/connect-needs-person.ts`, permission wave 19 Dec 2026:
 * "Synap AI agents ask for permission instead of saying I can't"). They stay
 * owner-wide (`hubRouteClass`): the fence admits them so the route can ask.
 */
export const GRANT_OWNER_WIDE_ASK_WRITES: readonly RegExp[] = [
  /^\/connectors\/(?:connect|session)\/?$/,
];

export const GRANT_OWNER_WIDE_UNSUPPORTED =
  "This door acts on everything you own (it cannot be limited to a space, project or kind), so no permission opens it to a scoped key (there is nothing to ask for). Ask the person to do it themselves, or do it through a door that is limited to a space.";

/**
 * DESTRUCTIVE writes (finding c26c9a96, 15 Dec 2026): an irreversible teardown
 * of a person's data, with no proposal, no undo and no grant read.
 *
 *  - `POST /workspaces/:workspaceId/purge`: hard-deletes every row of a space,
 *    then the space (`purgeWorkspaceData`).
 *  - `POST /projects/:id/purge`: hard-deletes a project with the pod-wide
 *    records filed only into it.
 *
 * Each is an explicit, confirm-gated owner act, and its owner check passes
 * for ANY credential that acts as the person: an agent's key (remapped to its
 * owner), a person's app sign-in (`app_person`), a service or system key, an
 * integration key pasted into another app. So the fence, not each handler,
 * decides who may call one: the person's own hands only
 * (`isPersonOwnCredential`), and for a key an unbounded full-access grant (a
 * key pinned to one space must not tear down another). `rejectAgentPurger`
 * (rest/_shared.ts) asks the same `isPersonOwnCredential` again inside the
 * handlers, as a second line.
 *
 * The set is DERIVED, not trusted: `grant-door-classification.tripwire.test.ts`
 * scans every served write for a teardown (a `purge` path segment, a purge
 * helper, a hard delete of entities, workspaces, projects or documents in the
 * handler) and fails on one this list does not name. Non-GET only.
 */
export const GRANT_DESTRUCTIVE_REST_WRITES: readonly RegExp[] = [
  /^\/workspaces\/[^/]+\/purge\/?$/,
  /^\/projects\/[^/]+\/purge\/?$/,
];

/** The 403 message for a request `destructiveDoorAllowed` refused. */
export const DESTRUCTIVE_DOOR_REFUSED =
  "Purging needs a human session or a personal access token (--api-key <PAT>) with unrestricted access ('*' with no space, project or object limit). An agent's, an app's, a service's or an integration's key never purges. Nothing was purged.";

/** The `code` of that 403 (the handlers' own refusal carries the same). */
export const DESTRUCTIVE_DOOR_REFUSED_CODE = "AGENT_CANNOT_PURGE";

/**
 * The integration hub id of the person's own CLI key
 * (`integrationHubId("cli")`, services/hub-integration-registration.ts): the
 * one `hub_inbound` integration key that is the person's own terminal
 * (`isNonCliIntegrationKey` refuses every other one review).
 */
export const CLI_INTEGRATION_HUB_ID = "integration:cli";

/** Who is calling, as the Hub auth door resolved it. */
export interface HubDoorCaller {
  /** `api_keys.key_type`; absent for a signed-in session or a device. */
  keyType?: string | null;
  /** `api_keys.hub_id` (`integration:<kind>` for an integration's key). */
  keyHubId?: string | null;
  /** Who HOLDS the key (`resolveKeyIdentity().principal.kind`). */
  principalKind?: string | null;
  /** Set when an agent performs the request. */
  agentUserId?: string | null;
  /** Set when the key acts for an external end-user (sub-token remap). */
  externalUserId?: string | null;
}

/**
 * Is this the person at their own controls? A signed-in session or device
 * (no key, no agent), or a key the person holds for their own hands: a
 * personal access token (`user_pat`) or their own CLI's integration key, held
 * by a human, with no agent acting and no external end-user. Allow-list, so a
 * new key type is refused until someone decides it: an agent's, a
 * computer's or an app's key (an agent holder), a person's app sign-in
 * (`app_person`), the Intelligence Service (`is_internal`, stored key or a
 * turn's delegation), a `service` or `system` key, a `hub_inbound` key minted
 * for an external service or another integration.
 */
export function isPersonOwnCredential(caller: HubDoorCaller): boolean {
  if (caller.agentUserId || caller.externalUserId) return false;
  if (!caller.keyType) return true; // a signed-in session or a device
  if (caller.principalKind !== "human") return false;
  return (
    caller.keyType === "user_pat" ||
    (caller.keyType === "hub_inbound" &&
      caller.keyHubId === CLI_INTEGRATION_HUB_ID)
  );
}

/**
 * Hub REST: may this caller use `method path`? `true` for every route that is
 * not destructive. A destructive one needs the person's own credential and,
 * for a key, an unbounded full-access grant. Asked for EVERY credential the
 * auth door resolves (API key, IS delegation); a session or a device passes.
 */
export function destructiveDoorAllowed(
  method: string,
  path: string,
  caller: HubDoorCaller & { grant?: KeyGrant | null }
): boolean {
  if (hubRouteClass(method, path) !== "destructive") return true;
  if (!isPersonOwnCredential(caller)) return false;
  if (!caller.keyType) return true;
  return Boolean(caller.grant) && isUnboundedFullAccess(caller.grant!);
}

/**
 * Every scope is `*` and none is narrowed to a workspace, project or object.
 * Since S1 this IS `isFullAccessGrant` (the one predicate); the name stays for
 * the owner-wide doors that read as "unbounded".
 */
export function isUnboundedFullAccess(grant: KeyGrant): boolean {
  return isFullAccessGrant(grant);
}

/**
 * What a Hub REST route does, for the access door (plan-access A3). Every
 * route is exactly one:
 *  - `read`: GET / HEAD, and the POSTs declared in `GRANT_REST_POST_READS`.
 *    It writes nothing: a declared read reaches no write gate (tripwire
 *    `grant-door-classification`, derived from the served routes).
 *  - `write`: every other route. Bounded by the governed-write gate (the
 *    door's `assertCanWrite` / `canWrite`, `checkPermissionOrPropose`).
 *  - `owner-wide`: acts for the whole owner, no grant can narrow it
 *    (`GRANT_OWNER_WIDE_REST_DOORS`, `GRANT_OWNER_WIDE_REST_WRITES`).
 *  - `destructive`: an irreversible teardown of a person's data; only the
 *    person's own credential (`GRANT_DESTRUCTIVE_REST_WRITES`,
 *    `destructiveDoorAllowed`).
 */
export type HubRouteClass = "read" | "write" | "owner-wide" | "destructive";

/**
 * The class of `method path` (path relative to /api/hub), from the fence's
 * own declarations: the ONE classification `ownerWideDoorAllowed` rules on.
 */
export function hubRouteClass(method: string, path: string): HubRouteClass {
  const m = method.toUpperCase();
  const isRead = m === "GET" || m === "HEAD";
  if (!isRead && GRANT_DESTRUCTIVE_REST_WRITES.some((r) => r.test(path)))
    return "destructive";
  if (
    GRANT_OWNER_WIDE_REST_DOORS.some((r) => r.test(path)) ||
    (!isRead && GRANT_OWNER_WIDE_REST_WRITES.some((r) => r.test(path)))
  )
    return "owner-wide";
  if (isRead) return "read";
  return m === "POST" && GRANT_REST_POST_READS.some(([r]) => r.test(path))
    ? "read"
    : "write";
}

/**
 * Hub REST: may a key holding `grant` use an owner-wide door? `true` for any
 * path that is not one, and for a request with no grant (a signed-in session).
 * `method` selects the write-only class (`GRANT_OWNER_WIDE_REST_WRITES`); when
 * omitted the request is treated as a write (fail closed).
 */
export function ownerWideDoorAllowed(
  path: string,
  grant: KeyGrant | null | undefined,
  method?: string
): boolean {
  if (!grant) return true;
  if (hubRouteClass(method ?? "POST", path) !== "owner-wide") return true;
  if (isUnboundedFullAccess(grant)) return true;
  // The connect doors answer a limited key with an ask, minting nothing.
  const m = (method ?? "POST").toUpperCase();
  return (
    m !== "GET" &&
    m !== "HEAD" &&
    GRANT_OWNER_WIDE_ASK_WRITES.some((r) => r.test(path))
  );
}

/**
 * Was this fenced call admitted to the frame read door ONLY by the room arm
 * (`channel.read`, `FRAME_READ`)? True for a `POST /frame/read` whose grant
 * does not read the whole floor: before that arm a key like that was refused
 * at the fence, so it can only have passed through the arm. The Hub REST
 * handler refuses such a caller every surface but a room and the pod's
 * command bar (read only in a space it reads whole); any other caller
 * (a person, an unfenced key, a key reading all ten pod-wide) is judged as it
 * always was. Call only after `restDoorAllowed` passed.
 */
export function frameRoomAdmission(
  method: string,
  path: string,
  grant: KeyGrant | null | undefined
): boolean {
  return (
    method.toUpperCase() === "POST" &&
    /^\/frame\/read\/?$/.test(path) &&
    isFencedGrant(grant) &&
    !frameReadsWhole(grant)
  );
}

/** Hub REST: may a scoped key use `method path` (path relative to /api/hub)? */
export function restDoorAllowed(
  method: string,
  path: string,
  grant: KeyGrant
): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") {
    if (GRANT_SAFE_REST_READS.some((r) => r.test(path))) return true;
    const read = GRANT_REST_GET_READS.find(([r]) => r.test(path));
    return Boolean(read) && grantBoundsDoor(read![1], grant);
  }
  if (m === "POST") {
    const read = GRANT_REST_POST_READS.find(([r]) => r.test(path));
    return !read || grantBoundsDoor(read[1], grant);
  }
  return true; // PUT / PATCH / DELETE — writes, bounded by the gate
}

/**
 * What a BOUNDED IS delegation reads beyond its grant's subjects. Only the
 * delegation door calls this (`authenticateIsDelegation`: the pod signed the
 * token for one AI service and one turn, keyType `is_internal`); an API key,
 * an app's token or any other scoped key never reaches it and stays on
 * `restDoorAllowed` alone. A delegation is bounded when the person set what
 * their Synap AI may read (a ceiling) or an app's grant rides the turn: those
 * grants name what the AI may read OF THE POD (`entity.*.read`, …), never the
 * conversation it answers in nor the AI service's own configuration, so the
 * fence refused the founder's turn all of them (403, 1 Dec 2026). Each read
 * below exposes nothing the turn does not already hold:
 *
 *  - `GET /threads/:id/context` when `:id` is the channel the pod signed the
 *    turn for (`channel_id`, `mintIsDelegationToken` in
 *    `stream-chat-request.ts`): the conversation itself. Any other thread
 *    stays on THREAD_CONTEXT. The route reads everything else it returns
 *    through the grant (`context.getThreadContext`: recent entities through
 *    the entity floor, linked entities and documents through `scopedDb`,
 *    under `runWithGrant`).
 *  - `GET /ai-providers/credentials`: the model keys the AI service runs the
 *    turn with (the operator's own key first, BYOI, then the space's, then
 *    the pod's). Plaintext is already gated on keyType `is_internal`
 *    (`PLAINTEXT_KEY_TYPES`, `rest/ai-providers.ts`), which only the AI
 *    service holds, and that same service holds the pod's unbounded stored
 *    key: no reader gains a secret it could not already read.
 *  - `GET /briefs`: the advisory text that teaches the AI the tools it was
 *    offered (`composeCapabilityBrief`). With `?workspaceId=` it carries
 *    that space's governance posture, which is space data: admitted only for
 *    a space the grant reaches (`grantReachesSpace`); another space is
 *    refused, naming it, never answered with its posture. The route also
 *    requires the operator to be a member of the space.
 *  - `GET /discover`: the kinds catalog (schemas and the relation
 *    vocabulary), admitted when the grant reads every kind unbounded
 *    (`READS("entity")`), because the summary tier counts each kind's
 *    records over the person's floor: with every kind readable those counts
 *    are within the grant. A turn's grant pinned to a space or limited to
 *    some kinds stays refused HERE; the fence's own door (`DISCOVER`, for a
 *    key) narrows such a grant instead.
 *  - `GET /sessions/active` and `GET /compacted-states/latest` when their
 *    `?channelId=` is the turn's channel: the conversation's own memory (the
 *    AI service's session rows and their compacted summaries, keyed by that
 *    channel only). Both routes floor the channel by the person's channel
 *    visibility, which admits the turn's channel beside the grant
 *    (`grantReadPredicate`). Any other channel stays refused.
 *
 * The skill catalog (`GET /agent-skills`, LOAD_SKILL) needs nothing here: it
 * declares no subject, so any live grant already passes it. GET only.
 */
const TURN_THREAD_CONTEXT = new RegExp(`^/threads/(${ID})/context/?$`);
const BRIEFS = /^\/briefs\/?$/;
const IS_RUNTIME_READS: readonly RegExp[] = [
  /^\/ai-providers\/credentials\/?$/,
  BRIEFS,
];
/** The conversation's own memory, asked by `?channelId=`. */
const TURN_CHANNEL_MEMORY: readonly RegExp[] = [
  /^\/sessions\/active\/?$/,
  /^\/compacted-states\/latest\/?$/,
];
export function isDelegationDoorAllowed(
  method: string,
  path: string,
  turnChannelId: string | null | undefined,
  grant: KeyGrant,
  workspaceId?: string | null,
  askedChannelId?: string | null
): boolean {
  const m = method.toUpperCase();
  if (m !== "GET" && m !== "HEAD") return false;
  if (IS_RUNTIME_READS.some((r) => r.test(path)))
    return (
      !BRIEFS.test(path) ||
      !workspaceId ||
      grantReachesSpace(grant, workspaceId)
    );
  if (/^\/discover\/?$/.test(path))
    return grantBoundsDoor(READS("entity"), grant);
  const isTurnChannel = (id: string | null | undefined) =>
    Boolean(id) &&
    Boolean(turnChannelId) &&
    id!.toLowerCase() === turnChannelId!.toLowerCase();
  if (TURN_CHANNEL_MEMORY.some((r) => r.test(path)))
    return isTurnChannel(askedChannelId);
  const match = TURN_THREAD_CONTEXT.exec(path);
  return match !== null && isTurnChannel(match[1]);
}

/**
 * Does one live scope of the grant reach space `workspaceId`: anywhere
 * (unbounded, or an app's pod-wide read) or spaces that include it? A scope
 * pinned to projects or objects, one with no permission, or one whose place
 * does not parse reaches no space (fail closed), as `grantReadsInSpace`.
 */
function grantReachesSpace(grant: KeyGrant, workspaceId: string): boolean {
  const holder = holderOfGrant(grant);
  return grant.scopes.some((scope) => {
    if (scope.permissions.length === 0) return false;
    if (scope.projectIds || scope.entityIds) return false;
    let place: ReturnType<typeof parsePlace>;
    try {
      place = parsePlace(scope, holder);
    } catch {
      return false; // not a place (PlaceError): it reaches no space
    }
    if (place.kind === "unbounded" || place.kind === "pod") return true;
    return place.kind === "spaces" && place.ids.includes(workspaceId);
  });
}

/**
 * What a bounded IS delegation is told when the fence refuses it: tool briefs
 * for a space its grant does not reach name that space; anything else is
 * {@link restDoorRefusal}.
 */
export function isDelegationDoorRefusal(
  method: string,
  path: string,
  grant: KeyGrant,
  workspaceId?: string | null
): { error: string; missing?: string[] } {
  if (
    BRIEFS.test(path) &&
    workspaceId &&
    !grantReachesSpace(grant, workspaceId)
  )
    return {
      error: `This turn's grant does not reach space ${workspaceId}: the tool briefs carry that space's governance, so they are not read there. Nothing was read: this is a refusal, not an empty answer. The person can widen what their AI may reach in pod admin.`,
    };
  return restDoorRefusal(method, path, grant);
}

/**
 * What a fenced key is told when `restDoorAllowed` refuses it. A classified
 * read door that the grant does not reach names the permissions that would
 * open it ("it needs 'project.read'"), as the MCP refusal does
 * (`mcpToolRefusal`): "does not support scoped keys yet" sent the agent and
 * the person looking for a missing feature when the fix was one permission
 * (knowledge 10bc6340). Any other refusal (an unclassified door, a pinned
 * key on an aggregate door) keeps {@link GRANT_DOOR_UNSUPPORTED}.
 */
export function restDoorRefusal(
  method: string,
  path: string,
  grant: KeyGrant
): { error: string; missing?: string[] } {
  const m = method.toUpperCase();
  const door =
    m === "GET" || m === "HEAD"
      ? GRANT_REST_GET_READS.find(([r]) => r.test(path))?.[1]
      : m === "POST"
        ? GRANT_REST_POST_READS.find(([r]) => r.test(path))?.[1]
        : undefined;
  const missing = readDoorMissing(door, grant);
  if (!missing || missing.length === 0)
    return { error: GRANT_DOOR_UNSUPPORTED };
  // The frame read door admits a room on `channel.read`; the fence cannot see
  // which surface was asked, so it must not tell a key that asked for a cell
  // frame that `channel.read` would open it.
  if (door === FRAME_READ) {
    return {
      error:
        "This key's grant does not let it read through this door: it reads a room (one conversation) with 'channel.read', or every kind it serves pod-wide; the pod's command bar in a space where it reads every one of those kinds. Any other cell, page or board is read as the person, never by a key pinned to spaces, whatever it holds. Nothing was read: this is a refusal, not an empty answer. The person can widen this access in pod admin.",
      missing,
    };
  }
  const needs = missing.map((p) => `'${p}'`).join(" and ");
  // A door that asks for an action other than `read` (a run, a create, an
  // install…) says THAT action: "does not let it read this … Nothing was read"
  // sent an agent refused a tool run looking for a read permission it held.
  const action = door?.bound === "narrowed" ? door.action : "read";
  if (action !== "read") {
    const verb = resolveActionLabel(action, "imperative").toLowerCase();
    return {
      error: `This key's grant does not let it ${verb} this: it needs ${needs}. Nothing was attempted: this is a refusal, not a failed attempt. The person can widen this access in pod admin.`,
      missing,
    };
  }
  return {
    error: `This key's grant does not let it read this: it needs ${needs}. Nothing was read: this is a refusal, not an empty answer. The person can widen this access in pod admin.`,
    missing,
  };
}

/**
 * The unclassified write baseline (`grant-door-write-baseline.ts`) as
 * matchers: `METHOD /path/:param` → the method and a regex of the path
 * relative to /api/hub, each `:param` standing for one segment. The
 * classification tripwire checks that no other served write matches one.
 */
const UNCLASSIFIED_WRITES: ReadonlyArray<readonly [string, RegExp]> =
  UNCLASSIFIED_WRITE_ROUTES.map((row) => {
    const [method, path] = row.split(" ") as [string, string];
    const pattern = path
      .split("/")
      .map((seg) =>
        seg.startsWith(":")
          ? "[^/]+"
          : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      )
      .join("/");
    return [method, new RegExp(`^${pattern}/?$`)] as const;
  });

/**
 * Hub REST: may a person's app token (`app_person`) make this request? Not a
 * write nobody has classified yet (the baseline): its handler is not known
 * to check what the person granted the app, and the token acts AS the person,
 * so every owner check behind it passes (a connected app hard-purging a
 * space, R1 A risk 1). Any other request goes on to the fence and the gate.
 * The Hub middleware asks it for an `app_person` key only, whatever its
 * grant (step 2 extends the refusal to every fenced key).
 */
export function appPersonWriteAllowed(method: string, path: string): boolean {
  const m = method.toUpperCase();
  return !UNCLASSIFIED_WRITES.some(([um, r]) => um === m && r.test(path));
}

/** The 403 message for a request `appPersonWriteAllowed` refused. */
export const APP_PERSON_WRITE_UNSUPPORTED =
  "This door does not take an app's sign-in yet: it does not check what you allowed this app to do. Nothing was changed. Do this in your pod, or through a door the app's access covers.";

/**
 * MCP: may a scoped key call a tool whose definition declares `door` (its
 * `access`)? A write passes to the gate; a read door bounds it; no door is
 * refused (closed by default). A name no tool carries is never asked: the
 * caller lets MCP answer it.
 */
export function mcpToolAllowed(
  door: McpToolDoor | undefined,
  grant: KeyGrant
): boolean {
  if (!door) return false;
  return door.bound === "write" || grantBoundsDoor(door, grant);
}

/**
 * How a key-reachable tRPC MUTATION is bounded by a grant (S7).
 *
 *  - `gated`: every write reaches the governed-write gate with the REAL
 *    target (stored row or validated input) and nothing is written before
 *    it, so rung 0 (`grantWriteDenial`) bounds it by the key's grant.
 *  - `owner_wide`: acts for the whole owner; no grant can narrow it.
 *  - `refused`: the gate does not bound it yet (gates a workspace the caller
 *    picked, writes before the gate, or no grant check at all), or it waits
 *    on a product decision. Refused for a scoped key until fixed / decided.
 */
export type TrpcWriteDoor =
  | { readonly bound: "gated" }
  | { readonly bound: "owner_wide"; readonly reason: string }
  | { readonly bound: "refused"; readonly reason: string };

const GATED: TrpcWriteDoor = { bound: "gated" };
const OWNER_WIDE = (reason: string): TrpcWriteDoor => ({
  bound: "owner_wide",
  reason,
});

/**
 * Every key-reachable tRPC MUTATION, by procedure path: the hub router
 * (`/api/hub/trpc`) and the core-router procedures built on
 * `apiKeyMiddleware`. The set is DERIVED from the live routers by
 * `__tripwires__/trpc-mutation-classification.tripwire.test.ts`; an
 * unclassified mutation is refused for every scoped key (fail closed).
 *
 * Plan + evidence (file:line per row):
 * lanes/wf-w1/_docs/13-trpc-mutation-fence-plan.md §1.2 / §2. A `refused` row
 * moves to `gated` only with its root fix (W2) and a test proving the gate
 * sees the real target.
 */
export const TRPC_KEY_MUTATION_DOORS: Readonly<Record<string, TrpcWriteDoor>> =
  {
    // (a) GATED — the gate bounds them with the grant.
    "channels.createExternalChannel": GATED,
    "skills.createSkill": GATED,
    "views.updateView": GATED,
    "views.arrangeBento": GATED,
    "views.updateContent": GATED,
    "widgetDefinitions.upsertWidgetDef": GATED,
    "automations.pauseAutomation": GATED,
    "automations.deleteAutomation": GATED,
    "signals.classify": GATED, // writes nothing
    "playbooks.promote": GATED,
    "playbooks.update": GATED,
    "entities.deleteEntities": GATED,
    "entities.deleteEntity": GATED,
    "documents.createDocument": GATED,
    "documents.patchDocument": GATED,
    "documents.createDocumentProposal": GATED,
    "branches.createBranch": GATED,
    "branches.mergeBranch": GATED,
    "relationDefs.create": GATED,
    "n8nActions.analyzeContent": GATED, // writes nothing

    // (c)/(d) → GATED by their W2 root fix: the gate now sees the REAL target.
    // Each group is proven through the real Bearer door on PGlite by the test
    // named beside it.
    // W2a — routers/hub-protocol/gate-on-target.entities.pglite.test.ts
    "entities.createEntity": GATED,
    "entities.updateEntities": GATED,
    "entities.updateEntity": GATED,
    // W2a — routers/hub-protocol/gate-on-target.schema.pglite.test.ts
    "relations.createRelation": GATED,
    "relations.deleteRelation": GATED,
    "profiles.createProfile": GATED,
    "profiles.setRenderer": GATED,
    "profiles.createPropertyDef": GATED,
    // The batch (ticket a375443d): one gate, pod-wide unless every field is an
    // overlay — the same target rule as one def.
    "profiles.createPropertyDefs": GATED,
    "profiles.updatePropertyDef": GATED,
    // D2 (founder 2026-10-20): the parent's workspace; a pod-wide role is pod
    // scope — routers/hub-protocol/gate-on-target.schema.pglite.test.ts
    "entities.attachFacet": GATED,
    "entities.updateFacet": GATED,
    "entities.detachFacet": GATED,
    // W2b — every channel/session/memory write passes `assertChannelWrite` on
    // the CHANNEL's workspace (D4: an AI turn is a message.create there) —
    // routers/hub-protocol/gate-on-target.channels.pglite.test.ts
    "channels.resolveOrCreateChannel": GATED,
    "channels.bindChannel": GATED,
    "channels.sendExternalMessage": GATED,
    "channels.postToA2AIChannel": GATED,
    "channels.triggerAI": GATED,
    "context.updateThreadContext": GATED,
    "sessions.getOrCreate": GATED,
    "sessions.update": GATED,
    "sessions.close": GATED,
    "compactedStates.create": GATED,
    // W2c — the rest of class (c): linking returns the proposal instead of
    // inserting; the pre-gate writes (pod-wide view, session document) are
    // grant-checked; propertyDefs.create is gated (migration.migrate's last
    // ungated sub-write); signals check the grant and the relay route —
    // routers/hub-protocol/gate-on-target.misc.pglite.test.ts
    "linking.linkEntity": GATED,
    "linking.linkDocument": GATED,
    "views.createView": GATED,
    "documents.upsertSessionSection": GATED,
    "migration.migrate": GATED,
    "signals.fetch": GATED,
    "signals.subscriptions": GATED,
    "signals.batch": GATED,
    "signals.capture": GATED,
    "n8nActions.createEntity": GATED,

    // (b) OWNER-WIDE — need an unbounded `*` key.
    "channels.ensurePersonal": OWNER_WIDE(
      "The owner's pod-wide personal channel; ignores the workspace."
    ),
    "services.register": OWNER_WIDE(
      "Rewrites a pod-global intelligence service (pod admin / is_internal)."
    ),
    "intelligenceRegistry.storeServiceSecret": OWNER_WIDE(
      "Upserts the key principal's vault secret for a free-form serviceId; no gate."
    ),

    // (c) REFUSED until the W2 root fix — none left: W2a–W2c fixed every one
    // and flipped it to GATED above. A new refused row needs its reason.

    // (d) PRODUCT DECISIONS (founder 2026-10-20, plan §2 D1–D5), applied in
    // W2d — routers/hub-protocol/gate-on-target.decisions.pglite.test.ts.
    // D1: arming/running a flow is owner authority — a person's key needs
    // unbounded `*` inside the door; an agent key keeps its proposal path.
    "automations.createAutomation": GATED,
    "automations.updateAutomation": GATED,
    "automations.activateAutomation": GATED,
    "automations.triggerAutomation": GATED,
    // D3: revising honours the key's space / project / object pins, and a
    // fenced key never changes the payload or the space (issue 314a6554),
    // save a message's words and its own proposal's title.
    "proposals.updateProposal": GATED,
    // D5: an observation is `event.create` where it lands; never widened.
    "observations.append": GATED,
  };

export const GRANT_WRITE_DOOR_UNSUPPORTED =
  "This door does not support scoped keys yet: its writes are not bounded by a grant, so no permission opens it to this key (there is nothing to ask for). Use a door that does.";

/**
 * tRPC (the Bearer door): may a key holding `grant` call this procedure?
 *
 *  - no grant (legacy key, session): always — unchanged;
 *  - query: an unfenced key always; a scoped key only a seamed one;
 *  - anything else (mutation, subscription): a `gated` mutation for any
 *    grant (rung 0 bounds it); owner-wide, refused AND unclassified ones only
 *    for an unbounded `*` key (a pinned `*` is scoped — S1).
 */
export function trpcProcedureAllowed(
  type: string,
  path: string,
  grant: KeyGrant | null | undefined
): boolean {
  if (!grant) return true;
  if (type === "query")
    return !isFencedGrant(grant) || GRANT_SAFE_TRPC_QUERIES.has(path);
  if (TRPC_KEY_MUTATION_DOORS[path]?.bound === "gated") return true;
  return isUnboundedFullAccess(grant);
}

/** The 403 message for a procedure `trpcProcedureAllowed` refused. */
export function trpcRefusalMessage(type: string, path: string): string {
  if (type === "query") return GRANT_DOOR_UNSUPPORTED;
  return TRPC_KEY_MUTATION_DOORS[path]?.bound === "owner_wide"
    ? GRANT_OWNER_WIDE_UNSUPPORTED
    : GRANT_WRITE_DOOR_UNSUPPORTED;
}
