/**
 * The version of each playbook an automation starts, as its owner last saw it.
 *
 * An automation runs as its owner, and a `playbook_run` step starts the
 * playbook's session as that owner too. The playbook itself is a team object:
 * anyone who writes in its space may edit it. So the automation keeps, per
 * playbook it starts, the version and the space its owner last stood behind
 * (`automations.metadata.playbookPins`, server-owned), and a run starts the
 * playbook on its own only while that still holds:
 *  - the playbook is at the pinned version, in the pinned space; or
 *  - every version since the pin was written by the owner (or an agent working
 *    for them): the owner's own edits keep it going, and the pin moves up.
 * Otherwise (another member's edit, or a move the owner did not make) the step
 * lapses to "propose": it files a card for the owner and starts nothing. The
 * owner re-approves by approving that card, or by saving the automation;
 * either pins the playbook again ({@link pinAutomationPlaybooks}).
 *
 * A playbook with no pin yet (a door that created the automation without
 * pinning, or a node naming a playbook the deploy backfill could not resolve,
 * 0599) runs only when its latest version is the owner's own, and is pinned
 * then; otherwise the step proposes.
 *
 * A node may name its playbook by id, by name, or both. Which playbook that is
 * is read through {@link findStartedPlaybook}, the run door's own lookup, so
 * the pin is always on the playbook that would run. A name that resolves to no
 * playbook, or to two that rank the same, proposes.
 */
import { and, eq, gt, lte, sql } from "drizzle-orm";
import {
  automations,
  playbooks,
  playbookVersions,
  type Playbook,
} from "../schema/index.js";
import { ownedByPersonSql } from "./owner-person.js";
import { usableInSpaceWhere } from "./usable-in-space.js";

/** Any drizzle handle (db / tx), with its relational `query`. */
type Database = any;

/** `automations.metadata` key: `{ [playbookId]: PlaybookPin }`. Server-owned. */
export const PLAYBOOK_PINS_KEY = "playbookPins";

export interface PlaybookPin {
  version: number;
  workspaceId: string | null;
}

/** The pins an automation's metadata carries. Pure. */
export function readPlaybookPins(
  metadata: unknown
): Record<string, PlaybookPin> {
  const bag =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)[PLAYBOOK_PINS_KEY]
      : undefined;
  if (!bag || typeof bag !== "object" || Array.isArray(bag)) return {};
  const out: Record<string, PlaybookPin> = {};
  for (const [id, pin] of Object.entries(bag as Record<string, unknown>)) {
    if (!pin || typeof pin !== "object") continue;
    const { version, workspaceId } = pin as Record<string, unknown>;
    if (typeof version !== "number") continue;
    out[id] = {
      version,
      workspaceId: typeof workspaceId === "string" ? workspaceId : null,
    };
  }
  return out;
}

/** What a `playbook_run` node names: its id, its name, or both. */
export interface StartedPlaybookRef {
  playbookId?: string;
  playbookName?: string;
}

/** Every playbook a flow starts (`playbook_run` nodes, loop bodies too). Pure. */
export function playbookRefsStartedBy(flow: unknown): StartedPlaybookRef[] {
  const refs = new Map<string, StartedPlaybookRef>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const v of value) walk(v);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.type === "playbook_run") {
      const data = (node.data ?? {}) as Record<string, unknown>;
      const ref: StartedPlaybookRef = {
        ...(typeof data.playbookId === "string" && data.playbookId
          ? { playbookId: data.playbookId }
          : {}),
        ...(typeof data.playbookName === "string" && data.playbookName
          ? { playbookName: data.playbookName }
          : {}),
      };
      if (ref.playbookId || ref.playbookName)
        refs.set(`${ref.playbookId ?? ""}|${ref.playbookName ?? ""}`, ref);
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(flow);
  return [...refs.values()];
}

/**
 * THE lookup of the playbook a run starts, shared with the run door
 * (`resolveRunnablePlaybook`): by id, else by NAME among the playbooks usable
 * in the space (its own first, then one shared with it, then a pod-wide one).
 * `ambiguous`: a second playbook of that name ranks the same, so the name
 * does not say which one runs. Whether it may run is the run door's to say.
 */
export async function findStartedPlaybook(
  database: Database,
  input: StartedPlaybookRef & { workspaceId: string | null }
): Promise<{ playbook: Playbook | undefined; ambiguous: boolean }> {
  if (input.playbookId) {
    const byId = (await database.query.playbooks.findFirst({
      where: eq(playbooks.id, input.playbookId),
    })) as Playbook | undefined;
    if (byId) return { playbook: byId, ambiguous: false };
  }
  if (!input.playbookName) return { playbook: undefined, ambiguous: false };
  const rank = (home: string | null) =>
    home === input.workspaceId ? 0 : home === null ? 2 : 1;
  const named = (await database.query.playbooks.findMany({
    where: and(
      eq(playbooks.name, input.playbookName),
      usableInSpaceWhere(playbooks.workspaceId, input.workspaceId, {
        type: "playbook",
        id: playbooks.id,
      })
    ),
    orderBy: sql`case when ${playbooks.workspaceId} = ${input.workspaceId} then 0 when ${playbooks.workspaceId} is null then 2 else 1 end`,
    limit: 2,
  })) as Playbook[];
  const [first, second] = named;
  return {
    playbook: first,
    ambiguous:
      !!first &&
      !!second &&
      rank(first.workspaceId) === rank(second.workspaceId),
  };
}

