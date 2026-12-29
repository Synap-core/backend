/**
 * The other create doors refuse a new VERSION of an existing document, by the
 * rule `synap_create_document` applies (`document-siblings.ts` over
 * `services/document-siblings/`): `synap_create_entity` with a long `content`,
 * `synap_capture` (records' bodies, a plan's `documents[]`, free text) and
 * `synap_create_surface` with body document.
 *
 * Driven through the MCP handlers into the REAL look-up on PGlite. Stubbed:
 * what writes (the hub entity create, the capture graph submit, the capture
 * router, the surface create), so a refusal is "no write was called"; and the
 * reads around a write (receipt, placement, identity, intake).
 *
 * Negative control: return `refusal: null` from `siblingGate` and every
 * refusal case goes red. Not covered: the real writes behind the stubs.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  entities: [] as Array<Record<string, unknown>>,
  graphs: [] as Array<Record<string, unknown>>,
  dryRuns: 0,
  surfaces: [] as Array<{
    actor: Record<string, unknown>;
    input: Record<string, unknown>;
  }>,
  executed: 0,
  proposals: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  h.client ??= new PGlite() as unknown as NonNullable<typeof h.client>;
  const db = drizzle(h.client as unknown as InstanceType<typeof PGlite>, {
    schema,
  });
  return databaseMock(
    importOriginal as () => Promise<Record<string, unknown>>,
    {
      db,
      getDb: async () => db,
      resolveProjectPlacement: async () => ({ projectId: null, rung: null }),
      resolveIdentity: async () => ({
        match: "none",
        candidates: [],
        crossKindCandidates: [],
      }),
    }
  );
});
vi.mock("../../hub-protocol/write-receipt.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildCreateEntityReceipt: async () => ({
    writeReceipt: { state: "pending", proposalId: "p-1" },
    resolution: undefined,
  }),
}));
vi.mock("../../../services/capture-agent/stored-capture-scope.js", () => ({
  readStoredProposalScope: async () => ({
    status: "read",
    scope: { workspaceId: null, projectId: null, sessionId: null },
  }),
}));
vi.mock("../../../services/intake/ensure-intake-session.js", () => ({
  ensureIntakeSession: async () => ({
    sessionId: null,
    status: "none",
    requestedSessionIgnored: false,
  }),
}));
vi.mock("../../../services/intake/record-structure-intake.js", () => ({
  recordStructureIntake: async () => ({
    intake: { status: "none", sourceDocumentIds: [] },
  }),
}));
vi.mock("../../../services/capture-agent/submit-capture-graph.js", () => ({
  dryRunCaptureGraph: async () => {
    h.dryRuns += 1;
    return {
      invalidEntities: [],
      unresolvedProfiles: [],
      relationsFailed: [],
      planProblems: [],
      planSteps: [],
      unmodeledProperties: [],
      entityCount: 1,
      relationCount: 0,
    };
  },
  submitCaptureGraph: async (input: Record<string, unknown>) => {
    h.graphs.push(input);
    return {
      proposalId: "graph-proposal",
      entityCount: 0,
      relationCount: 0,
      applied: false,
      scope: { workspaceId: null, projectId: null, sessionId: null },
      writeReceipt: { state: "pending", proposalId: "graph-proposal" },
    };
  },
}));
vi.mock("../../capture.js", () => ({
  captureRouter: {
    createCaller: () => ({
      structure: async () => ({ proposals: h.proposals, relations: [] }),
      execute: async () => {
        h.executed += 1;
        return { status: "proposed", proposalId: "text-proposal" };
      },
    }),
  },
}));
vi.mock("../../hub-protocol/utils.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createHubProtocolCallerContext: async () => ({}),
}));
vi.mock("../../../services/messaging/open-process-channel.js", () => ({
  newProcessFlowId: () => "flow-1",
  openProcessChannel: async () => ({
    channel: { id: "channel-1" },
    messageIds: ["message-1"],
  }),
}));
vi.mock("../../../services/surfaces/key-binding.js", () => ({
  surfaceKeyRefusal: async () => null,
}));
vi.mock("../../../services/surfaces/create.js", () => ({
  createSurface: async (
    actor: Record<string, unknown>,
    input: Record<string, unknown>
  ) => {
    h.surfaces.push({ actor, input });
    return { status: "proposed", proposalId: "surface-proposal" };
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { buildHandlers } from "./build.js";
import { captureHandlers } from "./capture.js";
import { entityHandlers } from "./entity.js";
import type { McpToolContext } from "./shared.js";

const USER = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();

const TITLE = "Plan: markdown as the write surface, layouts and outputs";
const TITLE_V3 =
  "Plan v3: markdown as the write surface, layouts and outputs (extends plan v2)";
/** Long enough to be stored as a document (600+ characters). */
const BODY = "The plan says what to do. ".repeat(40);
const WHY = "The person asked to keep the first plan as it was sent.";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

