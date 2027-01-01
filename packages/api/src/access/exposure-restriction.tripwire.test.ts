/**
 * TRIPWIRE — portal-floor substrate: `exposureRelationTypes` restriction.
 *
 * Three proofs, all at the compiled-SQL level (PgDialect — the same technique as
 * two-user-floor.test.ts; the api unit suite runs without a seeded DB, and the
 * bound relation-type params ARE the admission set of the floor's exposure
 * branch: a row only enters through `relations.type IN (<params>)`).
 *
 *   1. DEFAULT PRESERVATION — with NO `exposureRelationTypes` option, the
 *      compiled `accessScopeWhere` SQL + params are BYTE-IDENTICAL to the
 *      pre-change baseline (captured from the tree at 84c4f368, before the
 *      param existed). Every existing caller passes no option, so this is the
 *      proof they are all behavior-preserving.
 *
 *      BASELINES RE-CAPTURED when the guest floor landed. Exactly three
 *      fragments moved, every other byte unchanged (token diff OLD vs NEW,
 *      params normalised):
 *        (a) the pod-personal branch gained an appended `and not (<guest>)`
 *            conjunct (`podGuestWhere`: a guest role AND no participation);
 *        (b) the workspace union's two POD-LEVEL branches (`workspace_id is
 *            null`, pod-visible workspaces) moved under ONE reader gate
 *            (`podReaderWhere`: participant, or known non-guest user);
 *        (c) the exposure anchors split by role: member anchors carry
 *            `role IS DISTINCT FROM 'guest'`, and a third branch admits
 *            `visible_to` edges on `role = 'guest'` anchors.
 *      RE-CAPTURED again for 0357 (founder Q-B1): each `pod_members` probe
 *      gained `and "pod_members"."removed_at" is null` (`livePodMemberWhere`:
 *      a removed person's row is not membership). No param moved.
 *      RE-CAPTURED for link state (W2a): each exposure-anchor subquery on
 *      `relations` gained `and ("relations"."state" = $n and
 *      "relations"."replaced_by_link_id" is null)` (`liveRelationWhere`), the
 *      only new fragment, with its `'active'` param; later params shift.
 *      RE-CAPTURED when agents came to act through their person: each
 *      membership probe keyed on the caller (`workspace_members` /
 *      `project_members` `user_id`) became `user_id in
 *      (<membershipHolderIds>)`: an agent maps to its person, anyone else
 *      to itself (three bound copies of the id per probe). The pod-level
 *      reader probes did not move.
 *      RE-CAPTURED when a space open to the pod became its members' to read:
 *      the two pod-level branches no longer share one gate. `workspace_id is
 *      null` keeps the reader gate; the open spaces ask `wholePodReaderWhere`
 *      (a member of the pod, or its owner or an admin). Token diff: that gate
 *      and two brackets, seven params per occurrence.
 *      RE-CAPTURED when who owns a space got one rule: each `owner_id` probe
 *      carries `ownsSpaceWhere`'s condition on the seats. No param moved.
 *      RE-CAPTURED when a person with no seat stopped being a pod reader
 *      (founder, 26 Dec 2026): in each `podReaderWhere`, "a known user" became
 *      "holds a project seat, or is not a human", the user-type probe reading
 *      its own alias of `users` (`reader_user`), with main's own words (`IS
 *      DISTINCT FROM 'human'`). One more copy of the caller's id per reader
 *      gate.
 *   2. RESTRICTION — a floor restricted to `["visible_to"]` admits exposure
 *      ONLY through visible_to edges: `belongs_to_project` is absent from the
 *      bound params, so a row whose only path is a belongs_to_project edge
 *      cannot satisfy the predicate; with default options both types are bound
 *      and the same row IS admitted.
 *   3. ACCESS-CONTEXT THREADING — an AccessContext carrying the restriction
 *      pins it through the registry (scopedDb) predicate for entities AND
 *      documents, and the restriction survives `withLens`/`withProjectLens`.
 *
 * Plus the narrow-only guard: off-whitelist or empty restrictions throw.
 */

