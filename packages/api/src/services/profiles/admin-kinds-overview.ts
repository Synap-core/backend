/**
 * `profiles.adminKindsOverview` — every kind on the pod, as a CARD and a
 * kind's own page read it (founder, 6-7 Dec 2026, decision 8ec6b558: pod
 * admin's Kinds grid and a page per kind; each says what the kind is and what
 * it is linked to).
 *
 * A pod-admin read (checked by `podAdminProcedure`), no membership floor, the
 * reach `entities.adminListProfiles` has. It adds what no batch read gave:
 *   1. the declared lifecycle of every profile, through THE one batch
 *      resolution (`ProfileResolutionService.getEffectiveLifecycles`: the
 *      nearest declaration in the hierarchy wins, the rule every board reads);
 *   2. the links between kinds (`profile_relations`, with the relation's slug
 *      and name), from each side;
 *   3. the spaces holding at least one record of each kind, under THE listing
 *      rule (`listableEntityWhere`: probe and demo rows left out) and without
 *      soft-deleted rows;
 *   4. the processes that work each kind: playbooks whose subject
 *      (`subject_profile.profileSlug`) is the kind, archived ones left out;
 *   5. the processes that MAKE it: playbooks whose declared outputs name it
 *      (`playbookOutputKinds`, THE union rule), archived ones left out.
 *
 * A constant number of queries whatever the number of kinds (read-performance:
 * no N+1; of a playbook only its subject slug and its output slots are read).
 * Spaces and processes are a property of the SLUG (records carry a slug, not a
 * profile row), so twins on one slug share them; lifecycle and links are the
 * row's own.
 */

import {
  and,
  asc,
  db,
  drizzleSql,
  entities,
  eq,
  isNotNull,
  isNull,
  listableEntityWhere,
  ne,
  ProfileResolutionService,
  playbooks,
  profileRelations,
  profiles,
  relationDefs,
} from "@synap/database";
import { playbookOutputKinds } from "@synap-core/types/cell-bridge";
import type { LifecycleCategory } from "@synap-core/types/lifecycle";
import { playbookStageOutputSlotsSql } from "../playbooks/output-slots-sql.js";

export interface AdminKindLifecycleStep {
  key: string;
  /** The authored label; null = the vocabulary's (`resolveStatusLabel`). */
  label: string | null;
  category: LifecycleCategory;
}

export interface AdminKindLink {
  relationSlug: string;
  relationName: string;
  /** `out`: this kind is the relation's source; `in`: its target. */
  direction: "out" | "in";
  otherProfileId: string;
  otherSlug: string;
  otherName: string;
}

export interface AdminKindProcess {
  id: string;
  name: string;
  status: string;
}

export interface AdminKindOverview {
  profileId: string;
  slug: string;
  /** The declared lifecycle's steps in order; null = none declared. */
  lifecycle: AdminKindLifecycleStep[] | null;
  /** The relations declared between this kind and another, in display order. */
  links: AdminKindLink[];
  /** Spaces holding at least one listable, live record of this slug. */
  spaceIds: string[];
  /** Processes (playbooks, archived left out) whose subject is this slug. */
  processes: AdminKindProcess[];
  /** Processes (archived left out) that declare this slug as an output. */
  madeBy: AdminKindProcess[];
}

export async function readAdminKindsOverview(): Promise<AdminKindOverview[]> {
  const [profileRows, relationRows, spaceRows, processRows] = await Promise.all(
    [
      db
        .select({
          id: profiles.id,
          slug: profiles.slug,
          displayName: profiles.displayName,
        })
        .from(profiles)
        .orderBy(asc(profiles.slug), asc(profiles.id)),
      db
        .select({
          sourceProfileId: profileRelations.sourceProfileId,
          targetProfileId: profileRelations.targetProfileId,
          relationSlug: relationDefs.slug,
          relationName: relationDefs.displayName,
        })
        .from(profileRelations)
        .innerJoin(
          relationDefs,
          eq(relationDefs.id, profileRelations.relationDefId)
        )
        .orderBy(
          asc(profileRelations.displayOrder),
          asc(relationDefs.slug),
          asc(profileRelations.targetProfileId)
        ),
      db
        .selectDistinct({
          slug: entities.type,
          workspaceId: entities.workspaceId,
        })
        .from(entities)
        .where(
          and(
            isNull(entities.deletedAt),
            isNotNull(entities.workspaceId),
            listableEntityWhere()
          )
        )
        .orderBy(asc(entities.type), asc(entities.workspaceId)),
      db
        .select({
          id: playbooks.id,
          name: playbooks.name,
          status: playbooks.status,
          slug: drizzleSql<
            string | null
          >`${playbooks.subjectProfile} ->> 'profileSlug'`,
          expectedOutputs: playbooks.expectedOutputs,
          stages: playbookStageOutputSlotsSql(),
        })
        .from(playbooks)
        .where(ne(playbooks.status, "archived"))
        .orderBy(asc(playbooks.name), asc(playbooks.id)),
    ]
  );

  const lifecycles = await new ProfileResolutionService(
    db
  ).getEffectiveLifecycles(profileRows.map((p) => p.id));

  const byId = new Map(profileRows.map((p) => [p.id, p]));
  const links = new Map<string, AdminKindLink[]>();
  const pushLink = (profileId: string, link: AdminKindLink) => {
    const list = links.get(profileId) ?? [];
    list.push(link);
    links.set(profileId, list);
  };
  for (const r of relationRows) {
    const source = byId.get(r.sourceProfileId);
    const target = byId.get(r.targetProfileId);
    if (!source || !target) continue;
    pushLink(source.id, {
      relationSlug: r.relationSlug,
      relationName: r.relationName,
      direction: "out",
      otherProfileId: target.id,
      otherSlug: target.slug,
      otherName: target.displayName,
    });
    // A kind linked to itself (a task blocking a task) is said once.
    if (source.id === target.id) continue;
    pushLink(target.id, {
      relationSlug: r.relationSlug,
      relationName: r.relationName,
      direction: "in",
      otherProfileId: source.id,
      otherSlug: source.slug,
      otherName: source.displayName,
    });
  }

  const spaces = new Map<string, string[]>();
  for (const r of spaceRows) {
    if (!r.workspaceId) continue;
    const list = spaces.get(r.slug) ?? [];
    list.push(r.workspaceId);
    spaces.set(r.slug, list);
  }

  const processes = new Map<string, AdminKindProcess[]>();
  const madeBy = new Map<string, AdminKindProcess[]>();
  for (const r of processRows) {
    const process = { id: r.id, name: r.name, status: r.status };
    if (r.slug)
      processes.set(r.slug, [...(processes.get(r.slug) ?? []), process]);
    for (const kind of playbookOutputKinds(r))
      madeBy.set(kind, [...(madeBy.get(kind) ?? []), process]);
  }

  return profileRows.map((p) => {
    const lifecycle = lifecycles.get(p.id);
    return {
      profileId: p.id,
      slug: p.slug,
      lifecycle:
        lifecycle && lifecycle.options.length > 0
          ? lifecycle.options.map((o) => ({
              key: o.key,
              label: o.label ?? null,
              category: o.category,
            }))
          : null,
      links: links.get(p.id) ?? [],
      spaceIds: spaces.get(p.slug) ?? [],
      processes: processes.get(p.slug) ?? [],
      madeBy: madeBy.get(p.slug) ?? [],
    };
  });
}
