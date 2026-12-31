/**
 * HIDDEN FIELDS at every answer's EXIT (team roles, 0597, step 5; design: pod
 * document 0c7c93e2, "Hidden fields").
 *
 * A team role's `cannot_see` hides fields from its holders everywhere, the AI
 * acting for them included. Hundreds of reads select a record's properties,
 * and no one serializer shapes them all, so the mask is applied where every
 * answer LEAVES the pod for a person, never at each read:
 *
 *   - tRPC over HTTP (`personGrantMiddleware`, trpc.ts), the outermost call;
 *   - Hub REST (`personGrantHubMiddleware`): the AI service, apps, frames;
 *   - MCP `tools/call` (routers/mcp/index.ts);
 *   - the external API (routers/external/middleware.ts);
 *   - realtime: a space whose records the person sees masked is refused the
 *     room (`personReadsWholeStream`), as a narrowed read is.
 *
 * An exit is entered once (`runAsMaskExit`): a door called from within
 * another answers it whole, so a read-merge-write inside the pod never drops a
 * hidden value; only the outermost answer is masked.
 *
 * The walk (`maskAnswer`) finds every properties bag in the answer (a
 * `properties`, `*Properties`, `changes` or `changedFields` object) and every
 * field-change row (`{ field, before, after }`), reads the real kind and place
 * of the record it belongs to by its id (an entity or a facet), and takes the
 * hidden fields out through the ONE door, `maskFields`. A bag whose record is
 * not known (a draft, an event's payload) loses every field hidden for ANY
 * kind: it fails closed.
 *
 * Pinned by `hidden-fields-exits.tripwire.test.ts`.
 */
