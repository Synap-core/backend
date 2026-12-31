/**
 * Deleting a space must not delete a kind something outside it still uses.
 *
 * `profiles.workspace_id` is only the kind's HOME (the space that installed
 * it), but it cascades: without this, the delete takes the kind from every
 * other space and `entities.profile_id` goes NULL. So before the space row
 * goes, in the same transaction, each homed kind used elsewhere is RE-HOMED to
 * a space that uses it. Re-homed, not detached: a kind with no home is
 * invisible in every space lens (`kindVisibleWhere`).
 *
 * Used elsewhere =
 *   - a record outside the space (another space's, or pod-wide), or a role
 *     still worn (`entity_facets.profile_id` is RESTRICT);
 *   - a grant to another space (`space_access`);
 *   - another space's own field on it, or view scoped to it;
 *   - a view, playbook or automation outside the space that names its slug,
 *     when that name resolves to no other kind;
 *   - a surviving kind that has it as parent or as a field's target.
 * A pod-wide use names no space, so it counts for one space of its owner. A
 * row whose space no longer exists is no use.
 *
 * A ROLE only moves to a space it is already granted to: a role's home decides
 * who reads the records wearing it (`grantedRoleIdsForSpaces`).
 *
 * A used kind no space can take refuses the delete, naming it.
 */
import { sql } from "drizzle-orm";
import { ConflictError } from "@synap-core/core";
import { moveProfileHome } from "../repositories/profile-repository.js";
import { ProfileScope } from "../schema/profiles.js";
import { grantSpaceAccess } from "./usable-in-space.js";

