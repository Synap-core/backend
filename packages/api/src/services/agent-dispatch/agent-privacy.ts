/**
 * One projection for agent rows.
 *
 * A teammate reads enough of an agent to recognise it and to know what it may
 * do (its name, kind, duty, limits, owner, liveness), not its address, its
 * person's settings, the computer and OS seat it runs on, or how it is wired.
 * Its person (who made it, or who one of its keys acts for) and a pod admin
 * read the whole row.
 *
 * The doors that serve agent rows go through here: `agentUsers.list` and
 * `.roster` (the Hub and MCP rosters are that read), Hub `GET /agent-users`,
 * and `channels.listRoomMembers`. Other reads answer an agent's display name
 * only, or are limited to its owner or a pod admin. Server rules read rows
 * unprojected.
 */
import { and, db, eq, users } from "@synap/database";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { agentsOperatedBy } from "../agent-presence.js";

/**
 * The keys of `agentMetadata` that say what an agent is and may do. Limits
 * stay in: a client reads a missing `capabilities` as "no limits".
 */
const TEAMMATE_METADATA_KEYS = [
  "agentType",
  "agentTemplate",
  "description",
  "specialty",
  "capabilities",
] as const;

/**
 * EVERY field of an agent row a door serves, and what a teammate reads of it:
 * `served` as is, `withheld` null, `emptied` an empty list, `narrowed` to
 * `TEAMMATE_METADATA_KEYS`. A row with a field missing here does not compile
 * (`ProjectAgentRow`), so a new column cannot be served by default.
 */
const FIELDS = {
  // Who it is, whose it is, whether it is live.
  id: "served",
  agentUserId: "served",
  name: "served",
  userType: "served",
  avatarUrl: "served",
  agentType: "served",
  agentRole: "served",
  duty: "served",
  roles: "served",
  orchestrator: "served",
  role: "served",
  joinedAt: "served",
  createdByUserId: "served",
  createdVia: "served",
  origin: "served",
  direction: "served",
  builtIn: "served",
  isPersonalAgent: "served",
  pausedAt: "served",
  paused: "served",
  lastSeenAt: "served",
  servedAt: "served",
  nobodyRuns: "served",
  live: "served",
  activeKeys: "served",
  pendingKeys: "served",
  revokedKeys: "served",
  reach: "served",
  template: "served",
  wake: "served",
  // Whether the reader may hand it work, and what they may do to it.
  canTakeYourWork: "served",
  whyNot: "served",
  allowedWork: "served",
  handOff: "served",
  handOffReason: "served",
  operatedByViewer: "served",
  viewerCanDisconnect: "served",
  agentMetadata: "narrowed",
  email: "withheld",
  // The computer, by every name a row carries it under.
  computer: "withheld",
  hostComputer: "withheld",
  hostUserId: "withheld",
  hostSeat: "withheld",
  host: "withheld",
  hostLabel: "withheld",
  lastSeenOn: "withheld",
  open: "withheld",
  // Its person's settings and its wiring.
  pushDailyLimit: "withheld",
  assignments: "emptied",
  binding: "withheld",
  pendingProposalId: "withheld",
  approveUrl: "withheld",
} as const satisfies Record<
  string,
  "served" | "withheld" | "emptied" | "narrowed"
>;

type Field = keyof typeof FIELDS;
type Nullable = {
  [K in Field]: (typeof FIELDS)[K] extends "withheld" | "narrowed" ? K : never;
}[Field];

/** An agent row as served: what may be withheld may be null. */
export type ServedAgentRow<T> = {
  [K in keyof T]: K extends Nullable ? T[K] | null : T[K];
};

/** A third argument is demanded, naming the field, when one is unclassified. */
type Unclassified<T> = [Exclude<keyof T, Field>] extends [never]
  ? []
  : [unclassified: Exclude<keyof T, Field>];
// The check can fail: an unknown column is not accepted silently.
const checkFires: Unclassified<{ brandNewColumn: 1 }> extends []
  ? never
  : true = true;
void checkFires;

export type ProjectAgentRow = <T extends object>(
  agentId: string,
  row: T,
  ...unclassified: Unclassified<T>
) => ServedAgentRow<T>;

function teammateMetadata(metadata: unknown): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== "object") return null;
  const all = metadata as Record<string, unknown>;
  const kept = TEAMMATE_METADATA_KEYS.filter((k) => all[k] !== undefined);
  return kept.length > 0
    ? Object.fromEntries(kept.map((k) => [k, all[k]]))
    : null;
}

/**
 * `row` as a teammate reads it. The viewer's own computer stays named (an
 * agent may run on it).
 */
function forTeammate(
  row: object,
  ownMachines: ReadonlySet<string>
): Record<string, unknown> {
  const out = { ...row } as Record<string, unknown>;
  const computer = (out.computer ?? out.hostComputer) as {
    id?: string;
    agentUserId?: string | null;
  } | null;
  const onMine = ownMachines.has(
    computer?.agentUserId ?? computer?.id ?? (out.hostUserId as string) ?? ""
  );
  const onMineFields = ["computer", "hostComputer", "hostUserId"];
  for (const key of Object.keys(out)) {
    // A key the types did not see (an untyped row) is withheld, not served.
    const rule = FIELDS[key as Field] ?? "withheld";
    if (rule === "served" || (onMine && onMineFields.includes(key))) continue;
    out[key] =
      rule === "emptied"
        ? []
        : rule === "narrowed"
          ? teammateMetadata(out[key])
          : null;
  }
  return out;
}

/**
 * The projection for one viewer over these agents: `project(agentId, row)`
 * returns `row` whole when the agent is theirs or they are a pod admin, else
 * as a teammate reads it. A failed read throws, never "theirs".
 */
export async function agentPrivacyFor(
  viewerId: string,
  agents: ReadonlyArray<{ id: string; createdByUserId: string | null }>
): Promise<ProjectAgentRow> {
  if (await isPodAdmin(viewerId)) {
    return <T extends object>(
      _id: string,
      row: T,
      ..._unclassified: Unclassified<T>
    ) => row as ServedAgentRow<T>;
  }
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
  return <T extends object>(
    agentId: string,
    row: T,
    ..._unclassified: Unclassified<T>
  ) =>
    (own.has(agentId)
      ? row
      : forTeammate(row, ownMachines)) as ServedAgentRow<T>;
}
