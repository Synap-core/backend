/**
 * Personalities, slice 1 (design 880e6ec7 §3-4, decision 5c657b30): a stored
 * way Synap AI works, worn on one chat turn. The ONE service every door uses:
 * the tRPC `personalities.*` router, the Hub `GET /personalities` door and
 * the three chat-turn paths (`channels.sendMessage`,
 * `/api/chat/stream`, the shared `…/chat/stream` handler).
 *
 * WHO SEES WHICH: a `pod` row is every person's; a `person` row is its
 * owner's only (`personalityVisibleWhere`, access/personality-visibility.ts:
 * the access registry rule and the turn resolver both read it). Archived rows are never
 * listed and never worn.
 *
 * WHICH ONE A TURN WEARS (`resolveTurnPersonality`): the turn's pick › the
 * channel's (`channels.agent_config.personality`) › the space's
 * (`workspaces.settings.agentPersonality`, the default the send path already
 * reads) › the DEFAULT of the agent the turn acts as (0506: every chat turn
 * acts as the person's ONE personal AI, decision 6b45c6c3; its default is its
 * `users.agent_role`) › none. A slug both the person and the pod hold resolves to the
 * person's own. An unknown or archived PICK is refused with a plain sentence
 * (the caller answers 400); a channel or space value that names no stored
 * personality is NOT an error: it may be free text the IS still renders
 * through its legacy catalog for one release, so the turn wears none here.
 *
 * WRITES are a prompt surface: a person writes directly on the Kratos-session
 * doors (`routers/personalities.ts`); an agent only PROPOSES
 * (`propose-personality.ts`, decision 689e87e9), and a person's approval
 * replays the same write (`routers/proposals/executors/personality.ts`).
 * This file is the ONE writer of the table (tripwire
 * `personality-writes-person-only`). Who may write which: a person their own;
 * a pod admin the pod-wide ones.
 *
 * ONE OBJECT (0506): agent duties merged in. A duty is a pod-wide personality
 * (same slug, its `writeMode` and `worker` kept); the duty doors
 * (`services/agent-duties.ts`) read and add personalities through this file
 * (`wearablePersonalityRows`, `insertPodPersonality`). An agent's default is
 * `users.agent_role`, what it can also be `agent_personalities`
 * (`agent-personalities.ts`). A personality NEVER grants access.
 */

import { z } from "zod";
import {
  and,
  db,
  eq,
  findPersonalAgentUserId,
  inArray,
  isNull,
  asc,
} from "@synap/database";
import {
  channels,
  personalities,
  users,
  workspaces,
  PERSONALITY_CONTEXT_KINDS,
  PERSONALITY_MODEL_TIERS,
  PERSONALITY_WRITE_MODES,
  type PersonalityRow,
  type PersonalityWriteMode,
} from "@synap/database/schema";
import { scopedDb, type AccessContext } from "../../access/index.js";
import { personalityVisibleWhere } from "../../access/personality-visibility.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import type { TurnPersonalityBody } from "@synap/intelligence-client";
import { stableStringify } from "../../utils/stable-stringify.js";

/** Bounds, mirrored by the IS's own schema (`stored-personality.ts`). */
export const PERSONALITY_MAX_LIST = 20;
export const PERSONALITY_MAX_INSTRUCTIONS = 20_000;

export const PersonalitySlugSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,62}$/,
    "A personality slug is lowercase letters, digits and dashes, at most 63."
  );

const ContextRefSchema = z.object({
  kind: z.enum(PERSONALITY_CONTEXT_KINDS),
  id: z.string().uuid(),
});

/**
 * What a write carries: the door's input, parsed once; the payload a later
 * proposal would store and replay (never a second hand-kept projection).
 */
