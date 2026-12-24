/**
 * LEAN projections for the MCP list doors `synap_list_profiles` and
 * `synap_get_entities` — same convention as `synap_get_entity` (`detail:
 * lean|full`) and `synap_list_proposals` (`detail: summary|full`): the small
 * shape is the DEFAULT, `detail: "full"` returns today's rows unchanged.
 *
 * WHY (measured on the live pod, 2026-09-14). `synap_list_profiles` with no
 * arguments — the call its own description says to make "ALWAYS at session
 * start" — returned 117,197 chars (117 profiles = 39,699; 409 relation-type
 * rows = 77,468). `synap_get_entities {profileSlug:"note", limit:50}` returned
 * 70,138 chars (`properties` 20,292 + `preview` 14,618, plus 50 × six
 * always-null file columns and `systemData: {}`). Claude Code caps MCP tool
 * output at ~25k tokens and other clients are stricter, so a cold agent could
 * not read its own schema on call #1.
 *
 * Nothing here is withheld silently: every lean payload carries a `note`
 * naming what was cut and how to get it back.
 */

import { ENTITY_STRING_CAP } from "../../../services/entity-lean-list.js";
import {
  activatorKey,
  readPlaybookProcess,
} from "../../../schemas/playbook-process.js";

/** A long string cut to `cap` chars, its full length said after it. */
function capString(value: string, cap: number): string {
  return value.length > cap
    ? `${value.slice(0, cap)}…[truncated: ${value.length} chars total]`
    : value;
}

/** Profile description cap in the digest. Live p90 = 110 chars, max = 151. */
export const PROFILE_DESCRIPTION_CAP = 120;

/**
 * One profile as the default digest carries it: what an agent needs to CHOOSE
 * a kind — `id` stays because `synap_create_view` / `synap_list_views` take a
 * `profileId`. Omitted: `scope`, `icon`, and `applicableKinds` when empty
 * (it is only meaningful on a role). `description` is capped, never dropped.
 */
export function toProfileDigest(
  p: Record<string, unknown>,
  description: string | null,
  /** The kind's home space, `null` when it has none. Omitted = not said. */
  workspaceId?: string | null
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: p.id,
    slug: p.slug,
    displayName: p.displayName,
    profileKind: p.profileKind ?? "kind",
    entityScope: p.entityScope,
  };
  if (Array.isArray(p.applicableKinds) && p.applicableKinds.length > 0) {
    out.applicableKinds = p.applicableKinds;
  }
  if (description) {
    out.description = capString(description, PROFILE_DESCRIPTION_CAP);
  }
  if (workspaceId !== undefined) out.workspaceId = workspaceId;
  if (p.relevance) out.relevance = p.relevance;
  return out;
}

export interface RelationTypeRow {
  slug: string;
  workspaceId: string | null;
}

export interface RelationTypeLensGroup {
  /** `null` = pod-wide (valid in every workspace). */
  workspaceId: string | null;
  slugs: string[];
}

/**
 * The relation vocabulary as the default digest carries it: slugs grouped by
 * lens. The pod-wide group (`workspaceId: null`) lists slugs valid everywhere;
 * a workspace group lists ONLY the slugs that workspace adds beyond them. This
 * is exactly the set `relations.create` validates against (pod-wide ∪ that
 * workspace's defs), so every slug a write accepts is still named here — the
 * full rows (displayName, description, isDirectional, inverseLabel, one row
 * per workspace override) come back with `detail: "full"`.
 */
export function compactRelationTypes(
  rows: readonly RelationTypeRow[]
): RelationTypeLensGroup[] {
  const podWide = new Set(
    rows.filter((r) => r.workspaceId === null).map((r) => r.slug)
  );
  const groups = new Map<string | null, Set<string>>();
  groups.set(null, podWide);
  for (const r of rows) {
    if (r.workspaceId === null || podWide.has(r.slug)) continue;
    const set = groups.get(r.workspaceId) ?? new Set<string>();
    set.add(r.slug);
    groups.set(r.workspaceId, set);
  }
  return [...groups.entries()]
    .filter(([ws, slugs]) => ws === null || slugs.size > 0)
    .map(([workspaceId, slugs]) => ({
      workspaceId,
      slugs: [...slugs].sort(),
    }));
}

export const PROFILES_DIGEST_NOTE =
  "Digest. Profiles omit scope/icon, empty applicableKinds, and cap description at " +
  `${PROFILE_DESCRIPTION_CAP} chars. relationTypes are slugs grouped by lens: workspaceId null = ` +
  "valid in every workspace; a workspace group lists only the slugs it adds. Pass " +
  "detail:'full' for complete profile rows and full relation-type rows (displayName, " +
  "description, isDirectional, inverseLabel). Exposure edges are not listed: file an " +
  "entity into a project with synap_file_into_project.";

/** Rides a list read through ONE space only: its rows are in this order. */
export const PROFILES_RELEVANCE_NOTE =
  "relevance = how a kind matters to this space: own (brought or worked by it), used (it " +
  "holds records or a view of it), other (neither; still usable here). Absent = not told.";

/** Picks `keys` that are present and non-null — a digest never invents a field. */
function pick(
  row: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (row[k] !== null && row[k] !== undefined) out[k] = row[k];
  }
  return out;
}

