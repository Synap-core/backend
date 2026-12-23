/**
 * CP report 8256fd1e: `define_kind` on an existing kind whose slug has an
 * underscore (the devplane_* kinds) normalised the slug to hyphens BEFORE the
 * kind was looked up, so it found nothing and its fields could not be added.
 * A kind stored under the caller's exact slug is now re-declared as itself; a
 * slug that exists nowhere is still normalised as before.
 *
 * Drives the REAL `defineProfile` with a recording caller; the stored kind is
 * stubbed at the `ProfileRepository.getBySlug` boundary.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileRepository } from "@synap/database";
import { defineProfile } from "./define-profile.js";

const USER = "11111111-1111-4111-8111-111111111111";
const WS = "22222222-2222-4222-8222-222222222222";

async function declare(slug: string, storedSlugs: string[]) {
  const lookups: string[] = [];
  vi.spyOn(ProfileRepository.prototype, "getBySlug").mockImplementation(
    async (s: string) => {
      lookups.push(s);
      const hit = storedSlugs.includes(s) ? { id: "p1", slug: s } : null;
      return hit as never;
    }
  );
  const sent: Array<Record<string, unknown>> = [];
  const caller = {
    profiles: {
      createProfile: async (input: Record<string, unknown>) => {
        sent.push(input);
        return {
          existing: true,
          profile: { id: "p1", scope: "system", profileKind: "kind" },
        };
      },
    },
  };
  const outcome = await defineProfile(
    caller as never,
    {
      userId: USER,
      workspaceId: WS,
      slug,
      displayName: "Devplane app",
      profileKind: "kind",
      agentUserId: "33333333-3333-4333-8333-333333333333",
    },
    { door: "synap_define_kind", fieldsParam: "properties" }
  );
  expect(outcome.ok).toBe(true);
  return { sent, lookups, outcome };
}

afterEach(() => vi.restoreAllMocks());

describe("defineProfile: a kind stored under an underscore slug", () => {
  it("is re-declared under its exact slug, not looked up as the hyphen spelling", async () => {
    const { sent, lookups } = await declare("devplane_app", ["devplane_app"]);
    // The lookup actually ran for the exact slug (non-vacuity: a stub never
    // called would make the next assertion meaningless).
    expect(lookups).toContain("devplane_app");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ slug: "devplane_app" });
  });

  it("still normalises a slug that exists nowhere", async () => {
    const { sent, lookups } = await declare("brand_new_kind", []);
    expect(lookups).toContain("brand_new_kind");
    expect(sent[0]).toMatchObject({ slug: "brand-new-kind" });
  });

  it("leaves a slug with no underscore alone, without a lookup", async () => {
    const { sent, lookups } = await declare("plain-kind", ["plain-kind"]);
    expect(lookups).toEqual([]);
    expect(sent[0]).toMatchObject({ slug: "plain-kind" });
  });
});
