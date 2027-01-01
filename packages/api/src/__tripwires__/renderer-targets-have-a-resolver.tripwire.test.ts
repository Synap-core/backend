/**
 * TRIPWIRE — every renderer target can be opened, and what its door writes is
 * what its page reads.
 *
 * A renderer target (`RENDERER_TARGETS`: a kind's records, or one capability,
 * playbook or view) claims slots. The claim is worth something only when
 *   (a) the target is an object `resolveObjectKind` can open — the doors check
 *       a per-object target through that one prober, so a kind it does not
 *       probe could never be bound; and
 *   (b) a binding written through the target's store comes back from the
 *       store's READER (`RENDERER_STORE_READERS`, the same resolution the
 *       desktop's read doors run).
 *
 * The set is DERIVED: it walks `RENDERER_TARGET_KINDS`, never a list typed
 * here, so a new target kind is checked the day it is declared. The writes
 * go through the real services (`setProfileRenderer`, `setCapabilityRenderer`,
 * the attachment store write `replaceDetailCellLook`) on a real PGlite, and
 * the reads through the real resolvers.
 *
 * The failure this exists for: a target declared in the vocabulary (and
 * advertised by `synap_promote_cell_to_renderer`) whose binding the write door
 * refuses, or writes where no reader looks — "built but severed", the class
 * `renderer-binding-scope-reaches-resolver.test.ts` caught once already.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { PROBE_ORDER } from "../services/diagnose/resolve-object-kind.js";
import { setProfileRenderer } from "../services/profiles/set-profile-renderer.js";
import { setCapabilityRenderer } from "../services/capabilities/set-capability-renderer.js";
import { withCapabilityPage } from "../services/capabilities/bind-capability-renderer.js";
import {
  RENDERER_TARGETS,
  RENDERER_TARGET_KINDS,
  isPerObjectBindingKind,
  type PerObjectBindingTargetKind,
  type RendererStore,
  type RendererTarget,
} from "../services/renderers/renderer-targets.js";
import {
  RENDERER_STORE_READERS,
  bindingSubjectKindOf,
  readBoundRenderer,
} from "../services/renderers/renderer-target-checks.js";
import type { RendererSlot } from "../services/profiles/renderer-slots.js";
import {
  anchorWorkspaceId,
  replaceDetailCellLook,
} from "../services/surfaces/attach.js";

const USER = randomUUID();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

/**
 * How each per-object target's object is made, owned by (or visible to) the
 * writer. Keyed by `PerObjectBindingTargetKind`, so a new per-object target
 * does not typecheck here until it says how its object exists.
 */
const OBJECT: Record<
  PerObjectBindingTargetKind,
  (id: string) => Promise<void>
> = {
  playbook: async (id) => {
    await q(
      `insert into playbooks (id, name, created_by, goal_template) values ($1, $2, $3, 'g')`,
      [id, "Renderer target playbook", USER]
    );
  },
  view: async (id) => {
    await q(
      `insert into views (id, name, type, user_id) values ($1, $2, 'kanban', $3)`,
      [id, "Renderer target view", USER]
    );
  },
  automation: async (id) => {
    await q(
      `insert into automations (id, name, workspace_id, status, trigger_type, created_by)
         values ($1, $2, null, 'active', 'event', $3)`,
      [id, "Renderer target automation", USER]
    );
  },
  run: async (id) => {
    const automation = randomUUID();
    await OBJECT.automation(automation);
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, status) values ($1, $2, null, 'completed')`,
      [id, automation]
    );
  },
  // A home's object is a space by default; `home` tests below make a project.
  home: async (id) => {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, "Renderer target space", USER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), id, USER]
    );
  },
  // A document in a space its writer owns: a look is a cell, and a cell lives
  // in a space (the document's).
  document: async (id) => {
    const space = randomUUID();
    await OBJECT.home(space);
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision)
         values ($1, $2, $3, 'Renderer target document', 'markdown', 1, 1)`,
      [id, USER, space]
    );
  },
  // A goal in a project whose space its writer owns: its Home is a cell here.
  track: async (id) => {
    const space = randomUUID();
    await OBJECT.home(space);
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
         values ($1, $2, $3, 'Renderer target goal project', 'active', now(), now())`,
      [project, USER, space]
    );
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'Renderer target goal', 'active')`,
      [id, project, USER]
    );
  },
  // A session in a space its owner is in: its page is a cell here.
  session: async (id) => {
    const space = randomUUID();
    await OBJECT.home(space);
    await q(
      `insert into focus_sessions
         (id, user_id, workspace_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, progress, started_at, updated_at)
       values ($1, $2, $3, 'Renderer target session', 'Have a page', 'active', 'user',
               '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', 0, now(), now())`,
      [id, USER, space]
    );
  },
};

