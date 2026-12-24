import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  ProfileResolutionService,
  type EffectiveProperty,
} from "../profile-resolution-service.js";
import {
  PropertyValidationService,
  moveMisnamedLifecycle,
} from "../property-validation-service.js";
import { PropertyValueType } from "../../schema/property-defs.js";

/** Minimal EffectiveProperty for the validator (only the fields it reads). */
function prop(
  slug: string,
  overrides: Partial<EffectiveProperty> = {}
): EffectiveProperty {
  return {
    slug,
    valueType: PropertyValueType.STRING,
    required: false,
    defaultValue: null,
    constraints: {},
    displayOrder: 0,
    ...overrides,
  } as unknown as EffectiveProperty;
}

/**
 * `validateEntityCreateForProposal` is the PROPOSE-TIME preflight — the SAME
 * required-property validation the materializer (`EntityRepository.create`) runs,
 * invoked BEFORE a proposal is filed so a structurally un-materializable
 * entity-create is rejected at submit instead of failing when the human approves.
 * Effective properties are stubbed at the service boundary (no DB needed).
 */
describe("PropertyValidationService.validateEntityCreateForProposal", () => {
  let svc: PropertyValidationService;

  beforeEach(() => {
    vi.restoreAllMocks();
    svc = new PropertyValidationService(
      new ProfileResolutionService({} as any)
    );
  });

  it("flags a missing required property — the file/storageKey bug that used to surface only at approve", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([prop("storageKey", { required: true })]);

    const res = await svc.validateEntityCreateForProposal(
      {},
      "profile-file",
      "ws-1",
      { title: "screenshot.png" }
    );

    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("'storageKey' is required"))).toBe(
      true
    );
  });

  it("passes once the required property is present", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([prop("storageKey", { required: true })]);

    const res = await svc.validateEntityCreateForProposal(
      { storageKey: "artifacts/abc.png" },
      "profile-file",
      "ws-1",
      { title: "screenshot.png" }
    );

    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it("does NOT false-flag a required property satisfied by the profile's defaultValues (matches the materialize-time merge)", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([prop("status", { required: true })]);

    const res = await svc.validateEntityCreateForProposal({}, "p", "ws-1", {
      profileDefaults: { status: "open" },
    });

    expect(res.valid).toBe(true);
  });

  it("reports an invented key as unmodeled — accepted, never silent", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([prop("knowledgeForm", { required: false })]);

    const res = await svc.validateEntityCreateForProposal(
      { knowledgeform: "insight" },
      "p",
      "ws-1",
      { title: "A lesson" }
    );

    expect(res.valid).toBe(true);
    expect(res.unmodeled.map((u) => u.key)).toEqual(["knowledgeform"]);
  });

  it("a decision answer is saved when the person took `rationale` and `alternatives` off the type: kept, reported, never refused", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([
      prop("summary"),
      prop("decisionStatus"),
      prop("decidedAt"),
    ]);

    // What the decision answer door writes (`decision-from-answer.ts`).
    const res = await svc.validateProperties(
      {
        summary: "Ship it",
        decisionStatus: "accepted",
        decidedAt: "2026-12-24T10:00:00Z",
        rationale: "Because",
        alternatives: "Wait",
      },
      "p-decision",
      "ws-1"
    );

    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.normalized).toMatchObject({
      rationale: "Because",
      alternatives: "Wait",
    });
    expect(res.unmodeled.map((u) => u.key).sort()).toEqual([
      "alternatives",
      "rationale",
    ]);
  });

  it("keeps the server-derived workedIn keys (0468) and never reports them as unmodeled", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([prop("knowledgeForm", { required: false })]);

    const res = await svc.validateEntityCreateForProposal(
      {
        workedIn: "claude-code:3ea0b8f5",
        workedInAll: ["claude-code:3ea0b8f5"],
        inventd: 1,
      },
      "p",
      "ws-1",
      { title: "A worked task" }
    );

    expect(res.valid).toBe(true);
    expect(res.unmodeled.map((u) => u.key)).toEqual(["inventd"]);
  });

  it("does NOT false-flag a required `title` def satisfied by the entity-level title", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([prop("title", { required: true })]);

    const res = await svc.validateEntityCreateForProposal({}, "p", "ws-1", {
      title: "My Document",
    });

    expect(res.valid).toBe(true);
  });
});

/**
 * A multi-select (valueType array + enum) is checked PER ELEMENT. The old check
 * compared the whole array to the option list, so any 2+ selection was refused
 * ("Value 'carousel,image' not in enum") — every multi-select on the pod.
 */
