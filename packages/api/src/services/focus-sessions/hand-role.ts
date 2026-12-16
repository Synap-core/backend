/**
 * THE ROLE A HAND-OFF NAMES (founder, 15 Dec 2026): the role travels with the
 * hand-off, not with the agent's identity. Handing a session to an agent may
 * name the role it wears for THAT work: a personality slug its person can
 * wear (pod-wide, or their own; lead default of the orchestration round: any
 * role the owner can wear, not only the ones the agent already holds).
 *
 * Stored per session and agent in `focus_sessions.metadata.handedRole`
 * (`SESSION_HANDED_ROLE_KEY`, server-owned), in the same write that marks the
 * agent handed (`markHandedAtSql`, `handedRolePatch` at birth). Served on
 * orient's `handedToYou` and on `synap_get_session`'s roster: each item names
 * its role (`{slug, label}`) and the section carries each role's words ONCE
 * (`roles`, keyed by slug; {@link readHandedRoles}).
 *
 * Every door that hands work asks {@link resolveHandRole} BEFORE it writes or
 * proposes, so a role nobody can wear is refused by name (`UNKNOWN_ROLE`),
 * never stored to dress a worker in nothing. A proposed hand carries it as
 * `handedRole: {slug, label}` (never `role`: a track proposal's `role` is the
 * participant's role). The approval asks again ({@link roleAtApproval}, ONE
 * rule for every executor): a role archived since is DROPPED and said on the
 * approval's `refusals`, the rest of the proposal applied.
 */
import { TRPCError } from "@trpc/server";
import { handedRoleOf } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  liveRowFor,
  PersonalitySlugSchema,
  unknownPersonalitySentence,
  wearablePersonalityRows,
} from "../personalities/personalities.js";

const logger = createLogger({ module: "focus-sessions/hand-role" });

/** The machine code of a refused role (`data.reasonCode` on tRPC). */
export const UNKNOWN_ROLE_CODE = "UNKNOWN_ROLE" as const;

/** The sentence for a role nobody can wear (`unknownPersonalitySentence`). */
export function unknownRoleSentence(slug: string): string {
  return `${unknownPersonalitySentence(
    slug,
    "See the agent's roles in synap_list_agents, or hand it without a role."
  )} (${UNKNOWN_ROLE_CODE})`;
}

/** A role a hand names, as a proposal carries it and a reviewer reads it. */
export interface HandedRole {
  slug: string;
  /** The personality's name. */
  label: string;
}

/**
 * The role a hand-off names, checked against what `ownerUserId` (the person
 * whose work it is) can wear (`liveRowFor`). Blank = no role named (`null`).
 */
export async function resolveHandRole(
  ownerUserId: string,
  role: string | null | undefined
): Promise<
  | { ok: true; role: HandedRole | null }
  | { ok: false; code: typeof UNKNOWN_ROLE_CODE; message: string }
> {
  const slug = role?.trim();
  if (!slug) return { ok: true, role: null };
  const row = PersonalitySlugSchema.safeParse(slug).success
    ? await liveRowFor(ownerUserId, slug)
    : null;
  return row
    ? { ok: true, role: { slug: row.slug, label: row.name } }
    : {
        ok: false,
        code: UNKNOWN_ROLE_CODE,
        message: unknownRoleSentence(slug),
      };
}

/** {@link resolveHandRole}, refused as a tRPC BAD_REQUEST carrying `UNKNOWN_ROLE`. */
export async function assertHandRole(
  ownerUserId: string,
  role: string | null | undefined
): Promise<HandedRole | null> {
  const r = await resolveHandRole(ownerUserId, role);
  if (r.ok) return r.role;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: r.message,
    cause: { reasonCode: r.code },
  });
}

/** The sentence for a role named with nobody handed the work. */
export const ROLE_WITHOUT_HAND_SENTENCE =
  "role is the role a HANDED agent wears for this work: name the agent too (agentIds, handToAgentId or addAgentId), or leave role out.";

/** The slug a proposal's `handedRole` names; null when it names none. */
export function proposedHandedRoleSlug(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const role = (data as Record<string, unknown>).handedRole;
  if (!role || typeof role !== "object") return null;
  const slug = (role as Record<string, unknown>).slug;
  return typeof slug === "string" && slug.trim() ? slug.trim() : null;
}