/**
 * How each STORE is written — the apply half of its door, exactly as the
 * door (and its proposal executor) calls it. Keyed by `RendererStore`, so a
 * new store does not typecheck here until it says how it is written.
 */
const WRITE: Record<
  RendererStore,
  (target: RendererTarget, slot: RendererSlot, cellKey: string) => Promise<void>
> = {
  renderer_bindings: async (target, slot, cellKey) => {
    // A per-object target must be an object the writer can open (the write
    // door checks it, `assertRendererBindingTarget`): the writer's own
    // pod-wide playbook, automation or run, or personal view.
    if (target.kind !== "profile") {
      await OBJECT[target.kind as PerObjectBindingTargetKind](target.id);
    }
    await setProfileRenderer({
      userId: USER,
      workspaceId: null,
      // What the door passes (`synap_promote_cell_to_renderer`): the row's
      // subject kind.
      profileSlug: await bindingSubjectKindOf(target, USER),
      subjectId: target.kind === "profile" ? null : target.id,
      slot,
      ref: { kind: "cell", cellKey, props: {} },
      // A personal binding: no role floor to stand up, same store and reader.
      scope: "user",
    });
  },
  // A Home (lane H3): the write door's home alias puts the cell in the
  // scope's `detail` slot. It has no personal rung (founder, 8 Dec 2026): it
  // is written for the space itself, whose owner the writer is (`OBJECT.home`).
  scope_home: async (target, slot, cellKey) => {
    const id = (target as { id: string }).id;
    await OBJECT.home(id);
    await setProfileRenderer({
      userId: USER,
      workspaceId: id,
      // The kind its id opens as: a space here.
      profileSlug: await bindingSubjectKindOf(target, USER),
      subjectId: id,
      slot,
      ref: { kind: "cell", cellKey, props: {} },
      scope: "workspace",
    });
  },
  // A document's look (Look picker slice 3) and a goal's Home: the store write of the surface
  // doors, the cell attached in the document's `detail` slot, in the
  // document's space (`replaceDetailCellLook`, as the aliased per-object
  // doors call it once their gate passed). Never a binding row.
  attaches: async (target, slot, cellKey) => {
    const id = (target as { id: string }).id;
    await OBJECT[target.kind as PerObjectBindingTargetKind](id);
    expect(slot).toBe("detail");
    const anchor = {
      kind: target.kind as "document" | "track" | "session",
      id,
    };
    await replaceDetailCellLook({
      anchor,
      cellKey,
      workspaceId: await anchorWorkspaceId(anchor),
      ownerUserId: USER,
    });
  },
  capability_pages: async (target, slot, cellKey) => {
    const id = (target as { id: string }).id;
    await q(
      `insert into capabilities (id, name, metadata) values ($1, $2, '{}'::jsonb)`,
      [id, "Renderer target capability"]
    );
    await setCapabilityRenderer({
      userId: USER,
      workspaceId: null,
      capabilityId: id,
      pages: withCapabilityPage([], slot, { kind: "cell", cellKey, props: {} }),
      scope: "capability",
    });
  },
};

/** The cell key of the Home attached in a scope's `detail` slot, if any. */
async function detailCellOf(
  kind: "workspace" | "project",
  id: string
): Promise<string | null> {
  const rows = (
    await q(
      `select c.cell_type from links l join cell_instances c on c.id::text = l.to_id
       where l.from_type = $1 and l.from_id = $2 and l.link_type = 'attaches'
         and l.to_type = 'cell_instance' and l.metadata->>'slot' = 'detail'`,
      [kind, id]
    )
  ).rows as Array<{ cell_type: string }>;
  return rows[0]?.cell_type ?? null;
}

