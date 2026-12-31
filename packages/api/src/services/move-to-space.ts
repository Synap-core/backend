/**
 * The two doors that change where a configuration object can be used: MOVE it
 * to another space (its home changes, and what depends on it follows) and
 * SHARE it with a space (a `space_access` grant; its home stays, and the
 * space's members can read and run it). Modelled on the session move
 * (`focus-sessions/move-session-workspace.ts`): one floor, one write in one
 * transaction, shared by the direct call and the approval.
 *
 * The floor: the caller writes the object's home AND the destination, and
 * every automation a playbook carries: a person moves or shares only into a
 * space they belong to; an agent acts through its person's membership
 * (`getWorkspaceMembership` resolves an agent to its person) and its key's
 * grant, checked on the home here and on the destination by the gate.
 *
 * Governance: ONE `workspace/update` request on the destination (`operation:
 * "move_in"` or `"share"`, ADMIN floor ⇒ an agent always proposes), as
 * retire-into files. The executor replays `applyMoveToSpace` /
 * `applyShareWithSpace` as the approver, floor included.
 *
 * What a move carries: a playbook takes the automations linked to it
 * (`playbook_automations`) that live where it lived, except a `starter` (an
 * automation whose own flow only starts it: it is checked as a runner, never
 * carried, and its starter rows of OTHER playbooks are not a reason to stay:
 * the flow ran those before it had any row). Its runs and sessions are
 * history and stay. Views have no link to a playbook, so a view moves on its
 * own. A move that would leave something behind unable to use what moved (a
 * flow naming the playbook, a playbook using or linking it, an automation
 * that also runs another playbook) is REFUSED, naming each one.
 *
 * What a moving automation keeps (its own move, or carried by a playbook),
 * decided in `planMove`, never left to break silently (plan B1, report
 * d492b66a):
 *  - a WEBHOOK trigger listens to the destination's source of the same name
 *    (the declared `webhookSource`, through `bindWebhookSourceDeclaration`, or
 *    the name of the source it is bound to); none there: REFUSED, naming it;
 *  - a trigger SCOPED to a project, a record or a channel that lives in
 *    another space would stop matching: REFUSED, naming each one;
 *  - the owner's APPROVAL covers the space (`automationDefinitionHash`): it
 *    is carried over only when it held before the move and the person moving
 *    it is its owner (founder answer B-D1); otherwise the reply says the
 *    automation runs under its agent's rules until its owner saves it again.
 * A pod-wide automation is not moved into one space by this door (B-D2).
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  automationApprovalHolds,
  automationDefinitionHash,
  automations,
  bindWebhookSourceDeclaration,
  db,
  followOwnersPlaybookMove,
  readWebhookSourceDeclaration,
  drizzleSql,
  eq,
  grantSpaceAccess,
  inArray,
  isNotNull,
  ne,
  notInArray,
  ownedByPerson,
  playbookAutomations,
  playbooks,
  revokeSpaceAccess,
  skills,
  usableInSpace,
  views,
  WebhookSourceDeclarationError,
  withSpaceGrants,
} from "@synap/database";
import {
  channels,
  entities,
  projects,
  webhookSubscriptions,
} from "@synap/database/schema";
import { reactionScopeIds } from "@synap-core/types/automations";
import { isUuid } from "@synap-core/types/property-render";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { flowTriggerConfigOf } from "./automations/space-relevance.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { assertTeamRoleMayWrite } from "../utils/team-role-write-check.js";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";
import { readPlaybookProcess } from "../schemas/playbook-process.js";
import { linkRefsOf } from "./playbooks/playbook-links.js";
import { STARTER_AUTOMATION_ROLE } from "@synap-core/types/processes";

export const MOVABLE_TYPES = ["playbook", "automation", "view"] as const;
export const SHAREABLE_TYPES = ["playbook", "skill"] as const;
export type MovableObjectType = (typeof MOVABLE_TYPES)[number];
export type ShareableObjectType = (typeof SHAREABLE_TYPES)[number];

interface ObjectRow {
  id: string;
  name: string;
  workspaceId: string | null;
  ownerId: string;
  /** A skill that is not a space's (a user's or the pod's). */
  notASpaceSkill?: boolean;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const LOAD: Record<
  MovableObjectType | ShareableObjectType,
  (id: string) => PromiseLike<ObjectRow[]>