import {
  db,
  entities,
  entityFacets,
  profiles,
  relations,
  liveRelationWhere,
  getRequestViewerMask,
  hiddenFieldNames,
  hiddenFieldsAt,
  maskFields,
  runAsMaskExit,
  type ViewerMask,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { eq, inArray, sql as drizzleSql, type AnyColumn } from "drizzle-orm";

type Database = any;

/** A properties bag's key: `properties`, `previousProperties`, `changes`… */
const BAG_KEY = /^(properties|[a-zA-Z]+Properties|changes|changedFields)$/;
/** The keys of a field-change row that name its field. */
const FIELD_KEYS = ["field", "fieldSlug", "property", "propertySlug"] as const;
/** The keys of a field-change row that carry a value. */
const VALUE_KEYS = [
  "value",
  "before",
  "after",
  "from",
  "to",
  "old",
  "new",
  "oldValue",
  "newValue",
  "previous",
  "previousValue",
  "current",
  "proposed",
  "proposedValue",
] as const;
/**
 * Text a search or an answer wrote FROM a record's fields (a search hit's
 * highlights and snippets, the indexed properties text, an excerpt, a
 * citation): every `field: value` mention of a hidden field is taken out of
 * each string below these keys.
 */
const TEXT_KEYS =
  /^(snippets?|highlights?|excerpts?|propsText|matchedText|quotes?|citations?)$/;
/** The keys that may name the record a node belongs to. */
const ID_KEYS = ["entityId", "subjectId", "id"] as const;

/** The deepest an answer is walked (an answer is JSON; past this, cut). */
const MAX_DEPTH = 64;

type Node = Record<string, unknown>;

function isPlainObject(v: unknown): v is Node {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** The record ids a node may belong to: its own, then its parent's. */
function idsOf(node: Node, parent: Node | null): string[] {
  const ids: string[] = [];
  for (const n of [node, parent])
    if (n)
      for (const k of ID_KEYS) {
        const v = n[k];
        if (typeof v === "string" && isUuid(v)) ids.push(v);
      }
  return ids;
}

function fieldOfRow(node: Node): string | null {
  for (const k of FIELD_KEYS)
    if (typeof node[k] === "string") return node[k] as string;
  return null;
}

function isFieldChangeRow(node: Node): boolean {
  return fieldOfRow(node) !== null && VALUE_KEYS.some((k) => k in node);
}

/** Every id a bag or a field-change row of the answer may belong to. */
function collectIds(value: unknown): Set<string> {
  const ids = new Set<string>();
  const seen = new WeakSet<object>();
  const walk = (v: unknown, parent: Node | null, depth: number) => {
    if (depth > MAX_DEPTH || !v || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) walk(item, parent, depth + 1);
      return;
    }
    if (!isPlainObject(v)) return;
    const hasBag = Object.keys(v).some(
      (k) => BAG_KEY.test(k) && isPlainObject(v[k])
    );
    if (hasBag || isFieldChangeRow(v))
      for (const id of idsOf(v, parent)) ids.add(id);
    for (const child of Object.values(v)) walk(child, v, depth + 1);
  };
  walk(value, null, 0);
  return ids;
}

/** A record as the mask reads it: its kind and its place. */
interface Located {
  kind: string;
  workspaceId: string | null;
  projectIds: string[];
}

/**
 * The real kind and place of each id: an entity (its `type`, its space, its
 * projects) or a facet (its role's slug, its space, its entity's projects).
 * ONE read for the whole answer (a union of the two), only for the ids it
 * carries; the projects ride on it only when the person holds a project seat.
 */
async function locate(
  database: Database,
  ids: readonly string[],
  mask: ViewerMask
): Promise<Map<string, Located>> {
  const located = new Map<string, Located>();
  if (ids.length === 0) return located;
  const projectsOf = (owner: AnyColumn) =>
    mask.projects.size > 0
      ? drizzleSql<
          string[] | null
        >`(select array_agg(${relations.targetEntityId}) from ${relations} where ${relations.type} = 'belongs_to_project' and ${relations.sourceEntityId} = ${owner} and ${liveRelationWhere()})`
      : drizzleSql<string[] | null>`null::uuid[]`;
  const rows: Array<{
    id: string;
    kind: string;
    workspaceId: string | null;
    projectIds: string[] | null;
    facet: boolean;
  }> = await database
    .select({
      id: entities.id,
      kind: entities.type,
      workspaceId: entities.workspaceId,
      projectIds: projectsOf(entities.id),
      facet: drizzleSql<boolean>`false`,
    })
    .from(entities)
    .where(inArray(entities.id, [...ids]))
    .unionAll(
      database
        .select({
          id: entityFacets.id,
          kind: profiles.slug,
          workspaceId: entityFacets.workspaceId,
          projectIds: projectsOf(entityFacets.entityId),
          facet: drizzleSql<boolean>`true`,
        })
        .from(entityFacets)
        .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
        .where(inArray(entityFacets.id, [...ids]))
    );
  // An entity's own id wins over a facet that shares it (never in practice).
  for (const r of [...rows].sort((a, b) => Number(b.facet) - Number(a.facet)))
    located.set(r.id, {
      kind: r.kind,
      workspaceId: r.workspaceId,
      projectIds: r.projectIds ?? [],
    });
  return located;
}

/**
 * Mask an answer for a viewer: every hidden field out of every properties
 * bag and field-change row it carries. Copy on write: the answer itself (a
 * cached row, a shared object) is never mutated. No mask: the same answer.
 */
export async function maskAnswer<T>(
  value: T,
  mask: ViewerMask | null | undefined = getRequestViewerMask(),
  database: Database = db
): Promise<T> {
  if (!mask || value === null || typeof value !== "object") return value;
  const located = await locate(database, [...collectIds(value)], mask);

  /** Kind and hidden set for a node: its record's, else fail closed. */
  const scopeOf = (
    node: Node,
    parent: Node | null
  ): { kind: string | null; hidden: ReadonlySet<string> } => {
    for (const id of idsOf(node, parent)) {
      const at = located.get(id);
      if (at) return { kind: at.kind, hidden: hiddenFieldsAt(mask, at) };
    }
    return { kind: null, hidden: mask.any };
  };

  const anyNames = hiddenFieldNames(mask.any, null);
  const seen = new WeakMap<object, unknown>();
  const transform = (
    v: unknown,
    parent: Node | null,
    depth: number
  ): unknown => {
    if (depth > MAX_DEPTH || !v || typeof v !== "object") return v;
    if (seen.has(v)) return seen.get(v);
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((item) => {
        const next = transform(item, parent, depth + 1);
        if (next !== item) changed = true;
        return next;
      });
      const result = changed ? out : v;
      seen.set(v, result);
      return result;
    }
    if (!isPlainObject(v)) return v;
    // Copy on write: `copy.node` is the answer's own copy once one is needed.
    const copy: { node: Node | null } = { node: null };
    const set = (k: string, next: unknown) => {
      copy.node ??= { ...v };
      copy.node[k] = next;
    };
    let scope: ReturnType<typeof scopeOf> | null = null;
    const scoped = () => (scope ??= scopeOf(v, parent));
    // A field-change row of a hidden field keeps its field, not its values.
    const dropped = new Set<string>();
    const field = fieldOfRow(v);
    if (field !== null && VALUE_KEYS.some((k) => k in v)) {
      const { kind, hidden } = scoped();
      if (hiddenFieldNames(hidden, kind).has(field)) {
        const node: Node = { ...v };
        for (const k of VALUE_KEYS)
          if (k in node) {
            delete node[k];
            dropped.add(k);
          }
        node.hidden = true;
        copy.node = node;
      }
    }
    for (const [k, child] of Object.entries(v)) {
      if (dropped.has(k)) continue;
      if (TEXT_KEYS.test(k)) {
        const next = maskTextDeep(child, anyNames, depth + 1);
        if (next !== child) set(k, next);
        continue;
      }
      if (BAG_KEY.test(k) && isPlainObject(child)) {
        const { kind, hidden } = scoped();
        const masked = maskFields(kind, child, hidden);
        const next = transform(masked, v, depth + 1);
        if (next !== child) set(k, next);
        continue;
      }
      const next = transform(child, v, depth + 1);
      if (next !== child) set(k, next);
    }
    const result = copy.node ?? v;
    seen.set(v, result);
    return result;
  };
  return transform(value, null, 0) as T;
}

