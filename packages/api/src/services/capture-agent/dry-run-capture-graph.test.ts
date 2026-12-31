/**
 * `validate: true` runs the SAME preflight a real submit runs.
 *
 * Behaviour: `dryRunCaptureGraph` reports an invalid property (via the shared
 * `preflightCaptureGraphOperations`), an unresolved profile, and an unknown
 * relation slug — writing nothing.
 *
 * One implementation: `submitCaptureGraph` must reach the property validator
 * ONLY through the exported preflight. Asserted on source: exactly ONE
 * `validateEntityCreateForProposal(` call in the file, and submit's body calls
 * `preflightCaptureGraphOperations(` and `buildCaptureGraphOperations(`. (This
 * cannot see a second validator in ANOTHER file; that is the dry-run test above.)
 */

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const { resolveProfile, validateEntityCreateForProposal } = vi.hoisted(() => ({
  resolveProfile: vi.fn(async (slug: string) =>
    slug === "file"
      ? { id: "prof-file", defaultValues: {} }
      : slug === "knowledge"
        ? { id: "prof-knowledge", defaultValues: {} }
        : null
  ),
  validateEntityCreateForProposal: vi.fn(async () => ({
    valid: false,
    errors: ["'storageKey' is required"],
    unmodeled: [] as Array<{ key: string; didYouMean?: string }>,
    modeled: [] as Array<{ key: string; lifecycle?: true }>,
    moved: [] as Array<{ key: string; field: string }>,
  })),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  ProfileResolutionService: class {
    resolveProfile = resolveProfile;
    getEntityScope = async () => "workspace";
  },
  PropertyValidationService: class {
    validateEntityCreateForProposal = validateEntityCreateForProposal;
  },
}));

import {
  buildCaptureGraphOperations,
  dryRunCaptureGraph,
} from "./submit-capture-graph.js";
import { captureInputKeyProblems } from "./capture-plan.js";
import type {
  CaptureGraphEntity,
  CaptureGraphRelation,
} from "../../routers/hub-protocol/rest/_capture-graph-dedup.js";

const fakeDb = {
  query: {
    relationDefs: {
      findMany: async () => [
        {
          slug: "works_at",
          displayName: "Works at",
          description: null,
          workspaceId: null,
          uiHints: {},
          isDirectional: true,
        },
      ],
    },
  },
} as never;

describe("dryRunCaptureGraph", () => {
  it("reports an invalid property, an unresolved profile and an unknown slug — every problem at once", async () => {
    const out = await dryRunCaptureGraph(fakeDb, {
      userId: "u1",
      workspaceId: null,
      entities: [
        { ref: "f", profileSlug: "file", title: "Contract", properties: {} },
        { ref: "g", profileSlug: "ghost", title: "Nobody" },
      ],
      relations: [{ sourceRef: "f", targetRef: "g", type: "related_to" }],
    });

    expect(out.invalidEntities).toEqual([
      {
        label: "Contract",
        profileSlug: "file",
        errors: ["'storageKey' is required"],
      },
    ]);
    expect(out.unresolvedProfiles).toEqual([
      { label: "Nobody", profileSlug: "ghost" },
    ]);
    expect(out.relationsFailed).toHaveLength(1);
    expect(out.relationsFailed[0].reason).toMatch(
      /Unknown relation type: "related_to".*works_at/
    );
    expect(out.unmodeledProperties).toEqual([]);
  });

  it("reports an invented property key — valid, but named with its did-you-mean", async () => {
    // The first-client bug: `knowledgeform` for `knowledgeForm` passed every
    // check and was stored as a key nothing reads.
    validateEntityCreateForProposal.mockImplementationOnce(async () => ({
      valid: true,
      errors: [],
      unmodeled: [{ key: "knowledgeform", didYouMean: "knowledgeForm" }],
      modeled: [],
      moved: [],
    }));
    const out = await dryRunCaptureGraph(fakeDb, {
      userId: "u1",
      workspaceId: null,
      entities: [
        {
          ref: "k",
          profileSlug: "knowledge",
          title: "A lesson",
          properties: { knowledgeform: "insight" },
        },
      ],
      relations: [],
    });

    expect(out.invalidEntities).toEqual([]);
    expect(out.unmodeledProperties).toEqual([
      {
        label: "A lesson",
        profileSlug: "knowledge",
        unmodeled: [{ key: "knowledgeform", didYouMean: "knowledgeForm" }],
      },
    ]);
  });
});