> = {
  playbook: (id) =>
    db
      .select({
        id: playbooks.id,
        name: playbooks.name,
        workspaceId: playbooks.workspaceId,
        ownerId: playbooks.createdBy,
      })
      .from(playbooks)
      .where(eq(playbooks.id, id)),
  automation: (id) =>
    db
      .select({
        id: automations.id,
        name: automations.name,
        workspaceId: automations.workspaceId,
        ownerId: automations.createdBy,
      })
      .from(automations)
      .where(eq(automations.id, id)),
  view: (id) =>
    db
      .select({
        id: views.id,
        name: views.name,
        workspaceId: views.workspaceId,
        ownerId: views.userId,
      })
      .from(views)
      .where(eq(views.id, id)),
  skill: (id) =>
    db
      .select({
        id: skills.id,
        name: skills.name,
        workspaceId: skills.workspaceId,
        ownerId: skills.userId,
        notASpaceSkill: drizzleSql<boolean>`${skills.scope} <> 'workspace'`,
      })
      .from(skills)
      .where(eq(skills.id, id)),
};

/** The object a move or share names, with its home. */
export async function loadPlacedObject(
  type: MovableObjectType | ShareableObjectType,
  id: string
): Promise<ObjectRow> {
  const [row] = await LOAD[type](id);
  if (!row) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `${resolveObjectNoun(type)} not found: ${id}`,
    });
  }
  return row;
}

/** The caller writes `row` (its space, or as its owner when it is pod-wide). */
async function assertWrites(
  userId: string,
  row: { name: string; workspaceId: string | null; ownerId: string },
  what: string
): Promise<void> {
  try {
    await assertWorkspaceWrite(db, userId, {
      workspaceId: row.workspaceId,
      ownerId: row.ownerId,
    });
  } catch (err) {
    if (!(err instanceof TRPCError)) throw err;
    throw new TRPCError({ code: "FORBIDDEN", message: what });
  }
}

/** The caller writes the object's home and the destination. */
async function assertMayPlace(
  userId: string,
  type: MovableObjectType | ShareableObjectType,
  object: ObjectRow,
  workspaceId: string
): Promise<void> {
  const noun = resolveObjectNoun(type).toLowerCase();
  await assertWrites(
    userId,
    object,
    `You cannot change the ${noun} "${object.name}": you do not write the space it lives in.`
  );
  await assertWrites(
    userId,
    { name: "", workspaceId, ownerId: "" },
    `You are not a member of space ${workspaceId} (or cannot write there), so nothing can be moved or shared into it.`
  );
}

