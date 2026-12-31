/**
 * POD-SHARED FLOOR — Wave 2 (Membership → Visibility) tripwire, narrowed by
 * founder decision B (2026-09-27): a pod-wide facet shares its entity only with
 * a pod member in a space the facet's ROLE is granted to — row-level proof in
 * `shared-role-visibility.pglite.test.ts`.
 *
 * Wave 1 created `pod_members` + a DORMANT `podMemberWhere`. Wave 2 wires it into
 * a NEW `podShared` floor branch so that under the POD lens (`workspaceLens:
 * null`, i.e. `scope: "pod"`) a pod member sees another member's pod-wide
 * entities that are EXPLICITLY SHARED — shared meaning "carries a live pod-wide
 * (`workspace_id IS NULL`) facet", the pod-level twin of "a facet in workspace W
 * is shared with W's members".
 *
 * DB-FREE, like the sibling access suites (two-user-floor / pod-members): the
 * predicate is compiled with PgDialect and asserted structurally. That proves the
 * three properties the widening must have — the presence gate bound to the
 * CALLER, an explicit-facet requirement, and a `workspace_id IS NULL` guard on
 * every branch that mentions the facet subquery — which is exactly what makes
 * (a)/(b)/(c) below true at runtime. It does NOT execute Postgres, so it cannot
 * observe row-level results; the runtime claim rests on those bound terms.
 */

import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { entities } from "@synap/database/schema";
import { accessScopeWhere } from "../utils/project-scope.js";
import { podMemberPersonWhere } from "@synap/database";
import { podParticipantWhere } from "../utils/user-visible-where.js";
import { presentParticipantWhere } from "@synap/database";

const dialect = new PgDialect();
const compile = (sql: SQL) => dialect.sqlToQuery(sql);

const A = "user-A";
const B = "user-B";

/** The `entities` rule, verbatim from access/registry.ts (facetLens: true). */
const entityScope = (
  userId: string,
  workspaceLens: string | null | undefined
) =>
  accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    workspaceLens,
    facetLens: true,
  });

describe("podShared floor — pod members see pod-wide SHARED entities (Wave 2)", () => {
  it("(a) under scope:pod the shared branch asks that the CALLER be present in the pod", () => {
    const q = compile(entityScope(B, null));
    const sql = q.sql.toLowerCase();

    // The membership fact — an EXISTS over pod_members…
    expect(sql).toContain("pod_members");
    expect(sql).toContain("exists");
    // …and it is the pod-wide FACET subquery that gates which rows it applies to,
    // so B sees A's pod-wide entity only when A explicitly attached a pod-wide role.
    expect(sql).toContain("entity_facets");
    expect(sql).toContain('"deleted_at" is null');

    // Decision B (2026-09-27): the facet must ALSO wear a role granted to a
    // space the caller belongs to (`space_access` is in the arm), and the caller
    // must be a present participant. That gate is compared with the text its own
    // builder renders for the CALLER; who it lets through is asked of a database
    // in `seat-sees-shared-roles.pglite.test.ts`, the pod lens included.
    expect(sql).toContain("space_access");
    const norm = (s: string) => s.toLowerCase().replace(/\$\d+/g, "$");
    const gate = compile(presentParticipantWhere(B));
    expect(gate.params.filter((p) => String(p).startsWith("user-"))).toContain(
      B
    );
    const arm = norm(q.sql).split('"entity_facets"."profile_id" in (')[1] ?? "";
    expect(arm).toContain(
      ` and ${norm(gate.sql)}) and "entity_facets"."deleted_at" is null`
    );
    // Every USER id bound anywhere in the predicate is B's own — B's predicate
    // never carries A's. (The other params are relation-type literals.)
    const userParams = q.params.filter(
      (p) => typeof p === "string" && p.startsWith("user-")
    );
    expect(new Set(userParams)).toEqual(new Set([B]));
    expect(q.params).not.toContain(A);
  });

  it("(b) the pod branch never admits a workspace-scoped row — it is guarded by workspace_id IS NULL", () => {
    const podLens = compile(entityScope(B, null)).sql.toLowerCase();

    // Under the pod lens the narrow is `(podPersonal OR podShared)`, and BOTH
    // disjuncts require a NULL workspace. Split on the facet subquery: the text
    // that introduces it must be preceded by the null-workspace guard, i.e. the
    // predicate contains no facet reference that is not inside a null-workspace
    // conjunction. Structural proxy: the guard appears at least as many times as
    // the entity-facet subquery does.
    const nullWsGuards = (
      podLens.match(/"entities"\."workspace_id" is null/g) ?? []
    ).length;
    const facetRefs = (podLens.match(/from "entity_facets"/g) ?? []).length;
    expect(facetRefs).toBeGreaterThan(0);
    expect(nullWsGuards).toBeGreaterThanOrEqual(facetRefs);

    // A workspace LENS is unchanged by Wave 2 in the pod dimension: it still
    // binds the lens workspace, so workspace-private data is not widened.
    const wsLens = compile(entityScope(B, "ws-1"));
    expect(wsLens.params).toContain("ws-1");
  });

  it("(c) a non-member is failed CLOSED by construction — membership is an EXISTS, never a constant TRUE", () => {
    const qB = compile(entityScope(B, null));
    // The membership term is parameterised on the caller; for a user with no
    // pod_members row the EXISTS is FALSE, so the podShared disjunct contributes
    // nothing and the narrow collapses back to the owner floor. There is no
    // literal `true` short-circuit in the emitted SQL.
    expect(qB.sql.toLowerCase()).not.toMatch(/\btrue\b/);
    expect(qB.params).toEqual(expect.arrayContaining([B]));
  });

  it("is OPT-IN: with facetLens off (documents et al.) the pod lens stays owner-only", () => {
    const q = compile(
      accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId: B,
        workspaceLens: null,
        // facetLens omitted → default false
      })
    );
    const sql = q.sql.toLowerCase();
    // Since Sites W2 the floor carries the AUDIENCE probes (the guest gate on
    // pod-personal rows, the reader gate on pod-level rows); each embeds the
    // participant probe, which names `pod_members`. Every `pod_members`
    // occurrence must belong to such a probe — none to a pod-SHARED branch.
    // The probe text is derived from `podParticipantWhere` itself (params
    // normalised), then removed; nothing may name `pod_members` after that.
    const norm = (s: string) => s.toLowerCase().replace(/\$\d+/g, "$");
    const probe = norm(compile(podParticipantWhere(B)).sql);
    expect(probe).toContain("pod_members");
    expect(norm(q.sql)).toContain(probe);
    // The open spaces ask for a member of the pod by the same rule.
    const member = norm(compile(podMemberPersonWhere(B)).sql);
    expect(norm(q.sql)).toContain(member);
    expect(
      norm(q.sql).split(probe).join("").split(member).join("")
    ).not.toContain("pod_members");
    expect(sql).not.toContain("entity_facets");
  });

  it("is ADDITIVE — the owner floor survives: the pod lens still admits the caller's own pod-wide rows", () => {
    const q = compile(entityScope(A, null));
    // `podPersonal` = workspace_id IS NULL AND user_id = <caller>.
    expect(q.sql.toLowerCase()).toContain('"user_id" = $');
    expect(q.params).toContain(A);
  });
});