import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { entities, documents } from "@synap/database/schema";
import {
  accessScopeWhere,
  VISIBLE_TO,
  BELONGS_TO_PROJECT,
  type ExposureRelationType,
} from "../utils/project-scope.js";
import { AccessContext, scopedDb } from "./index.js";

const dialect = new PgDialect();
const compile = (sql: SQL) => dialect.sqlToQuery(sql);

const entityArgs = {
  workspaceIdColumn: entities.workspaceId,
  entityIdColumn: entities.id,
  ownerColumn: entities.userId,
  userId: "user-A",
} as const;

// ── Pre-change baselines (captured at 84c4f368, BEFORE the param existed) ────
// Representative calls: bare floor, and the fully-lensed shape (workspace +
// project lens) that entities.list / the registry produce.
const BASELINE_BARE_SQL =
  '((("entities"."workspace_id" is null and "entities"."user_id" = $1) and not (exists (select 1 from "project_members" where ("project_members"."user_id" = $2 and "project_members"."role" = $3)) and not (exists (select 1 from "pod_members" where ("pod_members"."user_id" = $4 and "pod_members"."removed_at" is null)) or exists (select 1 from "workspace_members" where "workspace_members"."user_id" = $5) or exists (select 1 from "workspaces" where ("workspaces"."owner_id" = $6 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id"))))))) or ("entities"."workspace_id" is not null and ("entities"."workspace_id"::uuid in (select "workspace_id" from "workspace_members" where "workspace_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $7 AND u.user_type = \'agent\' UNION ALL SELECT $8 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $9 AND a.user_type = \'agent\'))) or "entities"."workspace_id"::uuid in (select "id" from "workspaces" where ("workspaces"."owner_id" = $10 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id")))) or (((exists (select 1 from "pod_members" where ("pod_members"."user_id" = $11 and "pod_members"."removed_at" is null)) or exists (select 1 from "workspace_members" where "workspace_members"."user_id" = $12) or exists (select 1 from "workspaces" where ("workspaces"."owner_id" = $13 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id"))))) or (not exists (select 1 from "project_members" where ("project_members"."user_id" = $14 and "project_members"."role" = $15)) and (exists (select 1 from "project_members" where "project_members"."user_id" = $16) or exists (select 1 from "users" "reader_user" where ("reader_user"."id" = $17 and "reader_user"."user_type" IS DISTINCT FROM \'human\'))))) and "entities"."workspace_id" is null) or ((exists (select 1 from "pod_members" where ("pod_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $18 AND u.user_type = \'agent\' UNION ALL SELECT $19 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $20 AND a.user_type = \'agent\')) and "pod_members"."removed_at" is null)) or exists (select "workspace_members"."id" from "workspace_members" inner join "workspaces" on "workspaces"."id" = "workspace_members"."workspace_id" where (("workspace_members"."user_id" = $21 and "workspace_members"."role" in ($22, $23)) and ("workspaces"."system_slug" = $24 and "workspaces"."archived_at" is null)))) and "entities"."workspace_id"::uuid in (select "id" from "workspaces" where "workspaces"."settings"->>\'workspaceVisibility\' IN (\'pod_visible\',\'pod_joinable\'))))) or ("entities"."id" in (select "project_id" from "project_members" where ("project_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $25 AND u.user_type = \'agent\' UNION ALL SELECT $26 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $27 AND a.user_type = \'agent\')) and "project_members"."role" IS DISTINCT FROM $28)) or "entities"."id" in (select "source_entity_id" from "relations" where ("relations"."type" in ($29, $30) and "relations"."target_entity_id" in (select "project_id" from "project_members" where ("project_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $31 AND u.user_type = \'agent\' UNION ALL SELECT $32 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $33 AND a.user_type = \'agent\')) and "project_members"."role" IS DISTINCT FROM $34)) and ("relations"."state" = $35 and "relations"."replaced_by_link_id" is null))) or "entities"."id" in (select "source_entity_id" from "relations" where ("relations"."type" in ($36) and "relations"."target_entity_id" in (select "project_id" from "project_members" where ("project_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $37 AND u.user_type = \'agent\' UNION ALL SELECT $38 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $39 AND a.user_type = \'agent\')) and "project_members"."role" = $40)) and ("relations"."state" = $41 and "relations"."replaced_by_link_id" is null)))))';