/** The calling key's grant must allow changing the object's home too. */
async function assertKeyGrantOnHome(object: ObjectRow): Promise<void> {
  const denied = await grantWriteDenial({
    subjectType: "workspace",
    action: "update",
    workspaceId: object.workspaceId,
  });
  if (denied) throw new TRPCError({ code: "FORBIDDEN", message: denied });
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const quoted = (name: string) => `"${name}"`;

/** What a moving playbook leaves unable to use it, by name (empty: nothing). */
async function playbookDependants(
  playbook: ObjectRow,
  carried: string[],
  usableAt: (home: string) => boolean
): Promise<string[]> {
  const out: string[] = [];
  if (carried.length) {
    const shared = await db
      .select({ name: automations.name })
      .from(playbookAutomations)
      .innerJoin(
        automations,
        eq(automations.id, playbookAutomations.automationId)
      )
      .where(
        and(
          inArray(playbookAutomations.automationId, carried),
          ne(playbookAutomations.playbookId, playbook.id),
          drizzleSql`${playbookAutomations.role} is distinct from ${STARTER_AUTOMATION_ROLE}`
        )
      );
    for (const a of shared)
      out.push(`automation ${quoted(a.name)} (it also runs another playbook)`);
  }
  const mention = `%${playbook.id}%`;
  const runners = await db
    .selectDistinct({
      name: automations.name,
      workspaceId: automations.workspaceId,
    })
    .from(automations)
    .leftJoin(
      playbookAutomations,
      and(
        eq(playbookAutomations.automationId, automations.id),
        eq(playbookAutomations.playbookId, playbook.id)
      )
    )
    .where(
      and(
        ne(automations.status, "archived"),
        isNotNull(automations.workspaceId),
        carried.length ? notInArray(automations.id, carried) : undefined,
        drizzleSql`(${playbookAutomations.id} is not null or ${automations.flowDefinition}::text like ${mention})`
      )
    );
  for (const a of runners)
    if (!usableAt(a.workspaceId!))
      out.push(`automation ${quoted(a.name)} (runs it)`);
  const lower = playbook.name.toLowerCase();
  // A link may name it by its template key (`playbook-links.ts`).
  const [keyed] = await db
    .select({
      key: drizzleSql<
        string | null
      >`${playbooks.metadata} #>> '{marketSource,key}'`,
    })
    .from(playbooks)
    .where(eq(playbooks.id, playbook.id));
  const key = keyed?.key ?? null;
  const users = await db
    .select({
      name: playbooks.name,
      workspaceId: playbooks.workspaceId,
      stages: playbooks.stages,
      subjectProfile: playbooks.subjectProfile,
    })
    .from(playbooks)
    .where(
      and(
        ne(playbooks.id, playbook.id),
        ne(playbooks.status, "archived"),
        isNotNull(playbooks.workspaceId),
        drizzleSql`(${playbooks.stages}::text like ${mention} or lower(${playbooks.subjectProfile}::text) like ${`%${lower}%`} or ${playbooks.subjectProfile}::text like ${mention} or ${playbooks.subjectProfile}::text like ${key ? `%"${key}"%` : mention})`
      )
    );
  for (const p of users) {
    if (usableAt(p.workspaceId!)) continue;
    const usesIt =
      Array.isArray(p.stages) &&
      p.stages.some(
        (s) =>
          (s as { uses?: { playbookId?: unknown } } | null)?.uses
            ?.playbookId === playbook.id
      );
    const linksIt = linkRefsOf(
      readPlaybookProcess(p.subjectProfile).activators
    ).some(
      (r) =>
        r === playbook.id ||
        r.toLowerCase() === lower ||
        (key !== null && r === key)
    );
    if (usesIt || linksIt)
      out.push(`playbook ${quoted(p.name)} (${usesIt ? "uses" : "links"} it)`);
  }
  return out;
}

/** The playbooks a moving automation runs that would not be usable where it lands. */
async function automationDependants(
  automation: ObjectRow,
  workspaceId: string
): Promise<string[]> {
  const [row] = await db
    .select({ flow: automations.flowDefinition })
    .from(automations)
    .where(eq(automations.id, automation.id));
  const linked = await db
    .select({ id: playbookAutomations.playbookId })
    .from(playbookAutomations)
    .where(eq(playbookAutomations.automationId, automation.id));
  const ids = [
    ...new Set([
      ...linked.map((l) => l.id),
      ...(JSON.stringify(row?.flow ?? {}).match(UUID) ?? []).map((s) =>
        s.toLowerCase()
      ),
    ]),
  ];
  if (ids.length === 0) return [];
  const named = await withSpaceGrants(
    db,
    "playbook",
    await db
      .select({
        id: playbooks.id,
        name: playbooks.name,
        workspaceId: playbooks.workspaceId,
      })
      .from(playbooks)
      .where(inArray(playbooks.id, ids))
  );
  return named
    .filter((p) => !usableInSpace(p, workspaceId))
    .map((p) => `playbook ${quoted(p.name)} (it runs it)`);
}

/** What one moving automation becomes at the destination. */
interface AutomationLanding {
  id: string;
  /** The trigger config rebound to the destination's webhook source, when it changes. */
  triggerConfig?: Record<string, unknown>;
  /** The owner's approval re-stamped for the destination, when it carries over. */
  approvedDefinitionHash?: string;
}

/** The rows a moving automation is checked with. */
const landingColumns = {
  id: automations.id,
  name: automations.name,
  workspaceId: automations.workspaceId,
  createdBy: automations.createdBy,
  agentUserId: automations.agentUserId,
  approvedByUserId: automations.approvedByUserId,
  approvedDefinitionHash: automations.approvedDefinitionHash,
  triggerType: automations.triggerType,
  triggerConfig: automations.triggerConfig,
  flowDefinition: automations.flowDefinition,
};

/**
 * The webhook source a moving automation listens to: its declared name
 * (`triggerConfig.webhookSource`, read by `readWebhookSourceDeclaration`,
 * which throws on a malformed one), else the name of the source it is bound
 * to (`webhookSubscriptionId`); null when it listens to none.
 */
async function webhookSourceName(
  triggerType: string,
  config: Record<string, unknown>
): Promise<string | null> {
  if (triggerType !== "webhook") return null;
  if (config.webhookSource !== undefined)
    return readWebhookSourceDeclaration(triggerType, config)?.name ?? null;
  const bound = config.webhookSubscriptionId;
  if (typeof bound !== "string" || !isUuid(bound)) return null;
  const [row] = await db
    .select({ name: webhookSubscriptions.name })
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, bound));
  return row?.name ?? null;
}

