/**
 * The REAL sources of the space contract: each one an existing read, none new.
 * See `space-contract.ts` for the assembly and what each field rests on.
 */
import {
  and,
  asc,
  db,
  drizzleSql,
  eq,
  inArray,
  links,
  playbooks,
  projects,
  readStoredIntent,
  usableInSpaceWhere,
  workspaces,
} from "@synap/database";
import { parseGuidanceRef } from "@synap-core/types/guidance";
import { readSpaceBrief } from "@synap-core/types/space-brief";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import {
  listProjectsUsingWorkspace,
  readUsesPurpose,
} from "../../utils/project-workspace.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { resolveSpacePurpose } from "../discover/space-brief.js";
import { flowOfInput, readFlowOf } from "../lifecycle/flow-read.js";
import { surfacesForObject } from "../surfaces/for-object.js";
import {
  assembleSpaceContract,
  CONTRACT_LIST_CAP,
  isNoLifecycleError,
  type ContractScope,
  type ContractSources,
  type SpaceContract,
} from "./space-contract.js";

/** Who reads: the access context's inputs (a Hub REST / MCP / tRPC ctx). */
export interface SpaceContractReader {
  userId: string;
  agentUserId?: string | null;
  isHubProtocol?: boolean;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

/** Rows a source reads before it says it stopped (`truncated`). */
const PLAYBOOK_READ_CAP = 10 * CONTRACT_LIST_CAP;
const USES_READ_CAP = 10 * CONTRACT_LIST_CAP;

/**
 * The space's playbooks: active, session-scoped, usable in the space, under the
 * reader's floor. ONE predicate for the contract and for the health checks, so
 * the two never count different playbooks.
 */
export function spacePlaybooksWhere(
  access: ReturnType<typeof AccessContext.from>,
  workspaceId: string
) {
  return and(
    scopedDb(access).predicate(playbooks),
    eq(playbooks.status, "active"),
    drizzleSql`coalesce(${playbooks.scope}, 'session') <> 'project'`,
    usableInSpaceWhere(playbooks.workspaceId, workspaceId, {
      type: "playbook",
      id: playbooks.id,
    })
  );
}

export function spaceContractSources(
  reader: SpaceContractReader,
  workspaceId: string
): ContractSources {
  const access = AccessContext.from(reader).withLens(workspaceId);
  return {
    now: () => new Date(),

    space: async () => {
      // The person's floor, then the KEY's grant: the row, its brief and the
      // target spaces below are read with raw `db`, which the grant seam never
      // reaches. A space the key's grant does not name is "not found" exactly
      // as one the person cannot see (`SpaceContractNotFound`).
      const visible = spacesWithinRequestGrant(
        await getUserWorkspaceIds(reader.userId)
      );
      if (!visible.includes(workspaceId)) return null;
      const [row] = await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          description: workspaces.description,
          settings: workspaces.settings,
          updatedAt: workspaces.updatedAt,
        })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      if (!row) return null;
      const brief = readSpaceBrief(row.settings) ?? {};
      const intent = readStoredIntent(row.settings);
      const settings = asRecord(row.settings);
      const roles = asRecord(settings.sourceRoles);
      const defaults = asRecord(settings.defaultSources);
      const declaredSources = Object.entries(defaults).flatMap(
        ([domain, v]) => {
          const d = asRecord(v);
          return typeof d.workspaceId === "string"
            ? [
                {
                  domain,
                  workspaceId: d.workspaceId,
                  label: typeof d.label === "string" ? d.label : null,
                },
              ]
            : [];
        }
      );
      return {
        id: row.id,
        name: row.name,
        updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
        purpose: resolveSpacePurpose(row.description, row.settings),
        persona: brief.framing?.trim() || null,
        rules: (brief.rules ?? []).map((r) => r.key),
        ruleIds: Object.fromEntries(
          (brief.rules ?? []).flatMap((r) =>
            r.ruleId ? [[r.key, r.ruleId] as const] : []
          )
        ),
        skills: (brief.skills ?? []).map((s) => ({
          slug: s.slug,
          mode: s.mode,
          ...(s.when ? { when: s.when } : {}),
        })),
        intents: brief.intents ?? [],
        primaryOutput: intent?.primary ?? null,
        produces: intent?.produces ?? [],
        helpers: intent?.helpers ?? [],
        sourceRoles: Object.fromEntries(
          Object.entries(roles).filter(
            (e): e is [string, string] => typeof e[1] === "string"
          )
        ),
        defaultSources: declaredSources.filter((d) =>
          visible.includes(d.workspaceId)
        ),
        // A target space the reader cannot see is counted, never named.
        hiddenSources: declaredSources.filter(
          (d) => !visible.includes(d.workspaceId)
        ).length,
      };
    },