export const PersonalityUpsertInputSchema = z.object({
  slug: PersonalitySlugSchema,
  name: z.string().trim().min(1).max(200),
  icon: z.string().trim().min(1).max(40).nullable().optional(),
  description: z.string().trim().max(300).nullable().optional(),
  instructions: z.string().max(PERSONALITY_MAX_INSTRUCTIONS).default(""),
  skills: z
    .array(z.string().trim().min(1).max(200))
    .max(PERSONALITY_MAX_LIST)
    .default([]),
  contextRefs: z.array(ContextRefSchema).max(PERSONALITY_MAX_LIST).default([]),
  toolEmphasis: z
    .array(z.string().trim().min(1).max(200))
    .max(PERSONALITY_MAX_LIST)
    .default([]),
  modelTier: z.enum(PERSONALITY_MODEL_TIERS).nullable().default(null),
  /**
   * The write mode it suggests when its agent is approved (a duty's, 0506).
   * Left out: kept as it is (null on a new row). Never a grant.
   */
  writeMode: z.enum(PERSONALITY_WRITE_MODES).nullable().optional(),
  /** Meant to run headless (a duty's, 0506). Left out: kept as it is. */
  worker: z.boolean().optional(),
  /** `person` (yours) unless said; `pod` needs a pod admin. */
  scope: z.enum(["person", "pod"]).default("person"),
});
export type PersonalityUpsertInput = z.input<
  typeof PersonalityUpsertInputSchema
>;

/** The write payload: the parsed input plus whose row it is. */
export const PersonalityWritePayloadSchema =
  PersonalityUpsertInputSchema.extend({
    /** The `person` row's owner; null for `pod`. */
    ownerUserId: z.string().min(1).nullable(),
  });
export type PersonalityWritePayload = z.infer<
  typeof PersonalityWritePayloadSchema
>;

export const PersonalityArchivePayloadSchema = z.object({
  slug: PersonalitySlugSchema,
  scope: z.enum(["person", "pod"]),
  ownerUserId: z.string().min(1).nullable(),
});
export type PersonalityArchivePayload = z.infer<
  typeof PersonalityArchivePayloadSchema
>;

/** What a reader gets (the tRPC list and the Hub door, one shape). */
export interface PersonalityView {
  id: string;
  slug: string;
  name: string;
  icon: string | null;
  description: string | null;
  instructions: string;
  skills: string[];
  contextRefs: { kind: string; id: string }[];
  toolEmphasis: string[];
  modelTier: string | null;
  /** The write mode it suggests when its agent is approved; null = none. Never a grant. */
  writeMode: PersonalityWriteMode | null;
  /** Meant to run headless, as a worker. */
  worker: boolean;
  scope: "pod" | "person";
  /** True when the reader may edit it (their own, or a pod admin on a pod row). */
  mine: boolean;
  origin: string;
  archived: boolean;
  updatedAt: string;
}

/**
 * What the pod sends on the IS turn body as `personality`, next to
 * `agentOverrides` (the IS mirrors it: `StoredPersonalitySchema`). One shape,
 * the IS client's (`buildChatRequestBody` forwards it).
 */
export type TurnPersonality = TurnPersonalityBody;

export function toPersonalityView(
  row: PersonalityRow,
  readerId: string,
  readerIsAdmin: boolean
): PersonalityView {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    icon: row.icon,
    description: row.description,
    instructions: row.instructions,
    skills: row.skills,
    contextRefs: row.contextRefs,
    toolEmphasis: row.toolEmphasis,
    modelTier: row.modelTier ?? null,
    writeMode: row.writeMode ?? null,
    worker: row.worker === true,
    scope: row.scope,
    mine: row.scope === "person" ? row.ownerUserId === readerId : readerIsAdmin,
    origin: row.origin,
    archived: row.archivedAt !== null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toTurnPersonality(row: PersonalityRow): TurnPersonality {
  return {
    slug: row.slug,
    name: row.name,
    instructions: row.instructions,
    skills: row.skills,
    contextRefs: row.contextRefs,
    toolEmphasis: row.toolEmphasis,
    modelTier: row.modelTier ?? null,
  };
}

/**
 * Of several rows sharing a slug, the reader's own beats the pod-wide one;
 * then by name. One row per slug.
 */
export function oneRowPerSlug(rows: PersonalityRow[]): PersonalityRow[] {
  const bySlug = new Map<string, PersonalityRow>();
  for (const row of rows) {
    const held = bySlug.get(row.slug);
    if (!held || (held.scope === "pod" && row.scope === "person"))
      bySlug.set(row.slug, row);
  }
  return [...bySlug.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug)
  );
}

/**
 * The personalities the reader may wear, through the access layer (the
 * registry rule on `personalities`): pod-wide rows and their own, one per
 * slug (theirs first), archived ones only when asked.
 */