describe("reserved kinds are refused at the graph preflight", () => {
  it("refuses a `project` entity with the floor's own wording, pointing at the plan's project step", async () => {
    resolveProfile.mockClear();
    const out = await dryRunCaptureGraph(fakeDb, {
      userId: "u1",
      workspaceId: null,
      entities: [
        { ref: "p", profileSlug: "project", title: "Acme onboarding" },
      ],
      relations: [],
    });
    expect(out.invalidEntities).toHaveLength(1);
    expect(out.invalidEntities[0].errors[0]).toMatch(
      /^'project' is not an entity kind: projects live in the `projects` TABLE/
    );
    expect(out.invalidEntities[0].errors[0]).toMatch(/`projects\[\]` step/);
    // Refused BEFORE profile resolution — never filed, never resolved.
    expect(resolveProfile).not.toHaveBeenCalledWith("project", "u1", null);
  });
});

describe("submitCaptureGraph and the dry run share ONE preflight", () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "submit-capture-graph.ts"),
    "utf8"
  );

  it("has exactly one property-validator call site, reached through the export", () => {
    expect(src.match(/validateEntityCreateForProposal\(/g) ?? []).toHaveLength(
      1
    );
    const submitBody = src.slice(
      src.indexOf("export async function submitCaptureGraph(")
    );
    expect(submitBody.length).toBeGreaterThan(1000);
    expect(submitBody).toContain("await preflightCaptureGraphOperations(");
    expect(submitBody).toContain("await buildCaptureGraphOperations(");
  });

  it("reaches the PLAN preflight only through that same preflight", () => {
    // One call site, inside `preflightCaptureGraphOperations` — so a submit, a
    // dry run and a revision (`validateCompositeOperations`) all run it.
    expect(src.match(/preflightPlanOperations\(/g) ?? []).toHaveLength(1);
    const preflightBody = src.slice(
      src.indexOf("export async function preflightCaptureGraphOperations("),
      src.indexOf("export async function validateCompositeOperations(")
    );
    expect(preflightBody).toContain("await preflightPlanOperations(");
    const reviseBody = src.slice(
      src.indexOf("export async function validateCompositeOperations(")
    );
    expect(reviseBody.slice(0, 1500)).toContain(
      "await preflightCaptureGraphOperations("
    );
  });
});

describe("every field the doors accept on an entity or a relation reaches its operation", () => {
  // `Required`: a field added to either input type must be given a value here.
  const ID = "7d4f6c0e-6a1b-4a8e-9a53-3f2b1c0d9e11";
  const entity: Required<CaptureGraphEntity> = {
    ref: "a",
    profileSlug: "note",
    title: "Title",
    description: "Short",
    content: "Body",
    properties: { tone: "calm" },
    existingEntityId: ID,
    distinctFrom: [ID],
    projectRef: "p",
    targetWorkspaceId: ID,
    facets: [{ profileSlug: "client", status: "active" }],
  };
  const relation: Required<CaptureGraphRelation> = {
    sourceRef: "a",
    targetRef: "b",
    type: "works_at",
  };

  it("round-trips them", async () => {
    // Non-vacuous: the door accepts the whole fixture.
    expect(
      captureInputKeyProblems({
        entities: [entity],
        relations: [relation],
        plan: {},
      })
    ).toEqual([]);
    const [builtEntity, builtRelation] = await buildCaptureGraphOperations(
      fakeDb,
      {
        entities: [entity],
        relations: [relation],
        projectId: null,
        // No workspace: the scope-aware home stamping (a DB read) is skipped.
        workspaceId: null,
      }
    );
    // Read by the duplicate door at submit, never part of the operation.
    const { distinctFrom: _submitOnly, ...applied } = entity;
    expect(builtEntity).toEqual({ op: "create_entity", ...applied });
    expect(builtRelation).toEqual({ op: "create_relation", ...relation });
  });
});

describe("a graph with no plan step still names a key its approval would drop", () => {
  it("in the shared preflight", async () => {
    const { validateCompositeOperations } =
      await import("./submit-capture-graph.js");
    const linked = {
      op: "create_entity",
      ref: "a",
      profileSlug: "note",
      existingEntityId: "7d4f6c0e-6a1b-4a8e-9a53-3f2b1c0d9e11",
    };
    const check = (extra: Record<string, unknown>) =>
      validateCompositeOperations(fakeDb, {
        operations: [{ ...linked, ...extra }] as never,
        userId: "u1",
        workspaceId: null,
      });
    expect((await check({ colour: "red" })).problems).toEqual([
      expect.stringContaining("`colour`"),
    ]);
    // An import's stored provenance is not a mistake of the reviser.
    expect((await check({ sourceRef: "vault/a.md" })).problems).toEqual([]);
  });
});