    flow: async (profileSlug) => {
      try {
        // No cards: the contract reads the path, not the things on it.
        const flow = await readFlowOf(
          flowOfInput.parse({ profileSlug, workspaceId, firstN: 0 }),
          { ...reader, workspaceId }
        );
        return flow;
      } catch (e) {
        if (isNoLifecycleError(e)) return null;
        throw e;
      }
    },

    playbooks: async () => {
      const rows = await db
        .select({
          id: playbooks.id,
          name: playbooks.name,
          version: playbooks.version,
          subjectProfile: drizzleSql<
            string | null
          >`${playbooks.subjectProfile}->>'profileSlug'`,
          guidance: playbooks.guidance,
        })
        .from(playbooks)
        .where(spacePlaybooksWhere(access, workspaceId))
        .orderBy(playbooks.name)
        .limit(PLAYBOOK_READ_CAP + 1);
      const truncated = rows.length > PLAYBOOK_READ_CAP;
      const kept = truncated ? rows.slice(0, PLAYBOOK_READ_CAP) : rows;
      const mapped = kept.map((r) => ({
        id: r.id,
        name: r.name,
        version: r.version,
        subjectProfile: r.subjectProfile,
        guidanceRefs: (Array.isArray(r.guidance) ? r.guidance : []).flatMap(
          (g: unknown) => {
            const ref = asRecord(g).ref;
            return typeof ref === "string" && parseGuidanceRef(ref)
              ? [ref]
              : [];
          }
        ),
      }));
      return { rows: mapped, truncated };
    },

    uses: async () => {
      // WHO uses the space is ONE derivation: `listProjectsUsingWorkspace`
      // (the person's floor, the same answer `synap_list_workspaces` gives).
      // It is NOT narrowed by the workspace lens: a project is homed in
      // another space than the one it uses, so the lens (this space) hid
      // every such project and the start block said "no project uses this
      // space" (finding 088f525e). The KEY's grant still narrows the names
      // (`scopedDb` without the lens), so a project the key cannot read is
      // never named. The literal below keeps the edge reader visible to the
      // `links-type-ssot` scan (it adds the purpose and the order).
      const usingIds = new Set(
        await listProjectsUsingWorkspace(db, workspaceId, reader.userId)
      );
      if (usingIds.size === 0) return { rows: [], truncated: false };
      const edges = await db
        .select({ projectId: links.fromId, metadata: links.metadata })
        .from(links)
        .where(
          and(
            eq(links.linkType, "uses"),
            eq(links.fromType, "project"),
            eq(links.toType, "workspace"),
            eq(links.toId, workspaceId),
            inArray(links.fromId, [...usingIds])
          )
        )
        .orderBy(asc(links.createdAt), asc(links.id))
        .limit(USES_READ_CAP + 1);
      const truncated = edges.length > USES_READ_CAP;
      const visible = await scopedDb(AccessContext.from(reader)).findMany<{
        id: string;
        name: string;
      }>(projects, {
        where: inArray(
          projects.id,
          edges.map((e) => e.projectId)
        ),
      });
      const names = new Map(visible.map((p) => [p.id, p.name]));
      const rows = edges.slice(0, USES_READ_CAP).flatMap((e) =>
        names.has(e.projectId)
          ? [
              {
                projectId: e.projectId,
                projectName: names.get(e.projectId)!,
                purpose: readUsesPurpose(e.metadata),
              },
            ]
          : []
      );
      return { rows, truncated };
    },

    surfaces: async () => {
      const found = await surfacesForObject(
        { userId: reader.userId, access },
        { kind: "workspace", id: workspaceId, workspaceId }
      );
      return {
        rows: found.rows.map((r) => ({
          id: r.id,
          body: r.body,
          relation: r.relation,
          title: r.title,
          ...(r.viewType ? { viewType: r.viewType } : {}),
          openUrl: r.openUrl,
        })),
        unavailable: found.unavailable,
      };
    },
  };
}

/** The ONE entry: the contract of a space, from the real reads. */
export async function readSpaceContract(
  reader: SpaceContractReader,
  workspaceId: string,
  opts: { scope?: ContractScope } = {}
): Promise<SpaceContract> {
  return await assembleSpaceContract(
    workspaceId,
    spaceContractSources(reader, workspaceId),
    opts
  );
}