async function writePins(
  database: Database,
  automationId: string,
  pins: Record<string, PlaybookPin>
): Promise<void> {
  if (Object.keys(pins).length === 0) return;
  await database
    .update(automations)
    .set({
      metadata: sql`coalesce(${automations.metadata}, '{}'::jsonb) || jsonb_build_object(${PLAYBOOK_PINS_KEY}::text, coalesce(${automations.metadata}->${PLAYBOOK_PINS_KEY}, '{}'::jsonb) || ${JSON.stringify(pins)}::jsonb)`,
    })
    .where(eq(automations.id, automationId));
}

const pinOf = (p: Playbook): PlaybookPin => ({
  version: p.version,
  workspaceId: p.workspaceId,
});

/**
 * Pin the playbooks `refs` name (for a flow: {@link playbookRefsStartedBy}),
 * read in the automation's space, at their current version and space: the
 * owner stands behind them as they are. One that resolves to no playbook, or
 * ambiguously, is not pinned (its run proposes). Call it only for the
 * owner's own act (saving the flow, approving the card).
 */
export async function pinAutomationPlaybooks(
  database: Database,
  automationId: string,
  refs: StartedPlaybookRef[],
  workspaceId: string | null
): Promise<void> {
  if (refs.length === 0) return;
  const pins: Record<string, PlaybookPin> = {};
  for (const ref of refs) {
    const { playbook, ambiguous } = await findStartedPlaybook(database, {
      ...ref,
      workspaceId,
    });
    if (playbook && !ambiguous) pins[playbook.id] = pinOf(playbook);
  }
  await writePins(database, automationId, pins);
}

/** The playbook a pin check stands behind: the run starts exactly this. */
export interface HeldPlaybook {
  playbookId: string;
  version: number;
}

/**
 * Does the owner still stand behind the playbook this automation starts?
 * Held: start THIS playbook at THIS version on its own (the pin is written or
 * moved up as a side effect); the run starts it as kept at that version, so
 * an edit landing after the check never runs as the owner unseen. Null:
 * lapse to a proposal, also when the node names no playbook that resolves to
 * exactly one.
 */
export async function playbookPinHolds(
  database: Database,
  input: StartedPlaybookRef & {
    automationId: string;
    ownerId: string;
    /** The space the run starts it in: the automation's. */
    workspaceId: string | null;
  }
): Promise<HeldPlaybook | null> {
  const [automation] = await database
    .select({ metadata: automations.metadata })
    .from(automations)
    .where(eq(automations.id, input.automationId))
    .limit(1);
  if (!automation) return null;
  const { playbook, ambiguous } = await findStartedPlaybook(database, input);
  if (!playbook || ambiguous) return null;
  const playbookId = playbook.id;
  const current = pinOf(playbook);
  const held: HeldPlaybook = { playbookId, version: current.version };
  const pin = readPlaybookPins(automation.metadata)[playbookId];
  if (!pin) {
    // Never pinned: it runs on its own only when its latest version is the
    // owner's own; otherwise the owner approves it once (the card pins it).
    const [latest] = (await database
      .select({ owners: sql<number>`count(*)::int` })
      .from(playbookVersions)
      .where(
        and(
          eq(playbookVersions.playbookId, playbookId),
          eq(playbookVersions.version, current.version),
          ownedByPersonSql(playbookVersions.createdBy, input.ownerId)
        )
      )) as Array<{ owners: number }>;
    if (!latest || latest.owners !== 1) return null;
    await writePins(database, input.automationId, { [playbookId]: current });
    return held;
  }
  if (pin.workspaceId !== current.workspaceId) return null;
  if (pin.version === current.version) return held;
  if (current.version < pin.version) return null;
  // Every version since the pin is the owner's own (or their agent's).
  const [kept] = (await database
    .select({
      all: sql<number>`count(*)::int`,
      owners: sql<number>`count(*) filter (where ${ownedByPersonSql(playbookVersions.createdBy, input.ownerId)})::int`,
    })
    .from(playbookVersions)
    .where(
      and(
        eq(playbookVersions.playbookId, playbookId),
        gt(playbookVersions.version, pin.version),
        lte(playbookVersions.version, current.version)
      )
    )) as Array<{ all: number; owners: number }>;
  const since = current.version - pin.version;
  if (!kept || kept.all !== since || kept.owners !== since) return null;
  await writePins(database, input.automationId, { [playbookId]: current });
  return held;
}

/**
 * The owner moved `playbookId`: their automations that pin it follow it to
 * its new space (another member's move leaves their pins as they were, so
 * those automations lapse).
 */
export async function followOwnersPlaybookMove(
  database: Database,
  playbookId: string,
  ownerUserId: string
): Promise<void> {
  const rows = (await database
    .select({ id: automations.id, metadata: automations.metadata })
    .from(automations)
    .where(
      and(
        sql`${automations.metadata}->${PLAYBOOK_PINS_KEY} ? ${playbookId}`,
        ownedByPersonSql(automations.createdBy, ownerUserId)
      )
    )) as Array<{ id: string; metadata: unknown }>;
  const [current] = (await database
    .select({ workspaceId: playbooks.workspaceId })
    .from(playbooks)
    .where(eq(playbooks.id, playbookId))) as Array<{
    workspaceId: string | null;
  }>;
  if (!current) return;
  for (const row of rows) {
    const pin = readPlaybookPins(row.metadata)[playbookId];
    if (!pin) continue;
    // Only the space follows: a version the owner never stood behind stays
    // unpinned.
    await writePins(database, row.id, {
      [playbookId]: { version: pin.version, workspaceId: current.workspaceId },
    });
  }
}
