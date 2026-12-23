/**
 * A facet attach refused because a value is not an option of its field throws
 * the typed refusal: the same sentence as ever, plus WHICH field and values
 * and through WHICH space's lens, so a door can tell a person that a waiting
 * template update adds the state. Drives the real `attach()`; only role
 * resolution and property validation are stubbed.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { FacetRepository } from "./facet-repository.js";
import {
  ProfileResolutionService,
  PropertyValidationService,
} from "../services/index.js";
import { PropertyValidationError } from "../errors/index.js";

const USER = "99999999-9999-4999-8999-999999999999";
const CRM = "11111111-1111-4111-8111-111111111111";
const ENTITY = "33333333-3333-4333-8333-333333333333";

const MESSAGE = "Property 'stage': Value 'booked' not in enum: lead, won";

afterEach(() => vi.restoreAllMocks());

describe("FacetRepository.attach — a refused option is typed", () => {
  it("names the field, the refused values and the space, and keeps the message", async () => {
    vi.spyOn(
      ProfileResolutionService.prototype,
      "resolveProfile"
    ).mockResolvedValue({
      id: "role-lead",
      slug: "lead",
      scope: "workspace",
      profileKind: "role",
      applicableKinds: null,
    } as any);
    vi.spyOn(
      ProfileResolutionService.prototype,
      "getEffectiveLifecycle"
    ).mockResolvedValue(null);
    vi.spyOn(
      PropertyValidationService.prototype,
      "validateProperties"
    ).mockResolvedValue({
      valid: false,
      errors: [MESSAGE],
      normalized: {},
      unmodeled: [],
      modeled: [],
      issues: [
        {
          key: "stage",
          kind: "not_in_options",
          message: MESSAGE,
          rejected: ["booked"],
        },
      ],
    } as any);
    const db = {
      query: {
        entityFacets: { findFirst: async () => null },
        entities: { findFirst: async () => ({ type: "person" }) },
      },
    };
    const err = await new FacetRepository(db as any, {} as any)
      .attach({
        entityId: ENTITY,
        profileSlug: "lead",
        userId: USER,
        workspaceId: CRM,
        properties: { stage: "booked" },
      } as any)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PropertyValidationError);
    const refusal = err as PropertyValidationError;
    expect(refusal.message).toContain(MESSAGE);
    expect(refusal.refusedOptions).toEqual([
      { field: "stage", rejected: ["booked"] },
    ]);
    expect(refusal.workspaceId).toBe(CRM);
    expect(refusal.profileId).toBe("role-lead");
  });
});