/**
 * THE APPROVAL RULE for a proposed hand's role, the same in every executor:
 * re-checked against what `ownerUserId` can wear NOW; one archived since is
 * DROPPED (null) and said on `refusals`, never a refusal of the whole
 * proposal (the agent is still handed, the rest of the patch applied).
 */
export async function roleAtApproval(
  ownerUserId: string,
  data: unknown,
  refusals: string[]
): Promise<string | null> {
  const slug = proposedHandedRoleSlug(data);
  if (!slug) return null;
  const r = await resolveHandRole(ownerUserId, slug);
  if (r.ok) return r.role?.slug ?? null;
  refusals.push(
    `The agent was handed the work without its role "${slug}": ${r.message}`
  );
  return null;
}

/**
 * A role as an item names it: `{slug, label}`, its words in the section's
 * `roles` map. `status: "unavailable"` = the roles were NOT read (the item
 * still names its slug), never "no role".
 */
export type HandedRoleRef =
  HandedRole | { slug: string; status: "unavailable" };

/** What a role asks of the agent that wears it, served ONCE per slug. */
export interface HandedRoleWords {
  /** The instructions it wears; null when the role is no longer wearable. */
  instructions: string | null;
  /** Skills it loads, by slug. */
  skills: string[];
  /**
   * False when the person can no longer wear it (archived or deleted since
   * the hand): the slug stays, the agent works without its instructions.
   */
  available: boolean;
}

/**
 * The roles in `slugs` as `ownerUserId` resolves them, ONE read for all
 * (their own first, else the pod-wide one): each slug's reference (`refs`)
 * and each role's words once (`roles`). A slug they can no longer wear reads
 * `available: false`, never dropped. A failed read degrades each reference to
 * `status: "unavailable"` with no words, never the reader's whole section.
 */
export async function readHandedRoles(
  ownerUserId: string,
  slugs: readonly (string | null | undefined)[]
): Promise<{
  refs: Map<string, HandedRoleRef>;
  roles: Record<string, HandedRoleWords>;
}> {
  const wanted = [
    ...new Set(
      slugs.map((s) => s?.trim()).filter((s): s is string => Boolean(s))
    ),
  ];
  const refs = new Map<string, HandedRoleRef>();
  const roles: Record<string, HandedRoleWords> = {};
  if (wanted.length === 0) return { refs, roles };
  let rows: Awaited<ReturnType<typeof wearablePersonalityRows>>;
  try {
    rows = await wearablePersonalityRows(ownerUserId, { slugs: wanted });
  } catch (err) {
    logger.warn({ err }, "handed roles NOT read — unavailable");
    for (const slug of wanted) refs.set(slug, { slug, status: "unavailable" });
    return { refs, roles };
  }
  for (const row of rows) {
    refs.set(row.slug, { slug: row.slug, label: row.name });
    roles[row.slug] = {
      instructions: row.instructions,
      skills: row.skills ?? [],
      available: true,
    };
  }
  for (const slug of wanted) {
    if (refs.has(slug)) continue;
    refs.set(slug, { slug, label: slug });
    roles[slug] = { instructions: null, skills: [], available: false };
  }
  return { refs, roles };
}

/** One agent on a session's roster, with the role it was handed the work in. */
export interface SessionRosterEntry {
  agentId: string;
  /** Null when its hand named no role; its words are in the roster's `roles`. */
  role: HandedRoleRef | null;
}

/**
 * The session's roster as `synap_get_session` serves it: each agent on it,
 * in roster order, with the role it wears, and each role's words once
 * ({@link readHandedRoles}, one read), resolved for the session's OWN person
 * (`session.userId`: what THEY can wear, whoever reads).
 */
export async function readSessionRoster(session: {
  userId: string;
  agentIds?: string[] | null;
  metadata?: unknown;
}): Promise<{
  agents: SessionRosterEntry[];
  roles: Record<string, HandedRoleWords>;
}> {
  const agentIds = Array.isArray(session.agentIds) ? session.agentIds : [];
  const slugs = agentIds.map((id) => handedRoleOf(session.metadata, id));
  const { refs, roles } = await readHandedRoles(session.userId, slugs);
  return {
    agents: agentIds.map((agentId, i) => ({
      agentId,
      role: slugs[i] ? (refs.get(slugs[i]!) ?? null) : null,
    })),
    roles,
  };
}
