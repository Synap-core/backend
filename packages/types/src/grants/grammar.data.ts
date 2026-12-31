/**
 * Grants — what ONE credential may touch (W1, 2026-10-06).
 *
 * A grant never widens anything: effective access = grant ∩ the human floor.
 * It PERMITS; it never auto-approves (governance still decides propose vs
 * execute, and every floor still holds).
 *
 * THE GRAMMAR is the governance event-key grammar (`entity.create`,
 * `vault.grant`) with an optional KIND qualifier between subject and action:
 *
 *   <subject>[.<qualifier>].<action>
 *
 *   *                       everything (explicit full access), approving included
 *   entity                  read/create/update/delete every entity
 *   entity.knowledge        read/create/update/delete `knowledge` entities
 *   entity.knowledge.read   read `knowledge` entities
 *   entity.*.read           read every kind
 *   entity.read             = entity.*.read (the governance spelling)
 *   entity.knowledge.merge  merge `knowledge` entities (a gate verb, named)
 *   entity.merge            = entity.*.merge (a known gate verb, every kind)
 *   proposal.approve        approve proposals (a gate verb, named)
 *   document.read           a subject with no qualifier
 *   capability.publish_post.run  run the person's tools for ONE intent
 *   capability.run          = capability.*.run (run tools for any intent)
 *   event.dev.create        post `dev.*` activity (commits, gate runs, deploys)
 *   event.create            = event.*.create (post activity of every family)
 *
 * Matching is segment-wise and PREFIX-based: a pattern matches a request when
 * each of its segments equals the request's segment or is `*`, and it has no
 * more segments than the request. There is no partial-word globbing.
 *
 * ONE exception (founder decision 2026-10-11): a request whose action is not
 * one of the four GRANT_ACTIONS — approve, reject, merge, archive, run, bind,
 * … — is matched only by a pattern that NAMES that action. A bare subject
 * (`proposal`), a bare kind (`entity.note`, `entity.*`) and an action
 * wildcard (`document.*`) cover read/create/update/delete and nothing else.
 * Only the lone `*` covers every verb.
 *
 * The REQUEST is always derived server-side (subject/action from the door,
 * qualifier = the entity's profile slug, or the intent of the verb a
 * capability run resolved to). A credential never names its own request key.
 *
 * `capability` is qualified by INTENT (decision 2A, 2026-10-28): an app is
 * granted `capability.publish_post.run`, never every tool. Its two-segment
 * spelling stays a VERB on every intent (`capability.run`,
 * `capability.attach`, `capability.renderer_set` — the AI preset holds the
 * last two): an intent only ever appears in the three-segment form, so no
 * grant minted before the qualifier changed meaning.
 *
 * `event` (the activity log) is qualified by FAMILY, the observation
 * namespace (`dev`, `ci`: `OBSERVATION_NAMESPACES`; decision a29a40d4,
 * 2026-10-28): a CI poster is granted `event.ci.create`. Like `capability`,
 * its two-segment spelling stays a verb on every family, so every key minted
 * with `event.create` since D5 keeps posting every family, and the canonical
 * spelling of an every-family pattern stays the short one
 * (`canonicalPermission`).
 *
 * Pure — no I/O. Shared by the backend, the UI and the CLI.
 *
 * HOME: THIS FILE is the one declaration (`grammar.ts` only re-exports it),
 * a dependency-free LEAF: no import, so a consumer that cannot depend on the
 * package (the SDK, until a types release lands) vendors it byte-for-byte and
 * pins the copy with a tripwire. Public as `@synap-core/types/grants/grammar`
 * and through `@synap-core/types/grants`; `@synap/governance-policy/grants`
 * re-exports it — the engine and every door read the same grammar.
 *
 * KEEP IT IMPORT-FREE (pinned by `grammar-leaf.test.ts`).
 */

/**
 * Subjects whose request key carries a qualifier: `entity` (the kind, a profile
 * slug), `capability` (the intent a run serves) and `event` (the activity
 * family, an observation namespace).
 */
export const QUALIFIED_GRANT_SUBJECTS = [
  "entity",
  "capability",
  "event",
] as const;

