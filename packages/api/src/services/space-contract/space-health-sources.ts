/**
 * The REAL sources of the space health checks (see `space-health.ts`).
 *
 * The contract is read through the shared, briefly kept contract read (the
 * start block's own), never re-derived. Three reads are added, each existing
 * tables only, each with a stated floor:
 *
 *   playbooks   `spacePlaybooksWhere` (the contract's own predicate: active,
 *               usable in the space, under the reader's access context), plus
 *               its schedule worker
 *               (`listEnabledWorkers` + `playbookScheduleOf`; the `schedule`
 *               column is retired and never read; a grant-bounded key is told
 *               the schedules are withheld)
 *               (projected, never the whole JSONB);
 *   properties  the entity-id properties with no relation def, of the kinds the
 *               CONTRACT names (a kind's definition is pod schema, not a
 *               floored row: the kinds come from the contract the reader is
 *               allowed to see, and the profile row must be pod-wide or this
 *               space's);
 *   ignores     `settings.healthIgnores` of the space row, read only when the
 *               reader can see the space (the contract read already refused it
 *               otherwise).
 *
 * The four reads start together; one failing is a named `unavailable` check,
 * never a silent empty list.
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  getRequestGrant,
  inArray,
  isNull,
  or,
  playbooks,
  profileProperties,
  profiles,
  PropertyValueType,
  propertyDefs,
  workspaces,
} from "@synap/database";
import { AccessContext } from "../../access/context.js";
import {
  requestGrantEntityKindsIn,
  requestGrantReadsWhole,
} from "../../utils/grant-spaces.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { playbookScheduleOf } from "@synap-core/types/workers";
import { listEnabledWorkers } from "../playbooks/workers.js";
import { readSpaceContractShared } from "./space-start-read.js";
import { CONTRACT_LIST_CAP, type SpaceContract } from "./space-contract.js";
import {
  spacePlaybooksWhere,
  type SpaceContractReader,
} from "./space-contract-sources.js";
import {
  DEFAULT_SINCE_DAYS,
  assembleSpaceHealth,
  fitSpaceHealth,
  type HealthPlaybook,
  type HealthRelationProperty,
  type Read,
  type SpaceHealth,
} from "./space-health.js";

const PLAYBOOK_READ_CAP = 10 * CONTRACT_LIST_CAP;
const PROPERTY_READ_CAP = 10 * CONTRACT_LIST_CAP;

const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function settle<T>(read: () => Promise<T>): Promise<Read<T>> {
  return Promise.resolve()
    .then(read)
    .then(
      (value) => ({ ok: true as const, value }),
      (e: unknown) => ({ ok: false as const, error: errorText(e) })
    );
}

export interface SpaceHealthSources {
  now: () => Date;
  /** Why the key's grant withholds the playbooks (see `SpaceHealthInputs`). */
  playbooksWithheld?: string | null;
  contract: () => Promise<SpaceContract>;
  playbooks: () => Promise<{
    rows: HealthPlaybook[];
    truncated: boolean;
    schedulesUnread: string | null;
  }>;
  relationProperties: (
    kinds: string[]
  ) => Promise<{ rows: HealthRelationProperty[]; truncated: boolean }>;
  ignores: () => Promise<unknown>;
}

