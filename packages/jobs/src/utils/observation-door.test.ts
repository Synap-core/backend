import { describe, it, expect } from "vitest";
import { triggerIsUnverifiedSource } from "./observation-door.js";

describe("triggerIsUnverifiedSource — the trust of the trigger", () => {
  it("asserted, and a level the pod does not know, are unverified (allow-list)", () => {
    expect(triggerIsUnverifiedSource({ trust: "asserted" })).toBe(true);
    expect(triggerIsUnverifiedSource({ trust: "somebody-else" })).toBe(true);
  });

  it("keyed, system, none stamped and no payload are not", () => {
    expect(triggerIsUnverifiedSource({ trust: "keyed" })).toBe(false);
    expect(triggerIsUnverifiedSource({ trust: "system" })).toBe(false);
    expect(triggerIsUnverifiedSource({})).toBe(false);
    expect(triggerIsUnverifiedSource(null)).toBe(false);
  });

  it("a webhook trigger stays unverified as before", () => {
    expect(
      triggerIsUnverifiedSource({
        type: "webhook",
        webhookSubscriptionId: "s1",
      })
    ).toBe(true);
  });
});
