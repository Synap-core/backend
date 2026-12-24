/**
 * The lifecycle floor for a row BORN with a status (founder decision
 * 2026-10-11): an agent creating an entity, or attaching a role, directly in a
 * done/lost option — or in a human-only one — is governed like a MOVE from
 * `null` into it (`lifecycleMove`, rungs 2.075 / 2.85).
 *
 * TIGHTEN-ONLY: the returned classification is passed to the create/attach
 * gate ONLY when it would propose. A born row in an open/active/paused option
 * returns `undefined`, so rung 2.86 (execute) can never WIDEN a create that
 * the gate would otherwise have proposed.
 *
 * `born: true` tells the engine the row has no status before: the same
 * verdict, but a terminal one reads `BORN_FINAL` ("Starts as final"), not
 * `LIFECYCLE_TERMINAL` ("Closes it"): a decision captured as accepted closes
 * nothing (finding 6dada149).
 */
import {
  db,
  ProfileResolutionService,
  classifyStatusMove,
} from "@synap/database";

/** A born status's floor: a lifecycle move from no status, always `born`. */
export type InitialStatusFloor = {
  intoTerminal: boolean;
  humanOnly: boolean;
  born: true;
};

export async function initialStatusFloor(input: {
  profileId: string | null | undefined;
  workspaceId: string | null | undefined;
  /** The explicit status (facet attach), if given. */
  status?: unknown;
  properties?: Record<string, unknown> | null;
}): Promise<InitialStatusFloor | undefined> {
  if (!input.profileId) return undefined;
  const lifecycle = await new ProfileResolutionService(
    db
  ).getEffectiveLifecycle(input.profileId, input.workspaceId);
  if (!lifecycle) return undefined;
  const value = input.status ?? input.properties?.[lifecycle.propertySlug];
  if (typeof value !== "string") return undefined;
  const move = classifyStatusMove(lifecycle, value);
  return move && (move.intoTerminal || move.humanOnly)
    ? { intoTerminal: move.intoTerminal, humanOnly: move.humanOnly, born: true }
    : undefined;
}

/**
 * The floor for an entity CREATE: born with the caller's status, else the
 * kind's default (`defaultValues`). The ONE derivation the create door gates
 * on and every door that PREDICTS that gate reads (capture auto-apply), so the
 * two cannot answer differently for one write — they did: a decision captured
 * as `accepted` was judged "execute" by the capture pre-check and "a person
 * approves" by the create door it then ran (live 2026-10-18).
 */
export async function initialCreateStatusFloor(input: {
  profile: { id?: string | null; defaultValues?: unknown } | null | undefined;
  workspaceId: string | null | undefined;
  properties?: Record<string, unknown> | null;
}): Promise<InitialStatusFloor | undefined> {
  return initialStatusFloor({
    profileId: input.profile?.id,
    workspaceId: input.workspaceId,
    properties: {
      ...((input.profile?.defaultValues as Record<string, unknown> | null) ??
        {}),
      ...(input.properties ?? {}),
    },
  });
}

/**
 * `initialCreateStatusFloor` for a create named by kind SLUG — what a door
 * that predicts the create gate holds before any entity exists (a capture
 * graph's `create_entity` op). Resolves the kind the way the create door does.
 */
export async function initialCreateStatusFloorOfSlug(input: {
  profileSlug: string;
  userId: string;
  workspaceId: string | null;
  properties?: Record<string, unknown> | null;
  /** An agent's create: born as {@link agentBornProperties} says. */
  byAgent?: boolean;
}): Promise<InitialStatusFloor | undefined> {
  const profile = await new ProfileResolutionService(db).resolveProfile(
    input.profileSlug,
    input.userId,
    input.workspaceId
  );
  const properties = input.byAgent
    ? await agentBornProperties({
        profile,
        workspaceId: input.workspaceId,
        properties: input.properties,
      })
    : input.properties;
  return initialCreateStatusFloor({
    profile,
    workspaceId: input.workspaceId,
    properties,
  });
}

/**
 * The properties an AGENT's create is born with (founder D1, 21 Dec 2026,
 * plan aad5dabc S5; the wave's default, named in backend#2325): when the
 * agent names no status and the kind's default status is one only a person
 * may give (a decision's `accepted`), the thing is born in the lifecycle's
 * first open option instead (`proposed`): it lands as the agent's entity, no
 * proposal, and the person takes the person-only step on the thing itself.
 * A person's own create keeps the kind's default. Unchanged otherwise (the
 * same object). The create door and the capture pre-check both read it, so
 * the two never disagree on what an agent's create is born as.
 */
export async function agentBornProperties(input: {
  profile: { id?: string | null; defaultValues?: unknown } | null | undefined;
  workspaceId: string | null | undefined;
  properties?: Record<string, unknown> | null;
}): Promise<Record<string, unknown> | undefined> {
  const properties = input.properties ?? undefined;
  if (!input.profile?.id) return properties;
  const lifecycle = await new ProfileResolutionService(
    db
  ).getEffectiveLifecycle(input.profile.id, input.workspaceId);
  if (!lifecycle) return properties;
  const slug = lifecycle.propertySlug;
  if (properties && properties[slug] !== undefined) return properties;
  const defaults =
    (input.profile.defaultValues as Record<string, unknown> | null) ?? {};
  const fallback = defaults[slug] ?? lifecycle.initialStatus;
  if (typeof fallback !== "string") return properties;
  if (classifyStatusMove(lifecycle, fallback)?.humanOnly !== true) {
    return properties;
  }
  const open = lifecycle.options.find(
    (o) => o.category === "open" && o.humanOnly !== true
  );
  return open ? { ...(properties ?? {}), [slug]: open.key } : properties;
}