/**
 * Run `fn` as an answer's exit: the outermost exit masks what it returns
 * (`mask` reads the viewer mask in force when the answer is ready); a nested
 * one returns it whole.
 */
export function runMaskedExit<T>(
  fn: () => Promise<T>,
  mask: (answer: T) => Promise<T>
): Promise<T> {
  return runAsMaskExit(async (outermost) => {
    const answer = await fn();
    return outermost ? mask(answer) : answer;
  });
}

/**
 * A tRPC procedure's exit: a request served over HTTP (`isServed`) leaves
 * masked, the outermost call only; a caller built inside the server answers
 * whole (its own door's exit masks). Used by every tRPC door that enters the
 * person grant (`personGrantMiddleware`, the key door `apiKeyMiddleware`).
 */
export function trpcMaskedExit<R>(
  isServed: boolean,
  next: () => Promise<R>
): Promise<R> {
  if (!isServed) return next();
  // The result of a tRPC middleware, read by the two fields this needs: kept
  // out of the type so the whole procedure chain is not compared to it.
  return runMaskedExit(next, async (result) => {
    const answer = result as unknown as { ok: boolean; data?: unknown };
    return answer.ok
      ? ({ ...answer, data: await maskAnswer(answer.data) } as unknown as R)
      : result;
  });
}

/**
 * Mask a JSON HTTP answer (Hub REST, the external API) in place of `c.res`.
 * Only a JSON body is read; a stream or a file passes (no route streams a
 * record's properties to a masked person: see the tripwire).
 */
export async function maskJsonResponse(c: { res: Response }): Promise<void> {
  const mask = getRequestViewerMask();
  if (!mask) return;
  const type = c.res.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return;
  const text = await c.res.clone().text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return;
  }
  const masked = await maskAnswer(body, mask);
  if (masked === body) return;
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  c.res = new Response(JSON.stringify(masked), {
    status: c.res.status,
    statusText: c.res.statusText,
    headers,
  });
}