/**
 * The trigger scope (project, record, channel) that lives in a space other
 * than `workspaceId`: a moved rule scoped to it would stop matching. One read
 * per kind of scope, by id; something with no home (pod-wide) goes anywhere.
 */
async function scopeLivingElsewhere(
  decl: { triggerType: string; triggerConfig: unknown; flow: unknown },
  workspaceId: string
): Promise<string[]> {
  const scope = reactionScopeIds({
    workspaceId: null,
    triggerType: decl.triggerType,
    triggerConfig: decl.triggerConfig,
    flowTriggerConfig: flowTriggerConfigOf(decl.flow),
  });
  const ids = (xs: string[]) => xs.filter(isUuid);
  const [inProjects, inEntities, inChannels] = await Promise.all([
    ids(scope.projectIds).length
      ? db
          .select({ name: projects.name, home: projects.workspaceId })
          .from(projects)
          .where(inArray(projects.id, ids(scope.projectIds)))
      : [],
    ids(scope.entityIds).length
      ? db
          .select({
            name: entities.title,
            home: drizzleSql<
              string | null
            >`coalesce(${entities.workspaceId}, ${entities.homeWorkspaceId})`,
          })
          .from(entities)
          .where(inArray(entities.id, ids(scope.entityIds)))
      : [],
    ids(scope.channelIds).length
      ? db
          .select({ name: channels.title, home: channels.workspaceId })
          .from(channels)
          .where(inArray(channels.id, ids(scope.channelIds)))
      : [],
  ]);
  const elsewhere = (
    rows: Array<{ name: string | null; home: string | null }>
  ) => rows.filter((r) => r.home !== null && r.home !== workspaceId);
  return [
    ...elsewhere(inProjects).map(
      (r) => `project ${quoted(r.name ?? "Untitled")}`
    ),
    ...elsewhere(inEntities).map(
      (r) => `record ${quoted(r.name ?? "Untitled")}`
    ),
    ...elsewhere(inChannels).map(
      (r) => `channel ${quoted(r.name ?? "Untitled")}`
    ),
  ];
}

/**
 * Where each moving automation lands, and what a move would break for it (by
 * name) or let lapse (a sentence for the reply). Reads only.
 */