interface Reply {
  isError?: boolean;
  status?: string;
  code?: string;
  existing?: Array<{ id: string; title: string; currentVersion: number }>;
  titles?: string[];
  next?: string;
  warnings?: string[];
}

const HANDLERS = { ...entityHandlers, ...captureHandlers, ...buildHandlers };

async function call(
  toolName: "synap_create_entity" | "synap_capture" | "synap_create_surface",
  args: Record<string, unknown>
): Promise<Reply> {
  const lensCaller = {
    entities: {
      createEntity: async (input: Record<string, unknown>) => {
        h.entities.push(input);
        return {
          status: "proposed",
          id: randomUUID(),
          proposalId: "p-1",
          entityWorkspaceId: null,
        };
      },
    },
  };
  const handler = HANDLERS[toolName] as unknown as (
    ctx: McpToolContext
  ) => Promise<{ isError?: boolean; content: Array<{ text?: string }> }>;
  const result = await handler({
    toolName,
    args,
    userId: USER,
    apiKeyScopes: ["mcp.read", "mcp.write"],
    lensCaller,
    caller: lensCaller,
    workspaceAccessible: true,
    confinedWorkspaceId: SPACE,
    requestedWorkspaceId: SPACE,
    lensWorkspaceId: SPACE,
  } as unknown as McpToolContext);
  return {
    ...(JSON.parse(result.content[0]!.text!) as Reply),
    ...(result.isError ? { isError: true } : {}),
  };
}