export async function listPersonalities(
  access: AccessContext,
  opts: { includeArchived?: boolean } = {}
): Promise<PersonalityView[]> {
  const [rows, admin] = await Promise.all([
    scopedDb(access).findMany<PersonalityRow>(personalities, {
      ...(opts.includeArchived
        ? {}
        : { where: isNull(personalities.archivedAt) }),
      orderBy: [asc(personalities.name), asc(personalities.slug)],
    }),
    isPodAdmin(access.userId),
  ]);
  return oneRowPerSlug(rows).map((r) =>
    toPersonalityView(r, access.userId, admin)
  );
}

/** One personality by slug, as the reader resolves it; null when none. */
export async function getPersonality(
  access: AccessContext,
  slug: string
): Promise<PersonalityView | null> {
  const [rows, admin] = await Promise.all([
    scopedDb(access).findMany<PersonalityRow>(personalities, {
      where: eq(personalities.slug, slug),
    }),
    isPodAdmin(access.userId),
  ]);
  const row = oneRowPerSlug(rows)[0];
  return row ? toPersonalityView(row, access.userId, admin) : null;
}

/**
 * The live (not archived) row `userId` resolves `slug` to: their own first,
 * else the pod-wide one. Read with the PERSON's floor (`personalityVisibleWhere`),
 * never an app grant's: the turn wears what its person can wear, and the IS
 * turn itself stays bounded by the grant.
 */
export async function liveRowFor(
  userId: string,
  slug: string
): Promise<PersonalityRow | null> {
  const rows = await db
    .select()
    .from(personalities)
    .where(
      and(
        eq(personalities.slug, slug),
        isNull(personalities.archivedAt),
        personalityVisibleWhere(userId)
      )
    );
  return oneRowPerSlug(rows)[0] ?? null;
}

/**
 * The live personalities `userId` can wear (pod-wide and their own), one per
 * slug, theirs first; only `slugs` when given. Read with the PERSON's floor
 * (`personalityVisibleWhere`): the duty doors (`agent-duties.ts`) and an
 * agent's personalities (`agent-personalities.ts`, read for the agent's
 * person) use it. `userId` null = the pod-wide ones only.
 */
export async function wearablePersonalityRows(
  userId: string | null,
  opts: { slugs?: readonly string[]; executor?: Pick<typeof db, "select"> } = {}
): Promise<PersonalityRow[]> {
  if (opts.slugs && opts.slugs.length === 0) return [];
  const executor = opts.executor ?? db;
  const rows = await executor
    .select()
    .from(personalities)
    .where(
      and(
        isNull(personalities.archivedAt),
        userId
          ? personalityVisibleWhere(userId)
          : eq(personalities.scope, "pod"),
        opts.slugs ? inArray(personalities.slug, [...opts.slugs]) : undefined
      )
    );
  return oneRowPerSlug(rows);
}

export type TurnPersonalityResolution =
  | {
      ok: true;
      personality: TurnPersonality | null;
      /**
       * The slug the channel or the space SET that the person can no longer
       * wear (archived, or not theirs). The turn wears none, and a caller that
       * reports what is missing says so: it is not "no personality chosen".
       */
      missing?: string;
    }
  | { ok: false; error: string };

/**
 * The refusal sentence for a pick that names nothing the person can wear.
 * `pickFrom` names where the caller finds one it can (default: the Hub list).
 */
export function unknownPersonalitySentence(
  slug: string,
  pickFrom = "Pick one from GET /api/hub/personalities."
): string {
  return `No personality "${slug}" is available to you (it does not exist or was archived). ${pickFrom}`;
}

/**
 * THE resolution of the personality a chat turn wears: the turn's pick ›
 * the channel's › the space's › the default of the person's Synap AI (the
 * agent every chat turn acts as) › none. Only a PICK can be refused. A failed
 * read throws (the caller decides; never read as "no personality").
 *
 * The agent's default applies only when neither the channel nor the space
 * SETS a value: a channel's free text (the IS's legacy catalog) is never
 * overridden by it.
 *
 * The channel's and the space's values are read here from `channelId` /
 * `workspaceId`, unless the caller already holds them and passes the first
 * one SET as `inheritedSlug` (the send path, which reads both for the IS's
 * legacy `agentConfig`): then no second read.
 */