function targetFor(
  kind: (typeof RENDERER_TARGET_KINDS)[number]
): RendererTarget {
  return kind === "profile"
    ? { kind, slug: "task" }
    : { kind, id: randomUUID() };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The one production constraint the attachment write's ON CONFLICT names
  // (`idx_links_unique_edge`): a Home lands as an attachment (lane H3), and
  // the generated DDL carries tables, not indexes.
  await h.client!.exec(
    `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'renderer-targets@x.test', 'Renderer targets', 'human')`,
    [USER]
  );
  // A person with no seat reads no pod-wide row (`podReaderWhere`).
  await h.client!.query(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [USER]
  );
});

describe("renderer targets have a resolver", () => {
  it("the derivation is not vacuous: eight targets, four stores", () => {
    expect([...RENDERER_TARGET_KINDS].sort()).toEqual(
      expect.arrayContaining([
        "automation",
        "capability",
        "document",
        "home",
        "playbook",
        "profile",
        "run",
        "view",
      ])
    );
    const stores = new Set(
      RENDERER_TARGET_KINDS.map((k) => RENDERER_TARGETS[k].store)
    );
    expect([...stores].sort()).toEqual([
      "attaches",
      "capability_pages",
      "renderer_bindings",
      "scope_home",
    ]);
  });

  it.each(RENDERER_TARGET_KINDS)(
    "%s is a kind resolveObjectKind can open",
    (kind) => {
      const openAs: readonly string[] = RENDERER_TARGETS[kind].openAs;
      expect(openAs.length, `${kind} opens as nothing`).toBeGreaterThan(0);
      for (const as of openAs) {
        expect(
          PROBE_ORDER as readonly string[],
          `${kind} resolves as '${as}', which the one id → kind prober never probes: no door can check the object, so nothing can ever be bound to it`
        ).toContain(as);
      }
    }
  );

  it.each(RENDERER_TARGET_KINDS)(
    "%s: what its store's door writes, its store's reader returns",
    async (kind) => {
      const def = RENDERER_TARGETS[kind];
      expect(
        Object.hasOwn(RENDERER_STORE_READERS, def.store),
        `store '${def.store}' has no reader`
      ).toBe(true);
      const slot: RendererSlot = (
        def.slots as readonly RendererSlot[]
      ).includes("detail")
        ? "detail"
        : def.slots[0]!;
      const target = targetFor(kind);
      const cellKey = `generated:${kind}-page`;

      // Nothing bound yet: the reader says so (not a fallback ref).
      expect(
        await readBoundRenderer({
          target,
          slot,
          userId: USER,
          workspaceId: null,
        })
      ).toBeNull();

      await WRITE[def.store](target, slot, cellKey);

      const bound = await readBoundRenderer({
        target,
        slot,
        userId: USER,
        workspaceId: null,
      });
      expect(bound?.ref).toMatchObject({ kind: "cell", cellKey });
      if (target.kind === "home") {
        // The ONE Home store (lane H3): the cell attached in the scope's
        // `detail` slot, never a binding row.
        expect(await detailCellOf("workspace", target.id)).toBe(cellKey);
        expect(
          (
            await q(
              `select count(*)::int as n from renderer_bindings where subject_id = $1`,
              [target.id]
            )
          ).rows[0]
        ).toEqual({ n: 0 });
      }
      if (target.kind === "document") {
        // The document's look is ONE store, its attached `detail` cell,
        // never a binding row.
        expect(
          (
            await q(
              `select c.cell_type from links l join cell_instances c on c.id::text = l.to_id
               where l.from_type = 'document' and l.from_id = $1 and l.link_type = 'attaches'
                 and l.metadata->>'slot' = 'detail'`,
              [target.id]
            )
          ).rows
        ).toEqual([{ cell_type: cellKey }]);
        expect(
          (
            await q(
              `select count(*)::int as n from renderer_bindings where subject_id = $1`,
              [target.id]
            )
          ).rows[0]
        ).toEqual({ n: 0 });
      }
    }
  );

  // `document` is ALSO an entity kind's slug on real pods (the founder's pod
  // has one, pod-wide): the document target must never capture it. Its
  // whole-kind bindings keep being written and cleared; a document's own id
  // is not a subject of `renderer_bindings` (whole-kind only), so no row
  // lands where no reader looks.
  it("the entity kind `document` keeps its whole-kind bindings: the document target never captures the subject kind", async () => {
    const live = async () =>
      (
        await q(
          `select count(*)::int as n from renderer_bindings
             where subject_kind = 'document' and subject_id is null and user_id = $1 and revoked_at is null`,
          [USER]
        )
      ).rows[0];
    await setProfileRenderer({
      userId: USER,
      workspaceId: null,
      profileSlug: "document",
      subjectId: null,
      slot: "card",
      ref: { kind: "cell", cellKey: "generated:document-card", props: {} },
      scope: "user",
    });
    expect(await live()).toEqual({ n: 1 });
    expect(
      await readBoundRenderer({
        target: { kind: "profile", slug: "document" },
        slot: "card",
        userId: USER,
        workspaceId: null,
      })
    ).toMatchObject({
      ref: { kind: "cell", cellKey: "generated:document-card" },
    });
    // And cleared.
    await setProfileRenderer({
      userId: USER,
      workspaceId: null,
      profileSlug: "document",
      subjectId: null,
      slot: "card",
      ref: null,
      scope: "user",
    });
    expect(await live()).toEqual({ n: 0 });
    // A document's own id is no subject of the binding table.
    const doc = randomUUID();
    await OBJECT.document(doc);
    await expect(
      setProfileRenderer({
        userId: USER,
        workspaceId: null,
        profileSlug: "document",
        subjectId: doc,
        slot: "detail",
        ref: { kind: "cell", cellKey: "generated:report", props: {} },
        scope: "user",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (
        await q(
          `select count(*)::int as n from renderer_bindings where subject_id = $1`,
          [doc]
        )
      ).rows[0]
    ).toEqual({ n: 0 });
  });

  it("a project's Home lands in the project's detail slot, never a binding; no personal Home; a project's id is never a space's Home", async () => {
    const space = randomUUID();
    await OBJECT.home(space);
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
       values ($1, $2, $3, 'Renderer target project', 'active', now(), now())`,
      [project, USER, space]
    );
    const target = { kind: "home" as const, id: project };
    expect(await bindingSubjectKindOf(target, USER)).toBe("project");
    await setProfileRenderer({
      userId: USER,
      workspaceId: space,
      profileSlug: "project",
      subjectId: project,
      slot: "detail",
      ref: { kind: "cell", cellKey: "generated:project-home", props: {} },
      scope: "workspace",
    });
    expect(
      (
        await q(
          `select count(*)::int as n from renderer_bindings where subject_id = $1 and revoked_at is null`,
          [project]
        )
      ).rows[0]
    ).toEqual({ n: 0 });
    expect(await detailCellOf("project", project)).toBe(
      "generated:project-home"
    );
    // `home` itself is no subject kind: a person's own kind named "home"
    // stays a whole-kind profile binding.
    expect(isPerObjectBindingKind("home")).toBe(false);
    // No personal Home (refused by design, not by accident).
    await expect(
      setProfileRenderer({
        userId: USER,
        workspaceId: space,
        profileSlug: "project",
        subjectId: project,
        slot: "detail",
        ref: { kind: "cell", cellKey: "generated:project-home", props: {} },
        scope: "user",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // A project's id is never a space's Home.
    await expect(
      setProfileRenderer({
        userId: USER,
        workspaceId: space,
        profileSlug: "workspace",
        subjectId: project,
        slot: "detail",
        ref: { kind: "cell", cellKey: "generated:project-home", props: {} },
        scope: "workspace",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a per-object binding answers for THAT object only", async () => {
    const one = { kind: "playbook" as const, id: randomUUID() };
    const other = { kind: "playbook" as const, id: randomUUID() };
    await WRITE.renderer_bindings(one, "detail", "generated:one-playbook");
    expect(
      await readBoundRenderer({
        target: other,
        slot: "detail",
        userId: USER,
        workspaceId: null,
      })
    ).toBeNull();
  });
});
