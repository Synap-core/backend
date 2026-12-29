/**
 * The update preview counts the records a new step requirement makes wait,
 * and names the field labels the template changed, from the apply's own
 * engine pass; after the apply, the pod's waiting-on derivation shows exactly
 * the records counted, and the labels are what the preview said.
 *
 * Real: the create door (`applyTemplate`), the preview
 * (`previewSpaceTemplateUpdate` → the dry-run reconcile → `requirementWaits`
 * → `readRequirementSources`), the update (`applyTemplate` re-sync, the same
 * reconcile accepted), and the waiting-on derivation after it, on PGlite.
 * Stubbed: the catalog read (the filed body is the template), the dependency
 * lookup, the job queue, the event delivery.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
  pendingTemplateDataChanges: async () => [],
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));
vi.mock("../package-dependency-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePackageDependencies: async () => ({
    installed: [],
    composeRequested: false,
    composeTargetWorkspaceId: undefined,
  }),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { applyTemplate } from "../template-apply/index.js";
import { readRequirementSources } from "../status/requirement-sources.js";
import { previewSpaceTemplateUpdate } from "./space-update-preview.js";
import { requirementWaits } from "./requirement-waits.js";
import { spaceUpdatePreviewRows } from "./space-update-preview-rows.js";

const OWNER = randomUUID();
const SLUG = "invoices-preview";
const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const NO_CUSTOMER = {
  kind: "property",
  blockerKey: "no_customer",
  label: "Who it bills",
  property: "customer",
  owner: "you",
};

/** v1: no requirement; v2: `draft` requires a customer, and three fields are renamed. */
const template = (version: "1" | "2") => ({
  workspaceName: "Invoices",
  _meta: { slug: SLUG, version },
  profiles: [
    {
      slug: "invoice",
      displayName: "Invoice",
      properties: [
        { slug: "name", label: "Name", valueType: "string" },
        { slug: "status", label: "Status", valueType: "string" },
        version === "1"
          ? { slug: "customer", label: "Customer", valueType: "string" }
          : {
              slug: "customer",
              label: "Who it bills",
              formerNames: ["Customer"],
              valueType: "string",
            },
        version === "1"
          ? { slug: "note", label: "Note", valueType: "string" }
          : {
              slug: "note",
              label: "Remark",
              formerNames: ["Note"],
              valueType: "string",
            },
        version === "1"
          ? { slug: "ref", label: "Ref", valueType: "string" }
          : {
              slug: "ref",
              label: "Reference",
              formerNames: ["Old ref"],
              valueType: "string",
            },
      ],
      lifecycle: {
        property: "status",
        initialStatus: "draft",
        options: [
          {
            key: "draft",
            label: "Draft",
            category: "open",
            ...(version === "2" ? { requires: [NO_CUSTOMER] } : {}),
          },
          { key: "sent", label: "Sent", category: "active" },
          { key: "paid", label: "Paid", category: "done" },
        ],
      },
    },
  ],
});

const apply = (version: "1" | "2") =>
  applyTemplate({
    definition: template(version) as never,
    actor: { userId: OWNER },
    source: "test",
    identity: {
      packageSlug: SLUG,
      packageVersion: version,
      proposalId: SLUG,
      workspaceName: "Invoices",
    },
  });