export type QualifiedGrantSubject = (typeof QUALIFIED_GRANT_SUBJECTS)[number];

/** What each qualified subject's qualifier names. */
export const GRANT_QUALIFIER_OF = {
  entity: "kind",
  capability: "intent",
  event: "family",
} as const satisfies Record<QualifiedGrantSubject, string>;

/**
 * Qualified subjects whose two-segment spelling is ALWAYS `<subject>.<verb>`:
 * their qualifier is only ever written in the three-segment form.
 */
const VERB_FIRST_SUBJECTS: readonly string[] = ["capability", "event"];

/**
 * Qualified subjects whose every-qualifier pattern is SPELLED in two segments
 * (`event.create`, never `event.*.create`): the spelling every stored key and
 * template already holds. Matching never depends on it.
 */
const SHORT_SPELLED_SUBJECTS: readonly string[] = ["event"];

/**
 * The verbs a bare subject or kind covers. Every other verb (a governance gate
 * verb) is granted only by a pattern that names it.
 */
export const GRANT_ACTIONS = ["read", "create", "update", "delete"] as const;

/**
 * The gate verbs `entity.<verb>` is read as — `entity.merge` = merge every
 * kind, never the kind "merge". The set is the entity subject's gate verbs
 * (governance-policy `DESTRUCTIVE_ACTIONS` and every `entity/<verb>` door,
 * pinned by `grants-gate-actions.tripwire.test.ts`) plus the review verbs.
 * A verb that is also a kind slug stays OUT (`grant`, `place` are kinds):
 * listing it would turn a person's `entity.grant` into "grant every kind".
 * Any verb still parses in the three-segment spelling (`entity.*.<verb>`).
 */
export const GRANT_GATE_ACTIONS = [
  "approve",
  "reject",
  "merge",
  "unmerge",
  "archive",
  "restore",
  "purge",
  "move",
  "transition",
] as const;

const SEGMENT = /^(?:\*|[a-z0-9][a-z0-9_-]*)$/;

/**
 * The POD PLACE's reserved id (decision 097415a5, 25 Dec 2026): a scope whose
 * `workspaceIds` is exactly `[NO_SPACE_ID]` reaches the rows in NO space
 * (`workspace_id IS NULL`: the person's pod board, a project's board,
 * pod-wide records) and nothing else. It is the nil uuid, which no space ever
 * has, so a reader that does not know it fails CLOSED: it names a space that
 * does not exist. It stands alone in its scope (never beside a space, a
 * project or an object pin), and a request never names it: a request in no
 * space says `workspaceId: null`.
 */
export const NO_SPACE_ID = "00000000-0000-0000-0000-000000000000";

/**
 * Does this space list name the pod place's reserved id at all? The ONE
 * reading of "the reserved id is here", for the readers that refuse or route
 * it (`null`/absent = no space list = no).
 */
export function namesNoSpaceId(
  ids: readonly string[] | null | undefined
): boolean {
  return ids != null && ids.includes(NO_SPACE_ID);
}

/**
 * Is this space list the pod place itself: exactly `[NO_SPACE_ID]`, alone?
 * The ONE reading every grant reader shares (`permits`, the read clause, the
 * reach parse, the summary words); the reserved id beside a space is not the
 * pod place, and every reader fails it closed.
 */
export function isPodPlaceSpaceList(
  ids: readonly string[] | null | undefined
): boolean {
  return ids != null && ids.length === 1 && ids[0] === NO_SPACE_ID;
}

export interface GrantScope {
  /** Permission patterns (see the grammar above). */
  permissions: readonly string[];
  /**
   * null/undefined = any workspace the human can reach; `[NO_SPACE_ID]` =
   * only the pod place (rows in no space).
   */
  workspaceIds?: readonly string[] | null;
  /** null/undefined = no project narrowing. */
  projectIds?: readonly string[] | null;
  /** null/undefined = no object pinning. */
  entityIds?: readonly string[] | null;
  /**
   * The APPLICATION this credential acts as — the app's `public_id`
   * (`grants.client_id`), or null/undefined for a bare key with no app
   * identity. ATTRIBUTION ONLY: it lets a write be recorded "via <app>"
   * alongside the connecting human; it NEVER widens what the grant permits.
   */
  clientId?: string | null;
}