const BASELINE_BARE_PARAMS = [
  "user-A",
  "user-A",
  "guest",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "owner",
  "admin",
  "pod-admin",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "belongs_to_project",
  "visible_to",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "active",
  "visible_to",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "active",
];
const BASELINE_LENSED_SQL =
  '(((("entities"."workspace_id" is null and "entities"."user_id" = $1) and not (exists (select 1 from "project_members" where ("project_members"."user_id" = $2 and "project_members"."role" = $3)) and not (exists (select 1 from "pod_members" where ("pod_members"."user_id" = $4 and "pod_members"."removed_at" is null)) or exists (select 1 from "workspace_members" where "workspace_members"."user_id" = $5) or exists (select 1 from "workspaces" where ("workspaces"."owner_id" = $6 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id"))))))) or ("entities"."workspace_id" is not null and ("entities"."workspace_id"::uuid in (select "workspace_id" from "workspace_members" where "workspace_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $7 AND u.user_type = \'agent\' UNION ALL SELECT $8 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $9 AND a.user_type = \'agent\'))) or "entities"."workspace_id"::uuid in (select "id" from "workspaces" where ("workspaces"."owner_id" = $10 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id")))) or (((exists (select 1 from "pod_members" where ("pod_members"."user_id" = $11 and "pod_members"."removed_at" is null)) or exists (select 1 from "workspace_members" where "workspace_members"."user_id" = $12) or exists (select 1 from "workspaces" where ("workspaces"."owner_id" = $13 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id"))))) or (not exists (select 1 from "project_members" where ("project_members"."user_id" = $14 and "project_members"."role" = $15)) and (exists (select 1 from "project_members" where "project_members"."user_id" = $16) or exists (select 1 from "users" "reader_user" where ("reader_user"."id" = $17 and "reader_user"."user_type" IS DISTINCT FROM \'human\'))))) and "entities"."workspace_id" is null) or ((exists (select 1 from "pod_members" where ("pod_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $18 AND u.user_type = \'agent\' UNION ALL SELECT $19 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $20 AND a.user_type = \'agent\')) and "pod_members"."removed_at" is null)) or exists (select "workspace_members"."id" from "workspace_members" inner join "workspaces" on "workspaces"."id" = "workspace_members"."workspace_id" where (("workspace_members"."user_id" = $21 and "workspace_members"."role" in ($22, $23)) and ("workspaces"."system_slug" = $24 and "workspaces"."archived_at" is null)))) and "entities"."workspace_id"::uuid in (select "id" from "workspaces" where "workspaces"."settings"->>\'workspaceVisibility\' IN (\'pod_visible\',\'pod_joinable\'))))) or ("entities"."id" in (select "project_id" from "project_members" where ("project_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $25 AND u.user_type = \'agent\' UNION ALL SELECT $26 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $27 AND a.user_type = \'agent\')) and "project_members"."role" IS DISTINCT FROM $28)) or "entities"."id" in (select "source_entity_id" from "relations" where ("relations"."type" in ($29, $30) and "relations"."target_entity_id" in (select "project_id" from "project_members" where ("project_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $31 AND u.user_type = \'agent\' UNION ALL SELECT $32 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $33 AND a.user_type = \'agent\')) and "project_members"."role" IS DISTINCT FROM $34)) and ("relations"."state" = $35 and "relations"."replaced_by_link_id" is null))) or "entities"."id" in (select "source_entity_id" from "relations" where ("relations"."type" in ($36) and "relations"."target_entity_id" in (select "project_id" from "project_members" where ("project_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $37 AND u.user_type = \'agent\' UNION ALL SELECT $38 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $39 AND a.user_type = \'agent\')) and "project_members"."role" = $40)) and ("relations"."state" = $41 and "relations"."replaced_by_link_id" is null))))) and ("entities"."workspace_id" = $42 and ("entities"."workspace_id"::uuid in (select "workspace_id" from "workspace_members" where "workspace_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $43 AND u.user_type = \'agent\' UNION ALL SELECT $44 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $45 AND a.user_type = \'agent\'))) or "entities"."workspace_id"::uuid in (select "id" from "workspaces" where ("workspaces"."owner_id" = $46 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id")))) or (((exists (select 1 from "pod_members" where ("pod_members"."user_id" = $47 and "pod_members"."removed_at" is null)) or exists (select 1 from "workspace_members" where "workspace_members"."user_id" = $48) or exists (select 1 from "workspaces" where ("workspaces"."owner_id" = $49 and (NOT EXISTS (SELECT 1 FROM workspace_members os JOIN users ou ON ou.id = os.user_id WHERE os.workspace_id = "workspaces"."id" AND os.role = \'owner\' AND ou.user_type <> \'agent\') OR EXISTS (SELECT 1 FROM workspace_members ns WHERE ns.workspace_id = "workspaces"."id" AND ns.role = \'owner\' AND ns.user_id = "workspaces"."owner_id"))))) or (not exists (select 1 from "project_members" where ("project_members"."user_id" = $50 and "project_members"."role" = $51)) and (exists (select 1 from "project_members" where "project_members"."user_id" = $52) or exists (select 1 from "users" "reader_user" where ("reader_user"."id" = $53 and "reader_user"."user_type" IS DISTINCT FROM \'human\'))))) and "entities"."workspace_id" is null) or ((exists (select 1 from "pod_members" where ("pod_members"."user_id" in (SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = $54 AND u.user_type = \'agent\' UNION ALL SELECT $55 WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = $56 AND a.user_type = \'agent\')) and "pod_members"."removed_at" is null)) or exists (select "workspace_members"."id" from "workspace_members" inner join "workspaces" on "workspaces"."id" = "workspace_members"."workspace_id" where (("workspace_members"."user_id" = $57 and "workspace_members"."role" in ($58, $59)) and ("workspaces"."system_slug" = $60 and "workspaces"."archived_at" is null)))) and "entities"."workspace_id"::uuid in (select "id" from "workspaces" where "workspaces"."settings"->>\'workspaceVisibility\' IN (\'pod_visible\',\'pod_joinable\'))))) and ("entities"."id" in ($61) or "entities"."id" in (select "source_entity_id" from "relations" where ("relations"."type" in ($62, $63) and "relations"."target_entity_id" in ($64) and ("relations"."state" = $65 and "relations"."replaced_by_link_id" is null)))))';