export async function resolveTurnPersonality(opts: {
  userId: string;
  /** The turn's `personality` field. */
  pick?: string | null;
  channelId?: string | null;
  workspaceId?: string | null;
  /** The channel's value, else the space's, as the caller already read them. */
  inheritedSlug?: string | null;
}): Promise<TurnPersonalityResolution> {
  const { userId } = opts;
  const pick = opts.pick?.trim();
  if (pick) {
    const row = PersonalitySlugSchema.safeParse(pick).success
      ? await liveRowFor(userId, pick)
      : null;
    if (!row) return { ok: false, error: unknownPersonalitySentence(pick) };
    return { ok: true, personality: toTurnPersonality(row) };
  }

  const inherited =
    opts.inheritedSlug !== undefined
      ? opts.inheritedSlug?.trim() || null
      : await readInheritedSlug(opts);
  // A value that names no stored personality (free text the IS still renders
  // through its legacy catalog) resolves to none here, never to an error.
  if (!inherited)
    return { ok: true, personality: await agentDefaultFor(userId) };
  if (!PersonalitySlugSchema.safeParse(inherited).success)
    return { ok: true, personality: null };
  const row = await liveRowFor(userId, inherited);
  if (row) return { ok: true, personality: toTurnPersonality(row) };
  // One word of free text looks like a slug: missing only when a personality
  // of that slug exists (or did, archived).
  const [stored] = await db
    .select({ id: personalities.id })
    .from(personalities)
    .where(eq(personalities.slug, inherited))
    .limit(1);
  return {
    ok: true,
    personality: null,
    ...(stored ? { missing: inherited } : {}),
  };
}

/**
 * The default personality of the agent a chat turn acts as: the person's ONE
 * personal AI (decision 6b45c6c3; "Your AI" on the agent page), whose default
 * is its `users.agent_role` (0506). Read only: a person with no personal AI
 * yet, no default, or a default they can no longer wear (archived) wears none.
 */
async function agentDefaultFor(
  userId: string
): Promise<TurnPersonality | null> {
  const agentId = await findPersonalAgentUserId(db, userId);
  return agentId ? agentDefaultPersonality(agentId, userId) : null;
}

/**
 * ONE agent's default personality: its `users.agent_role`, resolved for its
 * person (`liveRowFor`). Read only: no default, or one the person can no
 * longer wear (archived), is none. The person's Synap AI wears it in chat
 * (`agentDefaultFor`); an agent that connects from outside wears it outside a
 * hand-off (the standing read, `services/knowhow/standing-for-agent.ts`).
 */
export async function agentDefaultPersonality(
  agentUserId: string,
  personUserId: string
): Promise<TurnPersonality | null> {
  const [agent] = await db
    .select({ role: users.agentRole })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  const slug = agent?.role?.trim();
  if (!slug || !PersonalitySlugSchema.safeParse(slug).success) return null;
  const row = await liveRowFor(personUserId, slug);
  return row ? toTurnPersonality(row) : null;
}

/**
 * The first value SET of the channel's `agent_config.personality` and the
 * space's `settings.agentPersonality` (a channel's free text is not overridden
 * by the space's stored one). Independent reads, run together.
 */
async function readInheritedSlug(opts: {
  channelId?: string | null;
  workspaceId?: string | null;
}): Promise<string | null> {
  const [channelRows, wsRows] = await Promise.all([
    opts.channelId
      ? db
          .select({ agentConfig: channels.agentConfig })
          .from(channels)
          .where(eq(channels.id, opts.channelId))
          .limit(1)
      : Promise.resolve([]),
    opts.workspaceId
      ? db
          .select({ settings: workspaces.settings })
          .from(workspaces)
          .where(eq(workspaces.id, opts.workspaceId))
          .limit(1)
      : Promise.resolve([]),
  ]);
  const text = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : null;
  return (
    text(
      (channelRows[0]?.agentConfig as { personality?: unknown } | null)
        ?.personality
    ) ??
    text(
      (wsRows[0]?.settings as { agentPersonality?: unknown } | null)
        ?.agentPersonality
    )
  );
}

/**
 * The resolution for an HTTP chat door (`/api/chat/stream`, the shared
 * `…/chat/stream` handler): a refused pick is a 400 with the plain sentence; a
 * failed read is a 503 (the turn is refused, never run without it).
 */
export async function resolveTurnPersonalityForDoor(
  opts: Parameters<typeof resolveTurnPersonality>[0],
  onError: (err: unknown) => void
): Promise<
  | { ok: true; personality: TurnPersonality | null }
  | { ok: false; status: 400 | 503; error: string }