/**
 * Mask an MCP tool result: its structured content and every text part that
 * is JSON. A text part that is not JSON is prose a tool wrote from records
 * the exit cannot read field by field: it loses every line that names a
 * hidden field (fails closed).
 */
export async function maskToolResult<
  T extends { content?: unknown; structuredContent?: unknown },
>(result: T): Promise<T> {
  const mask = getRequestViewerMask();
  if (!mask || !result) return result;
  let out: T = result;
  if (result.structuredContent !== undefined) {
    const masked = await maskAnswer(result.structuredContent, mask);
    if (masked !== result.structuredContent)
      out = { ...out, structuredContent: masked };
  }
  if (Array.isArray(result.content)) {
    const names = hiddenFieldNames(mask.any, null);
    let changed = false;
    const content = await Promise.all(
      result.content.map(async (part: unknown) => {
        const p = part as { type?: string; text?: unknown };
        // A tool's text part, or a resource's contents (no `type`).
        if (
          (p?.type !== undefined && p.type !== "text") ||
          typeof p?.text !== "string"
        )
          return part;
        let parsed: unknown;
        try {
          parsed = JSON.parse(p.text);
        } catch {
          const kept = maskProse(p.text, names);
          if (kept === p.text) return part;
          changed = true;
          return { ...p, text: kept };
        }
        const masked = await maskAnswer(parsed, mask);
        if (masked === parsed) return part;
        changed = true;
        return { ...p, text: JSON.stringify(masked) };
      })
    );
    if (changed) out = { ...out, content };
  }
  return out;
}

/**
 * Mask an MCP resource read: every `text` content that is JSON, as a tool's
 * text part (`maskToolResult`).
 */
export async function maskResourceResult<T extends { contents?: unknown }>(
  result: T
): Promise<T> {
  if (!getRequestViewerMask() || !Array.isArray(result?.contents))
    return result;
  const { content } = await maskToolResult({ content: result.contents });
  return content === result.contents
    ? result
    : { ...result, contents: content };
}

/**
 * Text without its `field: value` mentions of a hidden field (`value: 5000`,
 * `value: <mark>5000</mark>`): a search highlight, the indexed properties
 * text (`key: value · key: value`), an excerpt. Fails closed: the name is
 * matched whatever kind wrote it.
 */
export function maskFieldMentions(
  text: string,
  names: ReadonlySet<string>
): string {
  if (names.size === 0 || !text) return text;
  const named = [...names].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const mention = new RegExp(
    `(^|[\\s·;,(|"'*_])(?:<mark>)?(?:${named.join("|")})(?:</mark>)?["']?\\s*[:=][^·;,|\\n)]*`,
    "gi"
  );
  return text.replace(mention, "$1");
}

/** Every string below a text key, through `maskFieldMentions`. */
function maskTextDeep(
  v: unknown,
  names: ReadonlySet<string>,
  depth: number
): unknown {
  if (typeof v === "string") return maskFieldMentions(v, names);
  if (depth > MAX_DEPTH || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((item) => {
      const next = maskTextDeep(item, names, depth + 1);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : v;
  }
  if (!isPlainObject(v)) return v;
  let out: Node | null = null;
  for (const [k, child] of Object.entries(v)) {
    const next = maskTextDeep(child, names, depth + 1);
    if (next !== child) (out ??= { ...v })[k] = next;
  }
  return out ?? v;
}

/** Prose without the lines that name a hidden field (`value:`, `**value**`). */
export function maskProse(text: string, names: ReadonlySet<string>): string {
  if (names.size === 0) return text;
  const named = [...names].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const line = new RegExp(
    `(^|[\\s*_\`"'|-])(${named.join("|")})\\b\\W*[:=]`,
    "i"
  );
  const lines = text.split("\n");
  const kept = lines.filter((l) => !line.test(l));
  return kept.length === lines.length ? text : kept.join("\n");
}