const BASELINE_LENSED_PARAMS = [
  "user-A",
  "user-A",
  "guest",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "owner",
  "admin",
  "pod-admin",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "belongs_to_project",
  "visible_to",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "active",
  "visible_to",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "active",
  "ws-1",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "guest",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "user-A",
  "owner",
  "admin",
  "pod-admin",
  "proj-1",
  "belongs_to_project",
  "visible_to",
  "proj-1",
  "active",
];

describe("default preservation — no option => byte-identical to pre-change SQL", () => {
  it("bare call (no lenses) compiles to the exact pre-change SQL + params", () => {
    const q = compile(accessScopeWhere(entityArgs));
    expect(q.sql).toBe(BASELINE_BARE_SQL);
    expect(q.params).toEqual(BASELINE_BARE_PARAMS);
  });

  it("lensed call (workspace + project lens) compiles to the exact pre-change SQL + params", () => {
    const q = compile(
      accessScopeWhere({
        ...entityArgs,
        workspaceLens: "ws-1",
        projectLens: "proj-1",
      })
    );
    expect(q.sql).toBe(BASELINE_LENSED_SQL);
    expect(q.params).toEqual(BASELINE_LENSED_PARAMS);
  });

  it("explicitly passing the full whitelist is also identical to the default", () => {
    const q = compile(
      accessScopeWhere({
        ...entityArgs,
        exposureRelationTypes: [BELONGS_TO_PROJECT, VISIBLE_TO],
      })
    );
    expect(q.sql).toBe(BASELINE_BARE_SQL);
    expect(q.params).toEqual(BASELINE_BARE_PARAMS);
  });
});