async function planAutomationLandings(
  input: MoveInput,
  automationIds: string[]
): Promise<{
  landings: AutomationLanding[];
  broken: string[];
  warnings: string[];
}> {
  const landings: AutomationLanding[] = [];
  const broken: string[] = [];
  const warnings: string[] = [];
  if (automationIds.length === 0) return { landings, broken, warnings };
  const rows = await db
    .select(landingColumns)
    .from(automations)
    .where(inArray(automations.id, automationIds));
  for (const row of rows) {
    const what = `automation ${quoted(row.name)}`;
    const config = (row.triggerConfig ?? {}) as Record<string, unknown>;
    const landing: AutomationLanding = { id: row.id };

    let source: string | null = null;
    let bound: Awaited<ReturnType<typeof bindWebhookSourceDeclaration>> | null =
      null;
    try {
      source = await webhookSourceName(row.triggerType, config);
      if (source !== null)
        bound = await bindWebhookSourceDeclaration(db, {
          workspaceId: input.workspaceId,
          triggerType: row.triggerType,
          // The declaration it carries, or the name of the source it is
          // bound to: the destination's source of that name is the same one.
          triggerConfig:
            config.webhookSource !== undefined
              ? config
              : { ...config, webhookSource: { name: source } },
        });
    } catch (err) {
      if (!(err instanceof WebhookSourceDeclarationError)) throw err;
      broken.push(`${what} (${err.message})`);
      continue;
    }
    if (source !== null && bound) {
      if (!bound.source) {
        broken.push(
          `${what} (it listens to the webhook source ${quoted(source)}, which that space does not have: a person creates it there first)`
        );
      } else if (bound.source.id !== config.webhookSubscriptionId) {
        landing.triggerConfig = {
          ...config,
          webhookSubscriptionId: bound.source.id,
        };
      }
    }

    // A space's automation saves in its space: the choice does not travel.
    if (config.saveWorkspaceId !== undefined) {
      const { saveWorkspaceId: _gone, ...kept } =
        landing.triggerConfig ?? config;
      landing.triggerConfig = kept;
    }

    for (const scoped of await scopeLivingElsewhere(
      {
        triggerType: row.triggerType,
        triggerConfig: config,
        flow: row.flowDefinition,
      },
      input.workspaceId
    )) {
      broken.push(
        `${what} (its trigger watches the ${scoped}, kept in another space)`
      );
    }

    // Authorship, not a run's governance: only an agent's automation has an
    // approval whose loss changes whose rules judge its runs, and only one
    // that still held can lapse here (an edit since already lapsed it).
    if (row.agentUserId && automationApprovalHolds(row)) {
      if (!input.agentUserId && input.userId === row.createdBy) {
        landing.approvedDefinitionHash = automationDefinitionHash({
          flowDefinition: row.flowDefinition,
          triggerType: row.triggerType,
          triggerConfig: landing.triggerConfig ?? config,
          workspaceId: input.workspaceId,
        });
      } else {
        warnings.push(
          `The automation ${quoted(row.name)} runs under its agent's rules until its owner saves it again: the owner's approval covered the space it left.`
        );
      }
    }
    landings.push(landing);
  }
  return { landings, broken, warnings };
}

/** The live name (unique per space) one of `ids` would collide with at the destination. */
async function nameTakenIn(
  type: "playbook" | "automation",
  ids: string[],
  workspaceId: string
): Promise<string | null> {
  const live = async (
    where: (t: typeof playbooks | typeof automations) => ReturnType<typeof and>
  ): Promise<Array<{ name: string }>> =>
    type === "playbook"
      ? db
          .select({ name: playbooks.name })
          .from(playbooks)
          .where(and(ne(playbooks.status, "archived"), where(playbooks)))
      : db
          .select({ name: automations.name })
          .from(automations)
          .where(and(ne(automations.status, "archived"), where(automations)));
  const moving = await live((t) => inArray(t.id, ids));
  if (moving.length === 0) return null;
  const [clash] = await live((t) =>
    and(
      eq(t.workspaceId, workspaceId),
      inArray(
        drizzleSql`lower(${t.name})`,
        moving.map((m) => m.name.toLowerCase())
      )
    )
  );
  return clash?.name ?? null;
}

export interface MoveToSpaceResult {
  status: "moved" | "unchanged";
  objectType: MovableObjectType;
  objectId: string;
  workspaceId: string;
  /** The automations that moved with a playbook. */
  carriedAutomationIds: string[];
  /** What the move let lapse, said for the reply (an approval). */
  warnings: string[];
}

