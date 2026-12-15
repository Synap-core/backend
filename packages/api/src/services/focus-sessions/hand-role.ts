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
 * orient's `handedToYou` and on `synap_get_session`'s roster, resolved to the
 * personality's name, instructions and skills ({@link readHandedRoleViews}).
 *
 * Every door that hands work asks {@link resolveHandRole} BEFORE it writes or
 * proposes, so a role nobody can wear is refused by name (`UNKNOWN_ROLE`),
 * never stored to dress a worker in nothing. The approval of a hand-off asks
 * it again: the role may have been archived since.
 */
import { TRPCError } from "@trpc/server";
import { handedRoleOf } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  PersonalitySlugSchema,
  wearablePersonalityRows,
} from "../personalities/personalities.js";

const logger = createLogger({ module: "focus-sessions/hand-role" });

/** The machine code of a refused role (`data.reasonCode` on tRPC). */
export const UNKNOWN_ROLE_CODE = "UNKNOWN_ROLE" as const;

/** A role, resolved for a reader: what the agent wears for this work. */
export interface HandedRoleView {
  slug: string;
  /** The personality's name. */
  label: string;
  /** The instructions the agent wears; null when the role is no longer wearable. */
  instructions: string | null;
  /** Skills it loads, by slug. */
  skills: string[];
  /**
   * False when the person can no longer wear it (archived or deleted since
   * the hand): the slug is kept, the agent works without its instructions.
   */
  available: boolean;
}

/** The sentence for a role nobody can wear. */
export function unknownRoleSentence(slug: string): string {
  return `No role "${slug}" is available for this hand-off (${UNKNOWN_ROLE_CODE}): it does not exist, was archived, or is not one the person can wear. Pick a personality from GET /api/hub/personalities, or hand it without a role.`;
}

/**
 * The role a hand-off names, checked against what `ownerUserId` (the person
 * whose work it is) can wear. `undefined`/blank = no role named (`slug: null`).
 */
export async function resolveHandRole(
  ownerUserId: string,
  role: string | null | undefined
): Promise<
  | { ok: true; slug: string | null }
  | { ok: false; code: typeof UNKNOWN_ROLE_CODE; message: string }
> {
  const slug = role?.trim();
  if (!slug) return { ok: true, slug: null };
  if (!PersonalitySlugSchema.safeParse(slug).success) {
    return {
      ok: false,
      code: UNKNOWN_ROLE_CODE,
      message: unknownRoleSentence(slug),
    };
  }
  const [row] = await wearablePersonalityRows(ownerUserId, { slugs: [slug] });
  return row
    ? { ok: true, slug: row.slug }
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
): Promise<string | null> {
  const r = await resolveHandRole(ownerUserId, role);
  if (r.ok) return r.slug;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: r.message,
    cause: { reasonCode: r.code },
  });
}

/** The sentence for a role named with nobody handed the work. */
export const ROLE_WITHOUT_HAND_SENTENCE =
  "role is the role a HANDED agent wears for this work: name the agent too (agentIds, handToAgentId or addAgentId), or leave role out.";

/**
 * The roles in `slugs` as `ownerUserId` resolves them, ONE read for all
 * (their own first, else the pod-wide one). A slug they can no longer wear
 * reads `available: false`, never dropped. A failed read throws: the caller
 * says the section is unavailable, never "no role".
 */
export async function readHandedRoleViews(
  ownerUserId: string,
  slugs: readonly (string | null | undefined)[]
): Promise<Map<string, HandedRoleView>> {
  const wanted = [
    ...new Set(
      slugs.map((s) => s?.trim()).filter((s): s is string => Boolean(s))
    ),
  ];
  const out = new Map<string, HandedRoleView>();
  if (wanted.length === 0) return out;
  const rows = await wearablePersonalityRows(ownerUserId, { slugs: wanted });
  for (const row of rows) {
    out.set(row.slug, {
      slug: row.slug,
      label: row.name,
      instructions: row.instructions,
      skills: row.skills ?? [],
      available: true,
    });
  }
  for (const slug of wanted) {
    if (!out.has(slug)) {
      out.set(slug, {
        slug,
        label: slug,
        instructions: null,
        skills: [],
        available: false,
      });
    }
  }
  return out;
}

/** One agent on a session's roster, with the role it was handed the work in. */
export interface SessionRosterEntry {
  agentId: string;
  /** Null when its hand named no role. */
  role: HandedRoleView | null;
}

/**
 * The session's roster as `synap_get_session` serves it: each agent on it,
 * in roster order, with the role it wears ({@link readHandedRoleViews}, one
 * read). A failed role read says the section is unavailable, never "no role".
 */
export async function readSessionRoster(
  session: { agentIds?: string[] | null; metadata?: unknown },
  ownerUserId: string
): Promise<SessionRosterEntry[] | { status: "unavailable" }> {
  const agentIds = Array.isArray(session.agentIds) ? session.agentIds : [];
  const slugs = agentIds.map((id) => handedRoleOf(session.metadata, id));
  try {
    const views = await readHandedRoleViews(ownerUserId, slugs);
    return agentIds.map((agentId, i) => ({
      agentId,
      role: slugs[i] ? (views.get(slugs[i]!) ?? null) : null,
    }));
  } catch (err) {
    logger.warn({ err }, "session roster: roles NOT read — unavailable");
    return { status: "unavailable" };
  }
}