> {
  try {
    const resolved = await resolveTurnPersonality(opts);
    return resolved.ok
      ? resolved
      : { ok: false, status: 400, error: resolved.error };
  } catch (err) {
    onError(err);
    return {
      ok: false,
      status: 503,
      error: "Could not read the personality for this turn",
    };
  }
}

// ── Writes ──────────────────────────────────────────────────────────────────

/**
 * The row a write targets, archived or not; null when none yet. Also read by
 * an agent's proposal door and its approval (`propose-personality.ts`,
 * `executors/personality.ts`).
 */
export async function targetRow(target: {
  slug: string;
  scope: "pod" | "person";
  ownerUserId: string | null;
}): Promise<PersonalityRow | null> {
  const [row] = await db
    .select()
    .from(personalities)
    .where(
      and(
        eq(personalities.slug, target.slug),
        eq(personalities.scope, target.scope),
        target.scope === "pod"
          ? isNull(personalities.ownerUserId)
          : eq(personalities.ownerUserId, target.ownerUserId ?? "")
      )
    )
    .limit(1);
  return row ?? null;
}

export class PersonalityWriteRefused extends Error {
  constructor(
    message: string,
    readonly code: "FORBIDDEN" | "NOT_FOUND" | "CONFLICT"
  ) {
    super(message);
  }
}

/**
 * Who may write a personality of this scope: a person their own, a pod admin
 * a pod-wide one. Refuses with the sentence the door shows. `ownerUserId`, when
 * given, is the `person` row's owner: anyone else is refused (an approval of an
 * agent's proposal is its person's, never another person's or the agent's).
 */
export async function assertMayWritePersonality(
  userId: string,
  scope: "pod" | "person",
  ownerUserId?: string | null
): Promise<void> {
  if (scope === "pod" && !(await isPodAdmin(userId)))
    throw new PersonalityWriteRefused(
      "Only a pod admin can change a personality every person on the pod wears.",
      "FORBIDDEN"
    );
  if (scope === "person" && ownerUserId !== undefined && ownerUserId !== userId)
    throw new PersonalityWriteRefused(
      "Only its owner changes a personal personality.",
      "FORBIDDEN"
    );
}

/** The gate payload for an upsert by `userId`, and whether it creates. */
export async function planPersonalityUpsert(
  userId: string,
  input: PersonalityUpsertInput
): Promise<{ payload: PersonalityWritePayload; creates: boolean }> {
  const parsed = PersonalityUpsertInputSchema.parse(input);
  await assertMayWritePersonality(userId, parsed.scope);
  const payload: PersonalityWritePayload = {
    ...parsed,
    ownerUserId: parsed.scope === "person" ? userId : null,
  };
  return { payload, creates: (await targetRow(payload)) === null };
}

/** The content columns a write sets, as they are stored. */
function writtenColumns(p: PersonalityWritePayload) {
  return {
    name: p.name,
    icon: p.icon ?? null,
    description: p.description ?? null,
    instructions: p.instructions,
    skills: [...new Set(p.skills)],
    contextRefs: p.contextRefs,
    toolEmphasis: [...new Set(p.toolEmphasis)],
    modelTier: p.modelTier,
    // A duty's fields (0506): only when the write names them, so an edit
    // from a form that does not show them never clears them.
    ...(p.writeMode !== undefined ? { writeMode: p.writeMode } : {}),
    ...(p.worker !== undefined ? { worker: p.worker } : {}),
  };
}

/** A live row that already reads as this write would leave it. */
export function personalityAlreadyWritten(
  row: PersonalityRow,
  payload: PersonalityWritePayload
): boolean {
  if (row.archivedAt) return false;
  const columns = writtenColumns(PersonalityWritePayloadSchema.parse(payload));
  return Object.entries(columns).every(
    ([field, value]) =>
      stableStringify(row[field as keyof typeof columns] ?? null) ===
      stableStringify(value)
  );
}

/**
 * Apply an upsert (the person's door). An
 * archived row of that slug comes back to life with the new fields.
 */
export async function applyPersonalityUpsert(
  payload: PersonalityWritePayload,
  actorUserId: string
): Promise<PersonalityRow> {
  const p = PersonalityWritePayloadSchema.parse(payload);
  const fields = {
    ...writtenColumns(p),
    updatedByUserId: actorUserId,
    archivedAt: null,
    updatedAt: new Date(),
  };
  const existing = await targetRow(p);
  if (existing) {
    const [row] = await db
      .update(personalities)
      .set(fields)
      .where(eq(personalities.id, existing.id))
      .returning();
    return row!;
  }
  const [row] = await db
    .insert(personalities)
    .values({
      ...fields,
      slug: p.slug,
      scope: p.scope,
      ownerUserId: p.ownerUserId,
      origin: "person",
    })
    .returning();
  return row!;
}

