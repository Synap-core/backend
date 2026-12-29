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
 * A playbook with no pin yet (an automation saved before pins existed, or one
 * a door created without pinning) is pinned at its first run.
 */
import { and, eq, gt, lte, sql } from "drizzle-orm";
import {
  automations,
  playbooks,
  playbookVersions,
  users,
} from "../schema/index.js";

/** `automations.metadata` key: `{ [playbookId]: PlaybookPin }`. Server-owned. */
export const PLAYBOOK_PINS_KEY = "playbookPins";

export interface PlaybookPin {
  version: number;
  workspaceId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/** Every playbook id a flow starts (`playbook_run` nodes, loop bodies too). Pure. */
export function playbookIdsStartedBy(flow: unknown): string[] {
  const ids = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const v of value) walk(v);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.type === "playbook_run") {
      const id = (node.data as Record<string, unknown> | undefined)?.playbookId;
      if (typeof id === "string" && UUID.test(id)) ids.add(id);
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(flow);
  return [...ids];
}

/** Any drizzle handle (db / tx). */
type Database = any;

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

async function currentOf(
  database: Database,
  playbookIds: string[]
): Promise<Record<string, PlaybookPin>> {
  const out: Record<string, PlaybookPin> = {};
  for (const id of playbookIds) {
    const [row] = await database
      .select({
        version: playbooks.version,
        workspaceId: playbooks.workspaceId,
      })
      .from(playbooks)
      .where(eq(playbooks.id, id))
      .limit(1);
    if (row) out[id] = { version: row.version, workspaceId: row.workspaceId };
  }
  return out;
}

/**
 * Pin `playbookIds` (default: every playbook the automation's flow starts) at
 * their current version and space: the owner stands behind them as they are.
 * Call it only for the owner's own act (saving the flow, approving the card).
 */
export async function pinAutomationPlaybooks(
  database: Database,
  automationId: string,
  playbookIds?: string[]
): Promise<void> {
  let ids = playbookIds;
  if (!ids) {
    const [row] = await database
      .select({ flow: automations.flowDefinition })
      .from(automations)
      .where(eq(automations.id, automationId))
      .limit(1);
    ids = row ? playbookIdsStartedBy(row.flow) : [];
  }
  await writePins(database, automationId, await currentOf(database, ids));
}

/**
 * Does the owner still stand behind the playbook this automation starts?
 * True: start it on its own (the pin is written or moved up as a side
 * effect). False: lapse to a proposal. A playbook that no longer exists is
 * not this rule's to answer (true): the run door refuses it by name.
 */
export async function playbookPinHolds(
  database: Database,
  input: { automationId: string; ownerId: string; playbookId: string }
): Promise<boolean> {
  const [automation] = await database
    .select({ metadata: automations.metadata })
    .from(automations)
    .where(eq(automations.id, input.automationId))
    .limit(1);
  const current = (await currentOf(database, [input.playbookId]))[
    input.playbookId
  ];
  if (!automation || !current) return true;
  const pin = readPlaybookPins(automation.metadata)[input.playbookId];
  if (!pin) {
    await writePins(database, input.automationId, {
      [input.playbookId]: current,
    });
    return true;
  }
  if (pin.workspaceId !== current.workspaceId) return false;
  if (pin.version === current.version) return true;
  if (current.version < pin.version) return false;
  // Every version since the pin is the owner's own (or their agent's).
  const [kept] = (await database
    .select({
      all: sql<number>`count(*)::int`,
      owners: sql<number>`count(*) filter (where ${playbookVersions.createdBy} = ${input.ownerId} or ${playbookVersions.createdBy} in (select ${users.id} from ${users} where ${users.userType} = 'agent' and ${users.createdByUserId} = ${input.ownerId}))::int`,
    })
    .from(playbookVersions)
    .where(
      and(
        eq(playbookVersions.playbookId, input.playbookId),
        gt(playbookVersions.version, pin.version),
        lte(playbookVersions.version, current.version)
      )
    )) as Array<{ all: number; owners: number }>;
  const since = current.version - pin.version;
  if (!kept || kept.all !== since || kept.owners !== since) return false;
  await writePins(database, input.automationId, {
    [input.playbookId]: current,
  });
  return true;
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
        sql`(${automations.createdBy} = ${ownerUserId} or ${automations.createdBy} in (select ${users.id} from ${users} where ${users.userType} = 'agent' and ${users.createdByUserId} = ${ownerUserId}))`
      )
    )) as Array<{ id: string; metadata: unknown }>;
  const current = (await currentOf(database, [playbookId]))[playbookId];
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