interface MoveInput {
  userId: string;
  objectType: MovableObjectType;
  objectId: string;
  workspaceId: string;
  /**
   * A space whose objects move too (retire-into moves a whole space): what
   * lives there is not left behind.
   */
  movingWith?: string;
  /**
   * Automations linked to a moving playbook that stay where they are. The
   * playbook is then shared with the space it leaves, so they keep running it.
   */
  leave?: readonly string[];
  /** The agent asking for the move, when one is: it never carries an approval. */
  agentUserId?: string | null;
}

interface MovePlan {
  input: MoveInput;
  object: ObjectRow;
  carried: string[];
  /** Some linked automation stays: the old space keeps access. */
  sharesBack: boolean;
  landings: AutomationLanding[];
  warnings: string[];
}

/** Every check of a move, before anything is filed or written. */
async function planMove(
  input: MoveInput,
  object: ObjectRow
): Promise<MovePlan> {
  const { objectType, workspaceId } = input;
  await assertMayPlace(input.userId, objectType, object, workspaceId);
  // Their team role allows changing it where it sits and where it goes.
  await assertTeamRoleMayWrite(input.userId, {
    subjectType: objectType,
    action: "update",
    movesTo: workspaceId,
    data: { id: object.id },
  });
  // Where an automation runs decides where it writes and which webhook
  // source feeds it, and it runs as its owner: only the owner moves it
  // (`owner-rule.ts`).
  if (
    objectType === "automation" &&
    !(await ownedByPerson(db, object.ownerId, input.userId))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Only the owner of the automation "${object.name}" moves it: it runs as them. Nothing was moved.`,
    });
  }
  if (objectType === "automation" && object.workspaceId === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `The automation "${object.name}" is pod-wide: moving it into one space is not offered yet.`,
    });
  }

  const carriedRows =
    objectType === "playbook"
      ? await db
          .selectDistinct({
            id: automations.id,
            name: automations.name,
            workspaceId: automations.workspaceId,
            ownerId: automations.createdBy,
          })
          .from(playbookAutomations)
          .innerJoin(
            automations,
            eq(automations.id, playbookAutomations.automationId)
          )
          .where(
            and(
              eq(playbookAutomations.playbookId, object.id),
              // A `starter` only references the playbook (its own flow runs
              // it): never carried; `playbookDependants` checks it as a runner.
              drizzleSql`${playbookAutomations.role} is distinct from ${STARTER_AUTOMATION_ROLE}`
            )
          )
      : [];
  const linkedHere = carriedRows.filter(
    (a) => a.workspaceId === object.workspaceId
  );
  const carried = linkedHere.filter((a) => !input.leave?.includes(a.id));
  const sharesBack = carried.length < linkedHere.length;
  for (const a of carried) {
    await assertWrites(
      input.userId,
      a,
      `The playbook "${object.name}" would take the automation "${a.name}" with it, and you cannot change that automation.`
    );
    if (!(await ownedByPerson(db, a.ownerId, input.userId))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `The playbook "${object.name}" would take the automation "${a.name}" with it, and only that automation's owner moves it. Leave it where it is, or ask its owner. Nothing was moved.`,
      });
    }
  }
  const carriedIds = carried.map((a) => a.id);

  const clash =
    objectType === "view"
      ? null
      : objectType === "playbook"
        ? ((await nameTakenIn("playbook", [object.id], workspaceId)) ??
          (carriedIds.length
            ? await nameTakenIn("automation", carriedIds, workspaceId)
            : null))
        : await nameTakenIn("automation", [object.id], workspaceId);
  if (clash) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Space ${workspaceId} already has "${clash}". Rename or archive one of the two, then move it.`,
    });
  }

  let broken: string[] = [];
  if (objectType === "playbook") {
    const [withGrants] = await withSpaceGrants(db, "playbook", [object]);
    const reach = new Set([
      workspaceId,
      ...withGrants!.sharedWith,
      ...(input.movingWith ? [input.movingWith] : []),
      ...(sharesBack && object.workspaceId ? [object.workspaceId] : []),
    ]);
    broken = await playbookDependants(object, carriedIds, (home) =>
      reach.has(home)
    );
  } else if (objectType === "automation") {
    broken = await automationDependants(object, workspaceId);
  }
  const landed = await planAutomationLandings(
    input,
    objectType === "automation" ? [object.id] : carriedIds
  );
  broken = [...broken, ...landed.broken];
  if (broken.length) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Moving the ${resolveObjectNoun(objectType).toLowerCase()} "${object.name}" to space ${workspaceId} would break: ${broken.join(", ")}. Move or change them first, or share it with that space instead.`,
    });
  }
  return {
    input,
    object,
    carried: carriedIds,
    sharesBack,
    landings: landed.landings,
    warnings: landed.warnings,
  };
}