/** A stored document, as one already on the pod. */
async function existing(
  title: string,
  space: string | null = SPACE
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, current_version)
     values ($1,$2,$3,$4,'markdown',$5,4)`,
    [id, USER, space, title, `k/${id}.md`]
  );
  return id;
}

const refused = (id: string) => ({
  isError: true,
  status: "refused",
  code: "DOCUMENT_EXISTS",
  existing: [{ id, title: TITLE, currentVersion: 4 }],
});
const nextCall = (id: string) =>
  `synap_update_document({documentId: "${id}", baseRevision, ops})`;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    USER,
    "owner@example.test",
  ]);
  for (const ws of [SPACE, OTHER_SPACE]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
      [ws, USER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), ws, USER]
    );
  }
}, 120_000);

beforeEach(async () => {
  h.entities = [];
  h.graphs = [];
  h.surfaces = [];
  h.proposals = [];
  h.dryRuns = 0;
  h.executed = 0;
  await q(`delete from documents`);
});

describe("synap_create_entity with a long content", () => {
  const note = { profileSlug: "note", title: TITLE_V3, content: BODY };

  it.each([
    ["the space the record is for", SPACE],
    ["no space, like a pod-wide record's body", null],
  ])("refuses a version of a document in %s", async (_name, space) => {
    const id = await existing(TITLE, space);
    const res = await call("synap_create_entity", note);
    expect(res).toMatchObject(refused(id));
    expect(res.next).toContain(nextCall(id));
    expect(h.entities).toHaveLength(0);
  });

  it("`whyNew` passes, and the reviewer reads it", async () => {
    await existing(TITLE);
    const res = await call("synap_create_entity", { ...note, whyNew: WHY });
    expect(res.status).toBe("proposed");
    expect(h.entities).toHaveLength(1);
    expect(h.entities[0]!.reasoning).toContain(WHY);
  });

  it("a short content makes no document: written, nothing said", async () => {
    await existing(TITLE);
    const res = await call("synap_create_entity", {
      ...note,
      content: "Short.",
    });
    expect(res.status).toBe("proposed");
    expect(res.warnings ?? []).toEqual([]);
  });

  it("another subject of the same sort: written, nothing said", async () => {
    await existing("Report: agent costs in December");
    const res = await call("synap_create_entity", {
      ...note,
      title: "Report: what the document editor cannot do",
    });
    expect(res.status).toBe("proposed");
    expect(res.warnings ?? []).toEqual([]);
  });

  it("the same name on another record: written, and the reply names it", async () => {
    const id = await existing(TITLE);
    const res = await call("synap_create_entity", { ...note, title: TITLE });
    expect(res.status).toBe("proposed");
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings![0]).toContain(id);
    expect(res.warnings![0]).toContain("synap_delete_entity");
  });
});

describe("synap_capture", () => {
  const one = { profileSlug: "note", title: TITLE_V3, content: BODY };
  const other = { profileSlug: "note", title: "Context of the work" };

  it("one record: refused, the typed create is not called", async () => {
    const id = await existing(TITLE);
    const res = await call("synap_capture", { entities: [one] });
    expect(res).toMatchObject({ ...refused(id), titles: [TITLE_V3] });
    expect(h.entities).toHaveLength(0);
  });

  it("a graph: one refused body refuses the call, and says which", async () => {
    const id = await existing(TITLE);
    const res = await call("synap_capture", { entities: [other, one] });
    expect(res).toMatchObject({ ...refused(id), titles: [TITLE_V3] });
    expect(h.graphs).toHaveLength(0);
  });

  it("a plan's document step: refused", async () => {
    const id = await existing(TITLE);
    const res = await call("synap_capture", {
      documents: [{ ref: "d", title: TITLE_V3, content: "Short." }],
    });
    expect(res).toMatchObject(refused(id));
    expect(h.graphs).toHaveLength(0);
  });

  it("a dry run hears the refusal too", async () => {
    const id = await existing(TITLE);
    const res = await call("synap_capture", {
      entities: [one],
      validate: true,
    });
    expect(res).toMatchObject(refused(id));
    expect(h.dryRuns).toBe(0);
  });

  it("free text: refused before a record is written", async () => {
    const id = await existing(TITLE);
    h.proposals = [{ tempId: "t1", ...one }];
    const res = await call("synap_capture", { text: BODY });
    expect(res).toMatchObject(refused(id));
    expect(h.executed).toBe(0);
  });

  it("`whyNew` passes on each lane", async () => {
    await existing(TITLE);
    h.proposals = [{ tempId: "t1", ...one }];
    for (const args of [
      { entities: [one] },
      { entities: [other, one] },
      { text: BODY },
    ]) {
      const res = await call("synap_capture", { ...args, whyNew: WHY });
      expect(res.status).toBe("proposed");
    }
    expect(h.entities[0]!.reasoning).toContain(WHY);
    expect(h.graphs[0]!.summary).toContain(WHY);
    expect(h.executed).toBe(1);
  });

  it("a link to an existing record makes no document", async () => {
    await existing(TITLE);
    const res = await call("synap_capture", {
      entities: [{ ...one, existingEntityId: randomUUID() }, other],
    });
    expect(res.status).toBe("proposed");
  });
});

describe("synap_create_surface", () => {
  const surface = {
    anchor: { kind: "workspace", id: SPACE },
    body: "document",
    title: TITLE_V3,
    spec: { content: "Text." },
  };

  it("a document in the object's space: refused", async () => {
    const id = await existing(TITLE);
    const res = await call("synap_create_surface", surface);
    expect(res).toMatchObject(refused(id));
    expect(h.surfaces).toHaveLength(0);
  });

  it("`whyNew` passes, and the reviewer reads it", async () => {
    await existing(TITLE);
    const res = await call("synap_create_surface", { ...surface, whyNew: WHY });
    expect(res.status).toBe("proposed");
    expect(h.surfaces[0]!.actor.reasoning).toContain(WHY);
  });

  it("a page, a link and another body are not versions of a document", async () => {
    await existing(TITLE);
    for (const over of [
      { body: "html", spec: { content: "<!doctype html><p>Plan</p>" } },
      { spec: { url: "https://example.test/plan" } },
      { body: "whiteboard", spec: {} },
    ]) {
      const res = await call("synap_create_surface", { ...surface, ...over });
      expect(res.status).toBe("proposed");
    }
    expect(h.surfaces).toHaveLength(3);
  });

  it("in another space: written, and the reply names it", async () => {
    const id = await existing(TITLE, OTHER_SPACE);
    const res = await call("synap_create_surface", surface);
    expect(res.status).toBe("proposed");
    expect(res.warnings![0]).toContain(id);
  });
});
