/**
 * The REAL sources of the space contract: each one an existing read, none new.
 * See `space-contract.ts` for the assembly and what each field rests on.
 */
import {
  and,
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
import { readUsesPurpose } from "../../utils/project-workspace.js";
import { getUserWorkspaceIds } from "../../utils/workspace-membership.js";
import { resolveSpacePurpose } from "../discover/space-brief.js";
import { flowOfInput, readFlowOf } from "../lifecycle/flow-read.js";
import { surfacesForObject } from "../surfaces/for-object.js";
import {
  assembleSpaceContract,
  isNoLifecycleError,
  type ContractFlow,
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

export function spaceContractSources(
  reader: SpaceContractReader,
  workspaceId: string
): ContractSources {
  const access = AccessContext.from(reader).withLens(workspaceId);
  return {
    now: () => new Date(),

    space: async () => {
      const visible = await getUserWorkspaceIds(reader.userId);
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
      return {
        id: row.id,
        name: row.name,
        updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
        purpose: resolveSpacePurpose(row.description, row.settings),
        persona: brief.framing?.trim() || null,
        rules: (brief.rules ?? []).map((r) => r.key),
        skills: (brief.skills ?? []).map((s) => ({
          slug: s.slug,
          mode: s.mode,
          ...(s.when ? { when: s.when } : {}),
        })),
        primaryOutput: intent?.primary ?? null,
        produces: intent?.produces ?? [],
        helpers: intent?.helpers ?? [],
        sourceRoles: Object.fromEntries(
          Object.entries(roles).filter(
            (e): e is [string, string] => typeof e[1] === "string"
          )
        ),
        defaultSources: Object.entries(defaults).flatMap(([domain, v]) => {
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
        }),
      };
    },

    flow: async (profileSlug) => {
      try {
        // No cards: the contract reads the path, not the things on it.
        const flow = await readFlowOf(
          flowOfInput.parse({ profileSlug, workspaceId, firstN: 0 }),
          { ...reader, workspaceId }
        );
        return flow as ContractFlow;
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
        .where(
          and(
            scopedDb(access).predicate(playbooks),
            eq(playbooks.status, "active"),
            drizzleSql`coalesce(${playbooks.scope}, 'session') <> 'project'`,
            usableInSpaceWhere(playbooks.workspaceId, workspaceId, {
              type: "playbook",
              id: playbooks.id,
            })
          )
        )
        .orderBy(playbooks.name);
      return rows.map((r) => ({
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
    },

    uses: async () => {
      // The literal keeps this reader visible to the `links-type-ssot` scan.
      const edges = await db
        .select({ projectId: links.fromId, metadata: links.metadata })
        .from(links)
        .where(
          and(
            eq(links.linkType, "uses"),
            eq(links.fromType, "project"),
            eq(links.toType, "workspace"),
            eq(links.toId, workspaceId)
          )
        );
      if (edges.length === 0) return [];
      // Names come through the project floor: a project the reader cannot see
      // is not listed (its id never leaves).
      const visible = await scopedDb(access).findMany<{
        id: string;
        name: string;
      }>(projects, {
        where: inArray(
          projects.id,
          edges.map((e) => e.projectId)
        ),
      });
      const names = new Map(visible.map((p) => [p.id, p.name]));
      return edges.flatMap((e) =>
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
  workspaceId: string
): Promise<SpaceContract> {
  return await assembleSpaceContract(
    workspaceId,
    spaceContractSources(reader, workspaceId)
  );
}