/** The gate payload for archiving `slug` of `scope` by `userId`. */
export async function planPersonalityArchive(
  userId: string,
  input: { slug: string; scope: "pod" | "person" }
): Promise<PersonalityArchivePayload> {
  const slug = PersonalitySlugSchema.parse(input.slug);
  await assertMayWritePersonality(userId, input.scope);
  const payload: PersonalityArchivePayload = {
    slug,
    scope: input.scope,
    ownerUserId: input.scope === "person" ? userId : null,
  };
  const row = await targetRow(payload);
  if (!row || row.archivedAt)
    throw new PersonalityWriteRefused(
      `No live personality "${slug}" to archive.`,
      "NOT_FOUND"
    );
  return payload;
}

/** Archive (the person's door). Idempotent. */
export async function applyPersonalityArchive(
  payload: PersonalityArchivePayload,
  actorUserId: string
): Promise<void> {
  const p = PersonalityArchivePayloadSchema.parse(payload);
  const row = await targetRow(p);
  if (!row || row.archivedAt) return;
  await db
    .update(personalities)
    .set({
      archivedAt: new Date(),
      updatedByUserId: actorUserId,
      updatedAt: new Date(),
    })
    .where(eq(personalities.id, row.id));
}

/**
 * Add a POD-WIDE personality that does not exist yet (0506: a duty a person
 * adds, signed in, or an agent's `agentDuty/create` proposal its person
 * approved; `services/agent-duties.ts` is its one caller, tripwire
 * `personality-writes-person-only`). Never overwrites: a slug a pod-wide row
 * already holds, live or archived, answers null.
 */