function rowsOf<T>(result: unknown): T[] {
  return (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as T[];
}

interface HomedKind {
  id: string;
  slug: string;
  display_name: string;
  scope: ProfileScope;
}

const isPodWide = (scope: ProfileScope) =>
  scope === ProfileScope.SYSTEM || scope === ProfileScope.SHARED;

/** Call inside the transaction that deletes the space, before its row goes. */
export async function keepKindsUsedElsewhere(
  tx: any,
  workspaceId: string
): Promise<void> {
  // Locked, so no record can take one of these kinds until the delete commits.
  const all = rowsOf<HomedKind>(
    await tx.execute(sql`
      select id, slug, display_name, scope
      from profiles where workspace_id = ${workspaceId}
      order by slug for update`)
  );
  // The catalog's and a person's own kinds never belong to a space.
  const spaceOwned = [ProfileScope.WORKSPACE, ProfileScope.SHARED];
  for (const kind of all.filter((k) => !spaceOwned.includes(k.scope))) {
    await moveProfileHome(tx, kind.id, {
      from: workspaceId,
      workspaceId: null,
      scope: kind.scope,
    });
  }
  const homed = all.filter((k) => spaceOwned.includes(k.scope));
  if (homed.length === 0) return;

  const spacesOf = await readUsesElsewhere(tx, workspaceId);
  const kept = homed.filter((k) => spacesOf.has(k.id));
  if (kept.length === 0) return;

  const sameSlug = rowsOf<{
    id: string;
    slug: string;
    scope: ProfileScope;
    workspace_id: string | null;
  }>(
    await tx.execute(sql`
      select id, slug, scope, workspace_id
      from profiles where slug in ${kept.map((k) => k.slug)}`)
  );

  const stuck: string[] = [];
  for (const kind of kept) {
    const twins = sameSlug.filter(
      (t) => t.slug === kind.slug && t.id !== kind.id
    );
    const uses = spacesOf.get(kind.id)!;
    // The unique seat (slug, space) of a workspace-scoped kind.
    const free = uses.filter(
      (space) =>
        !twins.some(
          (t) => t.scope === ProfileScope.WORKSPACE && t.workspace_id === space
        )
    );
    // Several spaces, or a seat already taken: share it, when no pod-wide kind
    // holds the slug. Otherwise it stays one space's kind.
    const share =
      kind.scope === ProfileScope.SHARED ||
      ((uses.length > 1 || free.length === 0) &&
        !twins.some((t) => isPodWide(t.scope)));
    const home = share ? uses[0] : free[0];
    if (!home) {
      stuck.push(kind.display_name);
      continue;
    }
    await moveProfileHome(tx, kind.id, {
      from: workspaceId,
      workspaceId: home,
      scope: share ? ProfileScope.SHARED : kind.scope,
    });
    if (share) {
      for (const space of uses) {
        await grantSpaceAccess(tx, {
          objectType: "profile",
          objectId: kind.id,
          workspaceId: space,
        });
      }
    }
  }
  if (stuck.length > 0) {
    const names = stuck.map((name) => `"${name}"`).join(", ");
    throw new ConflictError(
      `This space can't be deleted: things outside it still use ${names}, and no other space can take over. Share with another space first, or archive this space instead.`,
      { workspaceId, kinds: stuck }
    );
  }

  await keepRelationDefs(
    tx,
    workspaceId,
    kept.map((k) => k.id)
  );
}

/**
 * The homed kinds used outside the space, each with the spaces that can be its
 * home, best first (a space that uses it, then a user's own; live before
 * archived; oldest). An empty list = used, but by nothing with a space.
 */
async function readUsesElsewhere(
  tx: any,
  workspaceId: string
): Promise<Map<string, string[]>> {
  const rows = rowsOf<{
    kind_id: string;
    space_id: string | null;
    may_home: boolean;
  }>(
    await tx.execute(sql`
      with recursive homed as (
        select id, slug, profile_kind, entity_scope
        from profiles where workspace_id = ${workspaceId}
      ),
      named as (
        select workspace_id, user_id as person_id,
               concat_ws(' ', query, config) as body
        from views
        union all
        select workspace_id, created_by,
               concat_ws(' ', subject_profile, params, input_strategy, expected_outputs, stages)
        from playbooks
        union all
        select workspace_id, created_by,
               concat_ws(' ', trigger_config, flow_definition)
        from automations
      ),
      refs as (
        select h.id as kind_id, c.id as by_id, c.workspace_id, c.user_id
        from homed h join profiles c on c.parent_profile_id = h.id
        union
        select h.id, c.id, coalesce(d.workspace_id, c.workspace_id), c.user_id
        from homed h
        join property_defs d
          on (d.target_profile_id = h.id or h.id = any(d.target_profile_ids))
          and d.workspace_id is distinct from ${workspaceId}
        join profiles c on c.id = d.profile_id
      ),
      used(kind_id, space_id, person_id) as (
        (
          select h.id, e.workspace_id, e.user_id
          from homed h join entities e on e.profile_id = h.id
          where e.workspace_id is distinct from ${workspaceId}
          union
          select h.id, null::uuid, f.user_id
          from homed h join entity_facets f on f.profile_id = h.id
          union
          select h.id, g.workspace_id, null::text
          from homed h join space_access g
            on g.object_type = 'profile' and g.object_id = h.id
          where g.workspace_id <> ${workspaceId}
          union
          select h.id, d.workspace_id, null::text
          from homed h join property_defs d on d.profile_id = h.id
          where d.workspace_id <> ${workspaceId}
          union
          select h.id, v.workspace_id, v.user_id
          from homed h join views v on h.id = any(v.scope_profile_ids)
          where v.workspace_id is distinct from ${workspaceId}
          union
          select h.id, n.workspace_id, n.person_id
          from homed h join named n on strpos(n.body, '"' || h.slug || '"') > 0
          where n.workspace_id is distinct from ${workspaceId}
            and h.profile_kind = 'kind' and h.entity_scope = 'pod'
            and not exists (
              select 1 from profiles o
              where o.slug = h.slug and o.id <> h.id and o.is_active
                and (o.workspace_id = n.workspace_id
                  or o.scope in ('system', 'shared'))
            )
          union
          select r.kind_id, r.workspace_id, r.user_id
          from refs r where r.workspace_id is distinct from ${workspaceId}
        )
        union
        select r.kind_id, u.space_id, u.person_id
        from used u join refs r on r.by_id = u.kind_id
      )
      select u.kind_id, s.id as space_id,
        (h.profile_kind = 'kind' or exists (
          select 1 from space_access g
          where g.object_type = 'profile' and g.object_id = h.id
            and g.workspace_id = s.id
        )) as may_home
      from used u
      join homed h on h.id = u.kind_id
      left join lateral (
        select w.id, w.archived_at, w.created_at
        from workspaces w
        cross join lateral (
          select coalesce(
            u.person_id,
            (select owner_id from workspaces where id = ${workspaceId})
          ) as id
        ) person
        where w.id <> ${workspaceId}
          and case when u.space_id is not null then w.id = u.space_id
            else w.owner_id = person.id or exists (
              select 1 from workspace_members m
              where m.workspace_id = w.id and m.user_id = person.id
            ) end
        order by w.archived_at is not null,
          w.system_slug is not null,
          w.owner_id = person.id desc, w.created_at, w.id
        limit 1
      ) s on true
      where u.space_id is null or s.id is not null
      order by u.space_id is null, s.archived_at is not null, s.created_at, s.id`)
  );
  const spacesOf = new Map<string, string[]>();
  for (const row of rows) {
    const spaces = spacesOf.get(row.kind_id) ?? [];
    if (row.space_id && row.may_home && !spaces.includes(row.space_id)) {
      spaces.push(row.space_id);
    }
    spacesOf.set(row.kind_id, spaces);
  }
  return spacesOf;
}

/**
 * The space's relation types that a kept kind's fields and links use follow
 * the kind to its new home (else the link is dropped with the space). Where
 * that slug already exists there, or pod-wide, they use that one instead.
 */
async function keepRelationDefs(
  tx: any,
  workspaceId: string,
  keptIds: string[]
): Promise<void> {
  const defs = rowsOf<{ id: string; home: string; existing: string | null }>(
    await tx.execute(sql`
      select distinct on (rd.id) rd.id, p.workspace_id as home,
        (select o.id from relation_defs o
         where o.slug = rd.slug and o.id <> rd.id
           and (o.workspace_id = p.workspace_id or o.workspace_id is null)
         order by o.workspace_id is null limit 1) as existing
      from relation_defs rd
      join profiles p on p.id in ${keptIds}
      where rd.workspace_id = ${workspaceId}
        and (
          exists (
            select 1 from property_defs d
            where d.relation_def_id = rd.id and d.profile_id = p.id
              and d.workspace_id is distinct from ${workspaceId}
          )
          or exists (
            select 1 from profile_relations r
            where r.relation_def_id = rd.id
              and p.id in (r.source_profile_id, r.target_profile_id)
              and not exists (
                select 1 from profiles x
                where x.id in (r.source_profile_id, r.target_profile_id)
                  and x.workspace_id = ${workspaceId}
              )
          )
        )
      order by rd.id, p.slug`)
  );
  for (const def of defs) {
    if (!def.existing) {
      await tx.execute(sql`
        update relation_defs set workspace_id = ${def.home}
        where id = ${def.id}`);
      continue;
    }
    await tx.execute(sql`
      update property_defs set relation_def_id = ${def.existing}
      where relation_def_id = ${def.id}`);
    await tx.execute(sql`
      update profile_relations r set relation_def_id = ${def.existing}
      where r.relation_def_id = ${def.id} and not exists (
        select 1 from profile_relations o
        where o.source_profile_id = r.source_profile_id
          and o.target_profile_id = r.target_profile_id
          and o.relation_def_id = ${def.existing}
      )`);
  }
}