export function spaceHealthSources(
  reader: SpaceContractReader,
  workspaceId: string
): SpaceHealthSources {
  const access = AccessContext.from(reader).withLens(workspaceId);
  // A key the grant fences reads only what its scopes cover: the playbooks
  // when one scope reads them whole, the entity kinds it names.
  const readableKinds = requestGrantEntityKindsIn(workspaceId);
  const playbooksWithheld = requestGrantReadsWhole(workspaceId, "playbook")
    ? null
    : "this key's grant does not read this space's playbooks whole";
  return {
    now: () => new Date(),
    playbooksWithheld,
    // A health check after a fix must show the fix: never a kept read.
    contract: () =>
      readSpaceContractShared(reader, workspaceId, { fresh: true }),

    playbooks: async () => {
      const rows = await db
        .select({
          id: playbooks.id,
          name: playbooks.name,
          updatedAt: playbooks.updatedAt,
          workspaceId: playbooks.workspaceId,
          subjectProfile: drizzleSql<
            string | null
          >`${playbooks.subjectProfile}->>'profileSlug'`,
        })
        .from(playbooks)
        .where(spacePlaybooksWhere(access, workspaceId))
        .orderBy(playbooks.name)
        .limit(PLAYBOOK_READ_CAP + 1);
      const truncated = rows.length > PLAYBOOK_READ_CAP;
      const kept = rows.slice(0, PLAYBOOK_READ_CAP);
      // A playbook's schedule is its schedule worker (`playbookScheduleOf`),
      // never a column. Workers are bounded by no access seam: a key's grant
      // is told they are withheld (as `flow.of` does), never "no schedule".
      let schedulesUnread: string | null = null;
      const cronOf = new Map<string, string>();
      if (getRequestGrant() !== undefined) {
        schedulesUnread = "withheld by this key's grant";
      } else if (kept.length > 0) {
        try {
          const workers = await listEnabledWorkers({
            userId: reader.userId,
            playbookIds: kept.map((r) => r.id),
          });
          for (const r of kept) {
            const sched = playbookScheduleOf({
              workers: workers.filter((w) => w.playbookId === r.id),
            });
            if (sched?.on) cronOf.set(r.id, sched.cron);
          }
        } catch (e) {
          schedulesUnread = `could not be read: ${errorText(e)}`;
        }
      }
      const mapped: HealthPlaybook[] = kept.map((r) => ({
        id: r.id,
        name: r.name,
        updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
        subjectProfile: r.subjectProfile,
        cron: cronOf.get(r.id) ?? null,
        podWide: r.workspaceId == null,
      }));
      return { rows: mapped, truncated, schedulesUnread };
    },

    relationProperties: async (allKinds) => {
      // Property definitions are pod schema, but a kind the key cannot read is
      // not named to it: only the readable kinds.
      const kinds =
        readableKinds === null || readableKinds === "all"
          ? allKinds
          : allKinds.filter((k) => readableKinds.includes(k));
      if (kinds.length === 0) return { rows: [], truncated: false };
      const rows = await db
        .select({
          id: propertyDefs.id,
          slug: propertyDefs.slug,
          kind: profiles.slug,
          updatedAt: propertyDefs.updatedAt,
        })
        .from(propertyDefs)
        .innerJoin(
          profileProperties,
          eq(profileProperties.propertyDefId, propertyDefs.id)
        )
        .innerJoin(profiles, eq(profiles.id, profileProperties.profileId))
        .where(
          and(
            inArray(profiles.slug, kinds),
            or(
              isNull(profiles.workspaceId),
              eq(profiles.workspaceId, workspaceId)
            ),
            or(
              isNull(propertyDefs.workspaceId),
              eq(propertyDefs.workspaceId, workspaceId)
            ),
            eq(propertyDefs.valueType, PropertyValueType.ENTITY_ID),
            isNull(propertyDefs.relationDefId),
            // A property that points at a FILE is an attachment, not a
            // relation (audit 26160d8a, principle 5): exempt. The target kind
            // is the canonical FK `target_profile_id`, or the stored
            // `constraints.targetProfileSlug` (or the in-memory
            // `uiHints.linkedProfileSlug`); the constraint, then the hint, then
            // the FK decides.
            drizzleSql`coalesce(${propertyDefs.constraints}->>'targetProfileSlug', ${propertyDefs.uiHints}->>'linkedProfileSlug', (select p.slug from profiles p where p.id = ${propertyDefs.targetProfileId})) is distinct from 'file'`
          )
        )
        .orderBy(profiles.slug, propertyDefs.slug)
        .limit(PROPERTY_READ_CAP + 1);
      const truncated = rows.length > PROPERTY_READ_CAP;
      return {
        rows: rows.slice(0, PROPERTY_READ_CAP).map((r) => ({
          id: r.id,
          slug: r.slug,
          kind: r.kind,
          updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
        })),
        truncated,
      };
    },

    ignores: async () => {
      const visible = await getUserWorkspaceIds(reader.userId);
      if (!visible.includes(workspaceId))
        throw new Error("The space is not visible to this reader.");
      const [row] = await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      const s = row?.settings;
      return s && typeof s === "object" && !Array.isArray(s)
        ? ((s as Record<string, unknown>).healthIgnores ?? null)
        : null;
    },
  };
}

/** Run the checks on injected sources (testable without a database). */
export async function readSpaceHealthFrom(
  src: SpaceHealthSources,
  opts: { since?: Date } = {}
): Promise<SpaceHealth> {
  const now = src.now();
  const since =
    opts.since ?? new Date(now.getTime() - DEFAULT_SINCE_DAYS * 86_400_000);
  // The contract throws only when the space is not there for the reader: that
  // is the caller's "not found", never a health report.
  const contractRead = src.contract();
  const [contract, playbooksRead, ignores] = await Promise.all([
    contractRead,
    settle(src.playbooks),
    settle(src.ignores),
  ]);
  const kinds =
    contract.objects.status === "derived"
      ? contract.objects.value.map((k) => k.profileSlug)
      : [];
  const relationProperties = await settle(() => src.relationProperties(kinds));
  return fitSpaceHealth(
    assembleSpaceHealth({
      now,
      since,
      contract,
      playbooks: playbooksRead,
      relationProperties,
      ignores,
      playbooksWithheld: src.playbooksWithheld ?? null,
    })
  );
}

/** The ONE entry: the health of a space, from the real reads. */
export function readSpaceHealth(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: { since?: Date } = {}
): Promise<SpaceHealth> {
  return readSpaceHealthFrom(spaceHealthSources(reader, workspaceId), opts);
}
