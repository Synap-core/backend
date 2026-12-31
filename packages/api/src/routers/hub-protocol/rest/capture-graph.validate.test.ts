/**
 * Hub REST `POST /capture/graph` honours `validate` as `synap_capture` does,
 * and refuses a key its operations builder would drop.
 *
 * The defect: the route never read `validate`, so a caller asking for a dry
 * run filed a REAL proposal (and staged its raw source). DB-free door test,
 * the harness of `relations-capture-graph.agent-attribution.test.ts`: the real
 * route runs; the submit core, the dry run and the source staging are spied.
 *
 * NOT covered: what the dry run finds (`dry-run-capture-graph.test.ts`).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const USER_ID = "00000000-0000-4000-8000-0000000000a1";
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  submit: vi.fn(),
  dryRun: vi.fn(),
  stage: vi.fn(),
}));

vi.mock("./_shared.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  resolveActingContext: async () => ({
    ok: true,
    userId: USER_ID,
    workspaceId: WORKSPACE_ID,
    role: "editor",
  }),
  resolveActorId: async () => ({ actorId: USER_ID }),
}));
vi.mock(
  "../../../services/capture-agent/submit-capture-graph.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    submitCaptureGraph: h.submit,
    dryRunCaptureGraph: h.dryRun,
  })
);
vi.mock(
  "../../../services/intake/record-structure-intake.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    stageCaptureSources: h.stage,
  })
);

import { OpenAPIHono } from "@hono/zod-openapi";
import { registerCaptureRoutes } from "./capture.js";
import type { HubHono, HubVariables } from "./_shared.js";

async function post(body: Record<string, unknown>) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", USER_ID);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerCaptureRoutes(app);
  const res = await app.request("/capture/graph", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const graph = {
  workspaceId: WORKSPACE_ID,
  entities: [
    { ref: "a", profileSlug: "note", title: "Alpha" },
    { ref: "b", profileSlug: "note", title: "Beta" },
  ],
  relations: [{ sourceRef: "a", targetRef: "b", type: "relates_to" }],
  rawSource: { rawText: "Alpha relates to Beta" },
};
const checked = {
  invalidEntities: [],
  unmodeledProperties: [],
  modeledFields: {},
  unresolvedProfiles: [],
  relationsFailed: [],
  entityCount: 2,
  relationCount: 1,
  planProblems: [] as unknown[],
};

beforeEach(() => {
  h.submit.mockReset().mockResolvedValue({ proposalId: "p-1", entityCount: 2 });
  h.dryRun.mockReset().mockResolvedValue(checked);
  h.stage.mockReset().mockResolvedValue({ sourceDocumentIds: [], errors: [] });
});

describe("POST /capture/graph { validate: true }", () => {
  it("runs the dry run and files nothing, stages nothing", async () => {
    const out = await post({ ...graph, validate: true });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({
      status: "valid",
      dryRun: true,
      entityCount: 2,
      scope: { workspaceId: WORKSPACE_ID },
    });
    expect(h.dryRun.mock.calls[0]![1]).toMatchObject({
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      entities: graph.entities,
      relations: graph.relations,
    });
    expect(h.submit).not.toHaveBeenCalled();
    expect(h.stage).not.toHaveBeenCalled();
  });

  it("says invalid with the problems the dry run found", async () => {
    const problem = { opIndex: 0, op: "create_session", message: "no goal" };
    h.dryRun.mockResolvedValue({ ...checked, planProblems: [problem] });
    const out = await post({ ...graph, validate: true });
    expect(out.body).toMatchObject({
      status: "invalid",
      planProblems: [problem],
    });
    expect(h.submit).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a key the builder drops",
      {
        entities: [{ ...graph.entities[0], confidence: 1 }, graph.entities[1]],
      },
      /`confidence`/,
    ],
    [
      "a skill with no slug",
      { skills: [{ ref: "s", name: "S", body: "B", scope: "pod" }] },
      /slug is required/,
    ],
    [
      "an entity with no kind",
      { entities: [{ ref: "a", title: "Alpha" }], relations: [] },
      /`profileSlug`/,
    ],
    [
      "a relation to nothing",
      { relations: [{ ...graph.relations[0], targetRef: "ghost" }] },
      /unknown ref: a -> ghost/,
    ],
    [
      "a binding to nothing",
      { bindings: [{ externalChannelId: "c", entityRef: "ghost" }] },
      /unknown entity ref: ghost/,
    ],
  ])(
    "answers 200 invalid for %s; a real send stays a 400",
    async (_n, bad, said) => {
      const dry = await post({ ...graph, ...bad, validate: true });
      expect(dry.status).toBe(200);
      expect(dry.body).toMatchObject({
        status: "invalid",
        dryRun: true,
        message: expect.stringMatching(/^NOT written/),
        entityCount: expect.any(Number),
        relationCount: expect.any(Number),
        scope: { workspaceId: WORKSPACE_ID },
        problems: [expect.stringMatching(said)],
      });
      const real = await post({ ...graph, ...bad });
      expect(real.status).toBe(400);
      expect(real.body.error).toMatch(said);
      expect(real.body).not.toHaveProperty("dryRun");
      expect(h.submit).not.toHaveBeenCalled();
      expect(h.stage).not.toHaveBeenCalled();
    }
  );

  it("a body it cannot read stays a 400", async () => {
    expect((await post({ validate: true })).status).toBe(400);
    expect(
      (await post({ ...graph, validate: true, sessions: ["s1"] })).status
    ).toBe(400);
    expect(h.dryRun).not.toHaveBeenCalled();
  });

  it("refuses a `validate` that is not a boolean instead of filing", async () => {
    const out = await post({ ...graph, validate: "true" });
    expect(out.status).toBe(400);
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("the same call without it files (control)", async () => {
    await post(graph);
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.stage).toHaveBeenCalledTimes(1);
    expect(h.dryRun).not.toHaveBeenCalled();
  });
});

describe("POST /capture/graph: a key the builder drops", () => {
  it("is refused on the raw items, naming each one, and nothing is filed", async () => {
    const out = await post({
      ...graph,
      entities: [{ ...graph.entities[0], confidence: 1 }, graph.entities[1]],
      relations: [{ ...graph.relations[0], metadata: { since: 2020 } }],
      projects: [{ ref: "p", name: "P", resilient: true }],
    });
    expect(out.status).toBe(400);
    expect(out.body.problems).toEqual([
      expect.stringMatching(/^entities\[0\] "a": .*`confidence`/),
      expect.stringMatching(/^relations\[0\]: .*`metadata`/),
      expect.stringMatching(
        /^projects\[0\] "p": `resilient` is set by the pod/
      ),
    ]);
    expect(h.submit).not.toHaveBeenCalled();
  });
});