describe("restriction — a visible_to-only floor does NOT admit belongs_to_project rows", () => {
  // The floor's exposure branch admits a row ONLY if it carries an edge whose
  // type is IN the bound param set (see exposedByAnyAnchorSubquery:
  // `relations.type in (...)`). So the bound params ARE the admission set.
  it("default floor binds BOTH exposure types — a belongs_to_project row IS admitted", () => {
    const q = compile(accessScopeWhere(entityArgs));
    expect(q.params).toContain(BELONGS_TO_PROJECT);
    expect(q.params).toContain(VISIBLE_TO);
  });

  it("restricted floor binds ONLY visible_to — the same belongs_to_project row is NOT admitted", () => {
    const q = compile(
      accessScopeWhere({ ...entityArgs, exposureRelationTypes: [VISIBLE_TO] })
    );
    // Exact bound-param set: the member branch's (belongs_to_project,
    // visible_to) pair collapses to visible_to alone — nothing else about the
    // floor moves (the guest branch was visible_to-only already).
    expect(q.params).toEqual([
      "user-A",
      "user-A",
      "guest",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "guest",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "user-A",
      "owner",
      "admin",
      "pod-admin",
      "user-A",
      "user-A",
      "user-A",
      "guest",
      "visible_to",
      "user-A",
      "user-A",
      "user-A",
      "guest",
      "active",
      "visible_to",
      "user-A",
      "user-A",
      "user-A",
      "guest",
      "active",
    ]);
    expect(q.sql).toContain('"relations"."type" in ($29)');
    expect(q.params).not.toContain(BELONGS_TO_PROJECT);
  });

  it("the restriction may only narrow: off-whitelist or empty lists throw", () => {
    expect(() =>
      accessScopeWhere({
        ...entityArgs,
        exposureRelationTypes: ["mentions" as ExposureRelationType],
      })
    ).toThrow(/only narrow/);
    expect(() =>
      accessScopeWhere({ ...entityArgs, exposureRelationTypes: [] })
    ).toThrow(/must not be empty/);
  });
});

describe("AccessContext threading — a constructed context pins the restriction", () => {
  const guest = AccessContext.operator({ userId: "guest-1" });
  const restricted = guest.withExposureRelationTypes([VISIBLE_TO]);

  it("default context: registry predicate binds both exposure types (entities + documents)", () => {
    for (const table of [entities, documents]) {
      const q = compile(scopedDb(guest).predicate(table)!);
      expect(q.params).toContain(BELONGS_TO_PROJECT);
      expect(q.params).toContain(VISIBLE_TO);
    }
  });

  it("restricted context: registry predicate binds ONLY visible_to (entities + documents)", () => {
    for (const table of [entities, documents]) {
      const q = compile(scopedDb(restricted).predicate(table)!);
      expect(q.params).toContain(VISIBLE_TO);
      expect(q.params).not.toContain(BELONGS_TO_PROJECT);
    }
  });

  it("the restriction survives withLens / withProjectLens (copy methods carry it)", () => {
    const lensed = restricted.withLens("ws-1").withProjectLens("proj-1");
    expect(lensed.exposureRelationTypes).toEqual([VISIBLE_TO]);
    const q = compile(scopedDb(lensed).predicate(entities)!);
    const count = (t: string) => q.params.filter((x) => x === t).length;
    // Default lensed shape binds belongs_to_project TWICE (floor + project-lens
    // arm — see BASELINE_LENSED_PARAMS). With the restriction threaded through
    // the copy methods, the FLOOR occurrence is gone; only the LENS arm keeps
    // it — and a lens only narrows (ANDed with the restricted floor), so it
    // can never re-admit a row whose sole path is a belongs_to_project edge.
    // visible_to is bound THREE times since the guest floor: the member-anchor floor
    // branch, the guest-anchor floor branch, and the lens arm.
    expect(count(BELONGS_TO_PROJECT)).toBe(1);
    expect(count(VISIBLE_TO)).toBe(3);
  });
});