async function writeMove(plan: MovePlan): Promise<MoveToSpaceResult> {
  const { input, object, carried } = plan;
  await db.transaction(async (tx: Tx) => {
    const now = new Date();
    if (input.objectType === "playbook") {
      await tx
        .update(playbooks)
        .set({ workspaceId: input.workspaceId, updatedAt: now })
        .where(eq(playbooks.id, object.id));
      // Its new home needs no grant; its other grants stay.
      await revokeSpaceAccess(tx, {
        objectType: "playbook",
        objectId: object.id,
        workspaceId: input.workspaceId,
      });
      if (plan.sharesBack && object.workspaceId)
        await grantSpaceAccess(tx, {
          objectType: "playbook",
          objectId: object.id,
          workspaceId: object.workspaceId,
          grantedBy: input.userId,
        });
    }
    for (const landing of plan.landings) {
      await tx
        .update(automations)
        .set({
          workspaceId: input.workspaceId,
          updatedAt: now,
          // A rebound source changes what runs: a new version, as when a
          // person creates the source (`bindDeclaringAutomations`).
          ...(landing.triggerConfig
            ? {
                triggerConfig: landing.triggerConfig,
                version: drizzleSql`${automations.version} + 1`,
              }
            : {}),
          // The owner moving it carries the owner's approval (B-D1).
          ...(landing.approvedDefinitionHash
            ? { approvedDefinitionHash: landing.approvedDefinitionHash }
            : {}),
        })
        .where(eq(automations.id, landing.id));
    }
    if (input.objectType === "view") {
      await tx
        .update(views)
        .set({ workspaceId: input.workspaceId, updatedAt: now })
        .where(eq(views.id, object.id));
    }
  });
  // The owner moving a playbook takes their automations' pins on it along;
  // anyone else's move leaves them, and those automations lapse to asking
  // (`automation-playbook-pin.ts`).
  if (input.objectType === "playbook") {
    await followOwnersPlaybookMove(db, object.id, input.userId);
  }
  return moveResult(plan.input, "moved", carried, plan.warnings);
}

const moveResult = (
  input: MoveInput,
  status: MoveToSpaceResult["status"],
  carried: string[] = [],
  warnings: string[] = []
): MoveToSpaceResult => ({
  status,
  objectType: input.objectType,
  objectId: input.objectId,
  workspaceId: input.workspaceId,
  carriedAutomationIds: carried,
  warnings,
});

/** Floor + write, no gate: the approval's replay, and retire-into. */
export async function applyMoveToSpace(
  input: MoveInput
): Promise<MoveToSpaceResult> {
  const object = await loadPlacedObject(input.objectType, input.objectId);
  if (object.workspaceId === input.workspaceId) {
    return moveResult(input, "unchanged");
  }
  return writeMove(await planMove(input, object));
}

/** What this person's move would do: why it is refused, or what it lets lapse. Writes nothing. */
export async function moveOutlook(
  input: MoveInput
): Promise<{ refused: string | null; warnings: string[] }> {
  try {
    const object = await loadPlacedObject(input.objectType, input.objectId);
    if (object.workspaceId === input.workspaceId)
      return { refused: null, warnings: [] };
    const { warnings } = await planMove(input, object);
    return { refused: null, warnings };
  } catch (err) {
    if (err instanceof TRPCError) return { refused: err.message, warnings: [] };
    throw err;
  }
}