let workspaceId = "";
/** The preview read before the update: the field names test reads it too. */
let read: Awaited<ReturnType<typeof previewSpaceTemplateUpdate>> | undefined;
const invoices: string[] = [];
const record = async (status: string, customer?: string) => {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, title, status, properties, created_at, updated_at)
     select $1, $2, $3, p.id, $4, $5, $6::jsonb, now(), now()
       from profiles p where p.slug = 'invoice' limit 1`,
    [
      id,
      OWNER,
      workspaceId,
      `Invoice ${invoices.length + 1}`,
      status,
      JSON.stringify(customer ? { customer } : {}),
    ]
  );
  invoices.push(id);
};
const labelOf = async (slug: string) =>
  (
    await q<{ ui_hints: Record<string, unknown> }>(
      `select d.ui_hints from property_defs d join profiles p on p.id = d.profile_id
        where p.slug = 'invoice' and d.slug = $1`,
      [slug]
    )
  ).map((d) => d.ui_hints);
const preview = () =>
  previewSpaceTemplateUpdate({
    userId: OWNER,
    workspaceId,
    slug: SLUG,
    installedVersion: "1",
    targetVersion: "2",
    body: template("2"),
  });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  workspaceId = (await apply("1")).workspaceId;
  // Three drafts lack a customer, one has it; two sent ones lack it too, in a
  // step that requires nothing.
  for (const customer of [undefined, undefined, undefined, "Acme"])
    await record("draft", customer);
  await record("sent");
  await record("sent");
  // The person names one field themselves.
  await q(
    `update property_defs d set ui_hints = d.ui_hints || '{"displayName":"My note"}'::jsonb
       from profiles p where p.id = d.profile_id and p.slug = 'invoice' and d.slug = 'note'`
  );
}, 120_000);

describe("the update preview: what a new step requirement makes wait", () => {
  it("counts the drafts that lack a customer, and the pod shows exactly them waiting after the apply", async () => {
    const before = await preview();
    read = before;
    expect(before.unread).toBeUndefined();
    expect(before.changes?.requirementsAdded).toEqual([
      {
        kind: "Invoice",
        state: "Draft",
        requirement: "Who it bills",
        waiting: 3,
      },
    ]);
    const card = spaceUpdatePreviewRows(before)!;
    expect(
      card.find((r) => r.path === "updatePreview.requirementsAdded")?.after
    ).toEqual([
      `"Draft" (Invoice) now requires "Who it bills": 3 records wait on it from then on`,
    ]);

    // Nothing waits before the apply: the requirement is not the pod's yet.
    const asks = invoices.map((entityId) => ({ entityId }));
    const waitingOn = async () =>
      [...(await readRequirementSources(OWNER, asks)).values()].filter((l) =>
        l.some(
          (s) => s.kind === "requirement" && s.blockerKey === "no_customer"
        )
      ).length;
    expect(await waitingOn()).toBe(0);

    await apply("2");
    // What the preview counted is what the pod now shows.
    expect(await waitingOn()).toBe(3);
  });
});

describe("the update preview: a count that cannot be made", () => {
  it("says unread, never 0", async () => {
    // The read itself fails (a space id the database refuses). A time limit of
    // 0 is no failure here: PGlite answers before a timer fires.
    const lines = await requirementWaits({
      userId: OWNER,
      workspaceId: "not-a-space-id",
      fields: [
        {
          profile: "invoice",
          slug: "status",
          requiresAdded: [
            {
              key: "sent",
              option: {
                key: "sent",
                label: "Sent",
                category: "active",
                requires: [NO_CUSTOMER],
              },
              blockerKeys: ["no_customer"],
            },
          ],
        },
      ],
      kindName: () => "Invoice",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.waiting).toBeUndefined();
    expect(lines[0]!.unread).toEqual(expect.any(String));
    expect(lines[0]!.unread).not.toBe("");
    // Control: the same ask with time counts the two sent invoices.
    const counted = await requirementWaits({
      userId: OWNER,
      workspaceId,
      fields: [
        {
          profile: "invoice",
          slug: "status",
          requiresAdded: [
            {
              key: "sent",
              option: {
                key: "sent",
                label: "Sent",
                category: "active",
                requires: [NO_CUSTOMER],
              },
              blockerKeys: ["no_customer"],
            },
          ],
        },
      ],
      kindName: () => "Invoice",
    });
    expect(counted[0]).toMatchObject({ waiting: 2 });
    expect(counted[0]!.unread).toBeUndefined();
  });
});

describe("the update preview: field names", () => {
  it("renames only a field that still has a name the template gave it; a person's own is kept", () => {
    expect(
      [...(read?.changes?.labelsChanged ?? [])].sort((a, b) =>
        a.from.localeCompare(b.from)
      )
    ).toEqual([
      {
        kind: "Invoice",
        from: "Customer",
        to: "Who it bills",
        outcome: "follows",
      },
      { kind: "Invoice", from: "My note", to: "Remark", outcome: "kept" },
      { kind: "Invoice", from: "Ref", to: "Reference", outcome: "kept" },
    ]);
  });

  it("after the apply the space holds what the preview said", async () => {
    const [customer] = await labelOf("customer");
    const [note] = await labelOf("note");
    const [ref] = await labelOf("ref");
    expect(customer?.label).toBe("Who it bills");
    expect(note?.displayName).toBe("My note");
    expect(note?.label).toBe("Note");
    expect(ref?.label).toBe("Ref");
  });
});