/**
 * Is this scope limited to some spaces, projects or objects? ANY limit counts —
 * an empty list included (it narrows to nothing). A `*` scope with a limit is
 * NOT full access: it is a scoped key like any other (S1, 2026-10-20).
 */
export function isNarrowedScope(scope: GrantScope): boolean {
  return Boolean(scope.workspaceIds || scope.projectIds || scope.entityIds);
}

export interface GrantRequest {
  subject: string;
  /** The kind (profile slug) for a qualified subject; unknown → omit. */
  qualifier?: string | null;
  action: string;
  /**
   * The space the object sits in (or is made in). `null` = explicitly NO
   * space (the pod place); `undefined` = unknown, which a scope pinned to
   * spaces or to the pod place refuses.
   */
  workspaceId?: string | null;
  /** The projects the object belongs to (or is being filed into). */
  projectIds?: readonly string[] | null;
  entityId?: string | null;
}

export class InvalidPermissionError extends Error {}

function isQualified(subject: string): boolean {
  return (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(subject);
}

function isGrantAction(action: string): boolean {
  return (GRANT_ACTIONS as readonly string[]).includes(action);
}

/**
 * Parse a pattern into its segments, normalising the governance spelling
 * `entity.read` / `entity.merge` (a qualified subject + a GRANT_ACTIONS or
 * GRANT_GATE_ACTIONS verb) to `entity.*.read` / `entity.*.merge`, and every
 * two-segment `capability.<verb>` / `event.<verb>` to `<subject>.*.<verb>`.
 * Throws InvalidPermissionError on a malformed pattern.
 */
export function parsePermission(pattern: string): string[] {
  const segs = pattern.trim().split(".");
  if (
    segs.length === 0 ||
    segs.length > 3 ||
    segs.some((s) => !SEGMENT.test(s))
  )
    throw new InvalidPermissionError(
      `Invalid permission "${pattern}": use <subject>[.<kind>].<action>, lowercase, * for any`
    );
  if (segs[0] === "*" && segs.length > 1)
    throw new InvalidPermissionError(
      `Invalid permission "${pattern}": a leading * stands alone`
    );
  if (
    segs.length === 2 &&
    isQualified(segs[0]) &&
    (isGrantAction(segs[1]) ||
      (GRANT_GATE_ACTIONS as readonly string[]).includes(segs[1]) ||
      VERB_FIRST_SUBJECTS.includes(segs[0]))
  ) {
    return [segs[0], "*", segs[1]];
  }
  if (segs.length === 3 && !isQualified(segs[0]))
    throw new InvalidPermissionError(
      `Invalid permission "${pattern}": "${segs[0]}" has no kind qualifier`
    );
  return segs;
}

/**
 * The canonical spelling of parsed segments: joined, except an every-family
 * `event.*.<verb>`, which is spelled `event.<verb>` (see SHORT_SPELLED_SUBJECTS).
 */
export function canonicalPermission(segs: readonly string[]): string {
  if (
    segs.length === 3 &&
    segs[1] === "*" &&
    SHORT_SPELLED_SUBJECTS.includes(segs[0]!)
  )
    return `${segs[0]}.${segs[2]}`;
  return segs.join(".");
}

/** The request's key segments: [subject, qualifier|*, action] or [subject, action]. */
export function requestSegments(req: GrantRequest): string[] {
  return isQualified(req.subject)
    ? [req.subject, req.qualifier || "*", req.action]
    : [req.subject, req.action];
}

/**
 * Does one pattern cover the request key? A request with an UNKNOWN qualifier
 * (`*`) is only covered by a pattern that accepts any kind there — a
 * kind-specific pattern never matches an object whose kind is unknown. A
 * gate-verb request (not in GRANT_ACTIONS) is covered only by `*` or by a
 * pattern naming that verb.
 */
export function patternMatches(pattern: string, req: GrantRequest): boolean {
  if (matchesKey(pattern, req)) return true;
  const alias =
    req.action === "read" &&
    Object.hasOwn(GRANT_READ_SUBJECT_ALIASES, req.subject)
      ? GRANT_READ_SUBJECT_ALIASES[req.subject]!
      : null;
  return alias !== null && matchesKey(pattern, { ...req, subject: alias });
}

/**
 * A subject whose READ another subject's read also grants. The word is Cell
 * for users and agents (founder, 23 Nov 2026), so `cell.read` reads the cell
 * TYPES (`widget`, the `widget_definitions` catalog) beside the placed cells
 * (`cell`): an app asking for `cell.read` sees the catalog its cells come
 * from. `widget.read` keeps working as it did. Read only: no write, gate verb
 * or delete widens through it.
 */
export const GRANT_READ_SUBJECT_ALIASES: Readonly<Record<string, string>> = {
  widget: "cell",
};

function matchesKey(pattern: string, req: GrantRequest): boolean {
  const p = parsePermission(pattern);
  if (p.length === 1 && p[0] === "*") return true;
  const r = requestSegments(req);
  if (p.length > r.length) return false;
  if (!isGrantAction(req.action) && p[r.length - 1] !== req.action)
    return false;
  return p.every((seg, i) => seg === "*" || seg === r[i]);
}

/**
 * Does the grant permit this request (permission AND every resource set)?
 *
 * A scope pinned to the pod place (`[NO_SPACE_ID]`, exactly) permits only a
 * request that says it is in NO space (`workspaceId === null`); an unknown
 * space (`undefined`) is refused. A scope pinned to real spaces never permits
 * a request in no space, and a request that names `NO_SPACE_ID` itself, or a
 * scope that mixes it with spaces, is refused (fail closed).
 */
export function permits(grant: GrantScope, req: GrantRequest): boolean {
  if (!grant.permissions.some((p) => patternMatches(p, req))) return false;
  if (grant.workspaceIds) {
    if (grant.workspaceIds.includes(NO_SPACE_ID)) {
      if (!isPodPlaceSpaceList(grant.workspaceIds) || req.workspaceId !== null)
        return false;
    } else if (
      !req.workspaceId ||
      req.workspaceId === NO_SPACE_ID ||
      !grant.workspaceIds.includes(req.workspaceId)
    )
      return false;
  }
  if (grant.entityIds) {
    if (!req.entityId || !grant.entityIds.includes(req.entityId)) return false;
  }
  if (grant.projectIds) {
    // Fail closed: an object whose projects are unknown is outside the grant.
    if (!req.projectIds?.some((p) => grant.projectIds!.includes(p)))
      return false;
  }
  return true;
}

/**
 * For a read/write of a QUALIFIED subject, which kinds does the grant allow?
 * `"all"` — any kind; a list — only those kinds; `[]` — none. Used to build a
 * SQL clause (`entities.type IN (…)`) instead of matching row by row.
 */
export function allowedQualifiers(
  grant: GrantScope,
  subject: string,
  action: string
): "all" | string[] {
  const kinds = new Set<string>();
  for (const raw of grant.permissions) {
    const p = parsePermission(raw);
    if (p.length === 1 && p[0] === "*") return "all";
    if (p[0] !== "*" && p[0] !== subject) continue;
    const q = p[1];
    const a = p[2];
    if (!isGrantAction(action) && a !== action) continue;
    if (a !== undefined && a !== "*" && a !== action) continue;
    if (q === undefined || q === "*") return "all";
    kinds.add(q);
  }
  return [...kinds];
}

/** Validate a whole permission list (throws on the first bad pattern). */
export function assertPermissions(permissions: readonly string[]): void {
  if (permissions.length === 0)
    throw new InvalidPermissionError("A grant needs at least one permission");
  for (const p of permissions) parsePermission(p);
}

/** A human-minted key lives 90 days unless the person picks otherwise. */
export const DEFAULT_KEY_TTL_DAYS = 90;

/**
 * The expiry for a mint: omitted → DEFAULT_KEY_TTL_DAYS; a number → that many
 * days; `null` → never (an explicit choice — the UI flags it).
 */
export function resolveKeyExpiry(
  expiresInDays: number | null | undefined,
  now: number = Date.now()
): Date | null {
  if (expiresInDays === null) return null;
  const days = expiresInDays ?? DEFAULT_KEY_TTL_DAYS;
  return new Date(now + days * 86_400_000);
}
