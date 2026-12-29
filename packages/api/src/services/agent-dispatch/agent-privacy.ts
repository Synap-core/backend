/**
 * What a person reads of an agent that is not theirs.
 *
 * THE one projection: a teammate sees enough to recognise and mention it (its
 * name, what it is, its duty, whose it is, whether it is live), never its
 * email, its settings, the computer and OS seat it runs on, or how it is
 * wired. A pod admin, and the agent's own person (who made it, or who one of
 * its keys acts for), read everything. Every door that serves agent rows
 * passes them through here; server rules read the rows unprojected.
 */
import { and, db, eq, users } from "@synap/database";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { agentsOperatedBy } from "../agent-presence.js";

/**
 * The keys of `agentMetadata` that say what an agent IS. Everything else in
 * it (its limits, its wiring) stays with its person.
 */
const TEAMMATE_METADATA_KEYS = [
  "agentType",
  "agentTemplate",
  "description",
  "specialty",
] as const;

/** Every private field of an agent row, with what a teammate reads instead. */
const WITHHELD: Readonly<Record<string, null | readonly never[]>> = {
  email: null,
  // The computer, by every name a row carries it under.
  computer: null,
  hostComputer: null,
  hostUserId: null,
  hostSeat: null,
  host: null,
  hostLabel: null,
  lastSeenOn: null,
  open: null,
  // Its person's settings and its wiring.
  pushDailyLimit: null,
  assignments: [],
  binding: null,
  pendingProposalId: null,
  approveUrl: null,
};

function teammateMetadata(metadata: unknown): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== "object") return null;
  const all = metadata as Record<string, unknown>;
  const kept = TEAMMATE_METADATA_KEYS.filter((k) => all[k] !== undefined);
  return kept.length > 0
    ? Object.fromEntries(kept.map((k) => [k, all[k]]))
    : null;
}

/**
 * `row` as a teammate reads it: each private field it has is blanked. The
 * viewer's own computer stays named (an agent may run on it).
 */
function forTeammate<T extends object>(
  row: T,
  ownMachines: ReadonlySet<string>
): T {
  const out = { ...row } as Record<string, unknown>;
  const computer = (out.computer ?? out.hostComputer) as {
    id?: string;
    agentUserId?: string | null;
  } | null;
  const onMine = ownMachines.has(
    computer?.agentUserId ?? computer?.id ?? (out.hostUserId as string) ?? ""
  );
  const onMineFields = ["computer", "hostComputer", "hostUserId"];
  for (const [key, blank] of Object.entries(WITHHELD)) {
    if (!(key in out) || (onMine && onMineFields.includes(key))) continue;
    out[key] = blank;
  }
  if ("agentMetadata" in out) {
    out.agentMetadata = teammateMetadata(out.agentMetadata);
  }
  return out as T;
}

/**
 * The projection for one viewer over these agents: `project(agentId, row)`
 * returns `row` whole when the agent is theirs or they are a pod admin, else
 * as a teammate reads it. A failed read throws, never "theirs".
 */
export async function agentPrivacyFor(
  viewerId: string,
  agents: ReadonlyArray<{ id: string; createdByUserId: string | null }>
): Promise<<T extends object>(agentId: string, row: T) => T> {
  if (await isPodAdmin(viewerId)) return (_id, row) => row;
  const [operated, machines] = await Promise.all([
    agentsOperatedBy(
      viewerId,
      agents.map((a) => a.id)
    ),
    db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.agentType, MACHINE_AGENT_TYPE),
          eq(users.createdByUserId, viewerId)
        )
      ),
  ]);
  const own = new Set(
    agents
      .filter(
        (a) =>
          a.createdByUserId === viewerId ||
          a.id === viewerId ||
          operated.has(a.id)
      )
      .map((a) => a.id)
  );
  const ownMachines = new Set(machines.map((m) => m.id));
  return (agentId, row) =>
    own.has(agentId) ? row : forTeammate(row, ownMachines);
}