describe("PropertyValidationService enum on a multi-select", () => {
  const formats = prop("reference-formats", {
    valueType: PropertyValueType.ARRAY,
    constraints: { enum: ["carousel", "deck", "image"] },
  });
  let svc: PropertyValidationService;

  beforeEach(() => {
    vi.restoreAllMocks();
    svc = new PropertyValidationService(
      new ProfileResolutionService({} as any)
    );
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([formats]);
  });

  it("accepts several allowed options", async () => {
    const res = await svc.validateProperties(
      { "reference-formats": ["carousel", "image"] },
      "profile-ref",
      "ws-1"
    );
    expect(res.valid).toBe(true);
  });

  it("still refuses an option outside the list, naming it", async () => {
    const res = await svc.validateProperties(
      { "reference-formats": ["carousel", "video"] },
      "profile-ref",
      "ws-1"
    );
    expect(res.valid).toBe(false);
    expect(res.errors.join(" ")).toContain("Values 'video' not in enum");
  });
});

/**
 * fb1020: a writer is told what a kind DOES model, before the write. Shapes
 * from the live pod (2026-10-20): `decision` keeps its lifecycle in
 * `decisionStatus` and caps `summary` at 500; `offer` prefixes every field.
 */
describe("PropertyValidationService tells the writer what the kind models", () => {
  const decision = [
    prop("summary", { constraints: { maxLength: 500 } }),
    prop("decisionStatus", {
      isLifecycle: true,
      constraints: {
        enum: ["proposed", "accepted", "superseded", "rejected"],
      },
    }),
    prop("title", {
      required: true,
      constraints: { maxLength: 500, minLength: 1 },
    }),
  ];
  let svc: PropertyValidationService;

  beforeEach(() => {
    vi.restoreAllMocks();
    svc = new PropertyValidationService(
      new ProfileResolutionService({} as any)
    );
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue(decision);
  });

  it("returns every modelled field with its type, options, limits and flags", async () => {
    const res = await svc.validateEntityCreateForProposal({}, "p", "ws-1", {
      title: "Ship it",
    });
    expect(res.modeled).toEqual([
      { key: "summary", type: "string", maxLength: 500 },
      {
        key: "decisionStatus",
        type: "string",
        options: ["proposed", "accepted", "superseded", "rejected"],
        lifecycle: true,
      },
      {
        key: "title",
        type: "string",
        required: true,
        maxLength: 500,
        minLength: 1,
      },
    ]);
  });

  it("names the key whose limit a value breaks", async () => {
    const res = await svc.validateProperties(
      { summary: "x".repeat(612) },
      "p",
      "ws-1",
      { enforceRequired: false }
    );
    expect(res.errors).toEqual([
      "Property 'summary': String length 612 is greater than maximum 500",
    ]);
  });

  it("suggests the option a near-miss value meant", async () => {
    const res = await svc.validateProperties(
      { decisionStatus: "Accepted_" },
      "p",
      "ws-1",
      { enforceRequired: false }
    );
    expect(res.errors[0]).toMatch(/\(did you mean 'accepted'\?\)$/);
  });

  it("suggests the prefixed field a bare key meant (`status` → `decisionStatus`)", async () => {
    const res = await svc.validateProperties(
      { status: "accepted" },
      "p",
      "ws-1",
      { enforceRequired: false }
    );
    expect(res.unmodeled).toEqual([
      { key: "status", didYouMean: "decisionStatus" },
    ]);
  });

  it("validates the kind's status sent under another key as its field, and says it moved", async () => {
    const res = await svc.validateEntityCreateForProposal(
      { status: "Accepted_", sumary: "x" },
      "p",
      "ws-1",
      { title: "Ship it" }
    );
    expect(res.moved).toEqual([{ key: "status", field: "decisionStatus" }]);
    // Checked as `decisionStatus`: the near-miss value is caught there.
    expect(res.issues[0]).toMatchObject({
      key: "decisionStatus",
      kind: "not_in_options",
    });
    expect(res.unmodeled).toContainEqual({
      key: "status",
      didYouMean: "decisionStatus",
      movedTo: "decisionStatus",
    });
    // Another near miss (not the lifecycle) stays advisory, unmoved.
    expect(res.unmodeled).toContainEqual({
      key: "sumary",
      didYouMean: "summary",
    });
  });

  it("never moves over a value the status field already has", async () => {
    const res = await svc.validateEntityCreateForProposal(
      { status: "accepted", decisionStatus: "proposed" },
      "p",
      "ws-1",
      { title: "Ship it" }
    );
    expect(res.moved).toEqual([]);
    expect(
      moveMisnamedLifecycle(
        { status: "accepted", decisionStatus: "proposed" },
        [{ key: "status", field: "decisionStatus" }]
      ).properties
    ).toEqual({ status: "accepted", decisionStatus: "proposed" });
  });

  it("suggests nothing when the bare key matches two fields", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([prop("task-status"), prop("review-status")]);
    const res = await svc.validateProperties({ status: "x" }, "p", "ws-1");
    expect(res.unmodeled).toEqual([{ key: "status" }]);
  });

  it("says a kind with no fields models nothing", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveProperties"
    ).mockResolvedValue([]);
    const res = await svc.validateProperties({ severity: "high" }, "p", null);
    expect(res.modeled).toEqual([]);
    expect(res.unmodeled).toEqual([{ key: "severity" }]);
  });
});