export interface ShareWithSpaceResult {
  status: "shared" | "unshared";
  objectType: ShareableObjectType;
  objectId: string;
  workspaceId: string;
}

interface ShareInput {
  userId: string;
  objectType: ShareableObjectType;
  objectId: string;
  workspaceId: string;
  revoke?: boolean;
}

/** Every check of a share, before anything is filed or written. */
async function planShare(input: ShareInput, object: ObjectRow): Promise<void> {
  const noun = resolveObjectNoun(input.objectType);
  if (object.notASpaceSkill) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${noun} "${object.name}" is not a space's: only a space's skill can be shared.`,
    });
  }
  if (object.workspaceId === null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${noun} "${object.name}" is pod-wide: it is already usable in every space.`,
    });
  }
  if (object.workspaceId === input.workspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${noun} "${object.name}" lives in space ${input.workspaceId}: it needs no share there.`,
    });
  }
  await assertMayPlace(
    input.userId,
    input.objectType,
    object,
    input.workspaceId
  );
}

async function writeShare(input: ShareInput): Promise<ShareWithSpaceResult> {
  const grant = {
    objectType: input.objectType,
    objectId: input.objectId,
    workspaceId: input.workspaceId,
  };
  if (input.revoke) await revokeSpaceAccess(db, grant);
  else await grantSpaceAccess(db, { ...grant, grantedBy: input.userId });
  return { status: input.revoke ? "unshared" : "shared", ...grant };
}

/** Floor + grant (or revoke), no gate: the approval's replay. */
export async function applyShareWithSpace(
  input: ShareInput
): Promise<ShareWithSpaceResult> {
  await planShare(
    input,
    await loadPlacedObject(input.objectType, input.objectId)
  );
  return writeShare(input);
}

type Proposed = {
  status: "proposed";
  proposalId: string;
  reviewUrl?: string;
};

/** The gate both doors file through: an update of the destination space. */
async function gate(input: {
  userId: string;
  agentUserId?: string | null;
  workspaceId: string;
  reasoning?: string;
  data: Record<string, unknown>;
}): Promise<Proposed | null> {
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
    workspaceId: input.workspaceId,
    subjectType: "workspace",
    action: "update",
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    data: { id: input.workspaceId, ...input.data },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm && perm.proposalId) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      ...("reviewUrl" in perm && typeof perm.reviewUrl === "string"
        ? { reviewUrl: perm.reviewUrl }
        : {}),
    };
  }
  return null;
}

/** THE move door: every check first (a refusal files nothing), then the gate. */
export async function moveToSpace(
  input: MoveInput & { agentUserId?: string | null; reasoning?: string }
): Promise<MoveToSpaceResult | Proposed> {
  const object = await loadPlacedObject(input.objectType, input.objectId);
  if (object.workspaceId === input.workspaceId) {
    return moveResult(input, "unchanged");
  }
  await assertKeyGrantOnHome(object);
  const plan = await planMove(input, object);
  const proposed = await gate({
    ...input,
    data: {
      operation: "move_in",
      objectType: input.objectType,
      objectId: object.id,
      summary: `Move ${resolveObjectNoun(input.objectType).toLowerCase()} "${object.name}" into this space.`,
    },
  });
  return proposed ?? writeMove(plan);
}

/** THE share door for playbooks and skills (kinds: `profiles.grantAccess`). */
export async function shareWithSpace(
  input: ShareInput & { agentUserId?: string | null; reasoning?: string }
): Promise<ShareWithSpaceResult | Proposed> {
  const object = await loadPlacedObject(input.objectType, input.objectId);
  await assertKeyGrantOnHome(object);
  await planShare(input, object);
  const proposed = await gate({
    ...input,
    data: {
      operation: "share",
      objectType: input.objectType,
      objectId: object.id,
      revoke: input.revoke === true,
      summary: `${input.revoke ? "Stop sharing" : "Share"} ${resolveObjectNoun(input.objectType).toLowerCase()} "${object.name}" ${input.revoke ? "with" : "into"} this space.`,
    },
  });
  return proposed ?? writeShare(input);
}