/**
 * One automation as the default `synap_list_automations` carries it: what an
 * agent needs to recognise, trigger or diagnose it. Measured on the live pod
 * (2026-09-19): 30 automations = 489,440 chars, almost all `flowDefinition`
 * (the node graph) — past every client's tool-output cap. The graph comes back
 * with `detail: "full"`.
 */
const AUTOMATION_DIGEST_KEYS = [
  "id",
  "name",
  "workspaceId",
  "triggerType",
  "triggerConfig",
  "status",
  "errorMessage",
  "lastRunAt",
  "nextRunAt",
  "runCount",
  "successCount",
  "failureCount",
] as const;

export function toAutomationDigest(
  row: Record<string, unknown>
): Record<string, unknown> {
  const out = pick(row, AUTOMATION_DIGEST_KEYS);
  if (typeof row.description === "string" && row.description) {
    out.description = capString(row.description, ENTITY_STRING_CAP);
  }
  return out;
}

export const AUTOMATIONS_DIGEST_NOTE =
  "Digest: each automation omits flowDefinition (its step graph), metadata and bookkeeping " +
  `columns; description is capped at ${ENTITY_STRING_CAP} chars. Pass detail:'full' (with a small ` +
  "limit) for complete rows.";

/**
 * One saved view as the default `synap_list_views` carries it. Measured on the
 * live pod (2026-09-19): 65 views = 81 KB, dominated by `config` (a bento's
 * block layout). An agent lists views to pick a `viewId`; the layout comes
 * back with `detail: "full"`.
 */
const VIEW_DIGEST_KEYS = [
  "id",
  "name",
  "type",
  "category",
  "workspaceId",
  "projectId",
  "scopeProfileIds",
  "updatedAt",
] as const;

export function toViewDigest(
  row: Record<string, unknown>
): Record<string, unknown> {
  const out = pick(row, VIEW_DIGEST_KEYS);
  if (typeof row.description === "string" && row.description) {
    out.description = capString(row.description, ENTITY_STRING_CAP);
  }
  const anchor = viewMetadataAnchor(row);
  if (anchor) out.anchor = anchor;
  return out;
}

/**
 * The object a view's METADATA anchors it to, so a session's board or a
 * space's home is told apart from an ordinary view (`synap_find_surfaces`
 * reads the same marks): `metadata.sessionId` → the session;
 * `metadata.homeScope` or a scoped board → its project, else its space.
 * `null` for an ordinary view.
 */
function viewMetadataAnchor(
  row: Record<string, unknown>
): { kind: "session" | "project" | "workspace"; id: string } | null {
  const m = (row.metadata ?? {}) as Record<string, unknown>;
  if (typeof m.sessionId === "string" && m.sessionId)
    return { kind: "session", id: m.sessionId };
  if (!m.homeScope && m.scopedSurface !== true) return null;
  if (typeof row.projectId === "string" && row.projectId)
    return { kind: "project", id: row.projectId };
  if (typeof row.workspaceId === "string" && row.workspaceId)
    return { kind: "workspace", id: row.workspaceId };
  return null;
}

export const VIEWS_DIGEST_NOTE =
  "Digest: each view omits config (layout/blocks), query, snapshot and bookkeeping columns. " +
  "Pass detail:'full' for complete rows.";

/**
 * One playbook as the default `synap_list_playbooks` carries it (founder's
 * rule: an AI-facing list returns the id, name, status and the kind's key
 * fields; the full object comes from a get). Measured on the founder's pod
 * (build 62da6fd2, 2026-11-05): 7 Content OS playbooks = 67,855 chars, 26
 * fields each (stages, criteria, expected outputs, goal template, channel
 * spec, scorecard…). An agent lists playbooks to pick one and launch it: it
 * needs the id, what it is, whether it runs, who runs it by default and which
 * params a run must answer. The whole definition comes back with
 * `playbookId` (one, in full) or `detail: "full"`.
 */
const PLAYBOOK_DIGEST_KEYS = [
  "id",
  "name",
  "status",
  "executor",
  "workspaceId",
  "version",
] as const;

export function toPlaybookDigest(
  row: Record<string, unknown>
): Record<string, unknown> {
  const out = pick(row, PLAYBOOK_DIGEST_KEYS);
  if (typeof row.description === "string" && row.description) {
    out.description = capString(row.description, ENTITY_STRING_CAP);
  }
  // A run must answer its required params: names only, the required ones said.
  const params = Array.isArray(row.params)
    ? (row.params as Array<Record<string, unknown>>).filter(
        (p) => p && typeof p === "object" && typeof p.name === "string"
      )
    : [];
  if (params.length > 0) {
    out.params = params.map((p) => p.name as string);
    const required = params
      .filter((p) => p.required === true)
      .map((p) => p.name as string);
    if (required.length > 0) out.requiredParams = required;
  }
  // The activators a worker can be switched on with (`synap_enable_worker`
  // names one by key), never their full rules.
  const activators = readPlaybookProcess(row.subjectProfile).activators;
  if (activators.length > 0) {
    out.activators = activators.map((a) => ({
      key: activatorKey(a),
      on: a.on,
    }));
  }
  if (row.scorecard !== undefined) out.scorecard = row.scorecard;
  return out;
}

export const PLAYBOOKS_DIGEST_NOTE =
  "Digest: each playbook omits its goal template, stages, criteria, expected outputs, input strategy, " +
  `channel spec, schedule and bookkeeping columns; description is capped at ${ENTITY_STRING_CAP} chars. ` +
  "Pass playbookId for one playbook in full, or detail:'full' (with a small limit) for complete rows.";