export async function insertPodPersonality(input: {
  slug: string;
  name: string;
  description: string | null;
  skills: readonly string[];
  writeMode: PersonalityWriteMode | null;
  worker: boolean;
  actorUserId: string;
  metadata: Record<string, unknown>;
}): Promise<PersonalityRow | null> {
  const slug = PersonalitySlugSchema.parse(input.slug);
  const [row] = await db
    .insert(personalities)
    .values({
      slug,
      name: input.name,
      description: input.description,
      skills: [...new Set(input.skills)],
      writeMode: input.writeMode,
      worker: input.worker,
      scope: "pod",
      ownerUserId: null,
      origin: "person",
      updatedByUserId: input.actorUserId,
      metadata: input.metadata,
    })
    // Any conflict: the pod-wide slug index is partial, so no target is named.
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

// ── Personalities a marketplace template brings ─────────────────────────────

/**
 * One personality a package carries: the fields of a person's own write that
 * travel between pods (`PackagePersonality`, @synap/database), parsed by the
 * SAME schema a person's write is (its bounds, its slug rule, its defaults).
 */
const PackagePersonalitySchema = PersonalityUpsertInputSchema.pick({
  slug: true,
  name: true,
  instructions: true,
  skills: true,
});
export type PackagePersonalityEntry = z.infer<typeof PackagePersonalitySchema>;

/**
 * THE parser of a package's `personalities[]` (carried untrusted on every
 * door). A malformed entry is counted, never thrown; a slug named twice keeps
 * its first entry.
 */
export function readPackagePersonalities(raw: unknown): {
  entries: PackagePersonalityEntry[];
  malformed: number;
} {
  const entries: PackagePersonalityEntry[] = [];
  let malformed = 0;
  if (!Array.isArray(raw)) return { entries, malformed };
  const seen = new Set<string>();
  for (const item of raw) {
    const parsed = PackagePersonalitySchema.safeParse(item);
    if (!parsed.success) {
      malformed++;
      continue;
    }
    if (seen.has(parsed.data.slug)) continue;
    seen.add(parsed.data.slug);
    entries.push({ ...parsed.data, skills: [...new Set(parsed.data.skills)] });
  }
  return { entries, malformed };
}

/** Why a personality a package brings was not added. */
export type PackagePersonalitySkip =
  /** A personality of that slug is on the pod: a person's, a pod-wide one, or an archived one. */
  | "taken"
  /** This package added it on an earlier install: left as it is. */
  | "already-here"
  /** The approved card did not show these words (the catalog changed since, or it was filed before cards showed them). */
  | "not-shown"
  /** No person clicked or approved this install (a key, an agent, a dependency). */
  | "no-person"
  /** The installer is not a pod admin. */
  | "not-pod-admin";

export interface PackagePersonalitiesResult {
  added: { slug: string; name: string }[];
  skipped: { slug: string; name: string; reason: PackagePersonalitySkip }[];
  /** Entries that did not parse (left out). */
  malformed?: number;
}

const sameWords = (a: PackagePersonalityEntry, b: PackagePersonalityEntry) =>
  a.slug === b.slug &&
  a.name === b.name &&
  a.instructions === b.instructions &&
  JSON.stringify(a.skills) === JSON.stringify(b.skills);

/**
 * What a package's personalities come to when nothing may be written: every
 * one skipped for `reason`. Writes nothing.
 */
export function packagePersonalitiesNotWritten(
  raw: unknown,
  reason: PackagePersonalitySkip
): PackagePersonalitiesResult {
  const { entries, malformed } = readPackagePersonalities(raw);
  return {
    added: [],
    skipped: entries.map((p) => ({ slug: p.slug, name: p.name, reason })),
    ...(malformed > 0 ? { malformed } : {}),
  };
}

/**
 * Add the personalities a MARKETPLACE TEMPLATE brings, pod-wide, origin
 * `package` (founder, 26 Dec 2026, option A: "The install approval covers it.
 * One card showing each personality's full words. Marketplace templates only,
 * pod-wide. An API key install never writes one."). Its ONE caller is the
 * template install of `services/capabilities/marketplace-install.ts`, and only
 * when a person clicked Install or approved the request (tripwire
 * `personality-writes-person-only`).
 *
 * NEVER revives, overwrites or wins over a personality the pod already holds:
 * a slug any row carries (a person's own, a pod-wide one, an archived one)
 * is skipped and reported. `shown`, on an approval, is what the request card
 * showed: only a personality with exactly those words is added.
 */
export async function installPackagePersonalities(input: {
  personalities: unknown;
  packageSlug: string;
  packageVersion: string | null;
  actorUserId: string;
  /** The words the approved card showed; absent = the person's own click. */
  shown?: unknown;
}): Promise<PackagePersonalitiesResult> {
  const { entries, malformed } = readPackagePersonalities(input.personalities);
  const result: PackagePersonalitiesResult = {
    added: [],
    skipped: [],
    ...(malformed > 0 ? { malformed } : {}),
  };
  if (entries.length === 0) return result;
  if (!(await isPodAdmin(input.actorUserId)))
    return {
      ...result,
      skipped: entries.map((p) => ({
        slug: p.slug,
        name: p.name,
        reason: "not-pod-admin",
      })),
    };
  const shown =
    input.shown === undefined
      ? null
      : readPackagePersonalities(input.shown).entries;
  for (const p of entries) {
    const skip = (reason: PackagePersonalitySkip) =>
      result.skipped.push({ slug: p.slug, name: p.name, reason });
    if (shown && !shown.some((s) => sameWords(s, p))) {
      skip("not-shown");
      continue;
    }
    // Any row of the slug, whoever's, archived or not: the slug is taken.
    const [held] = await db
      .select({
        scope: personalities.scope,
        origin: personalities.origin,
        metadata: personalities.metadata,
      })
      .from(personalities)
      .where(eq(personalities.slug, p.slug))
      .limit(1);
    if (held) {
      const from = (held.metadata as { package?: { slug?: unknown } }).package
        ?.slug;
      skip(
        held.scope === "pod" &&
          held.origin === "package" &&
          from === input.packageSlug
          ? "already-here"
          : "taken"
      );
      continue;
    }
    const [row] = await db
      .insert(personalities)
      .values({
        slug: p.slug,
        name: p.name,
        instructions: p.instructions,
        skills: p.skills,
        scope: "pod",
        ownerUserId: null,
        origin: "package",
        updatedByUserId: input.actorUserId,
        metadata: {
          package: { slug: input.packageSlug, version: input.packageVersion },
        },
      })
      // A pod-wide row of the slug written meanwhile: never overwritten.
      .onConflictDoNothing()
      .returning({ slug: personalities.slug });
    if (row) result.added.push({ slug: p.slug, name: p.name });
    else skip("taken");
  }
  return result;
}
