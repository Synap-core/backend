/**
 * A `repeat` rule is checked at the property door by the ONE parser
 * (`@synap-core/types/repeat` parseRepeat): a rule the next-item door could
 * not read is refused at write, with the parser's reason, and never stored
 * to fail later in the close reactor or the past-due sweep.
 */
import { describe, expect, it } from "vitest";
import { PropertyValidationService } from "./property-validation-service.js";
import type { ProfileResolutionService } from "./profile-resolution-service.js";

const EFFECTIVE = [
  {
    slug: "repeat",
    valueType: "string",
    required: false,
    defaultValue: null,
    constraints: { maxLength: 200, format: "repeat" },
  },
];

const service = new PropertyValidationService({
  getEffectiveProperties: async () => EFFECTIVE,
} as unknown as ProfileResolutionService);

describe("the repeat property door", () => {
  it("accepts a rule in the subset", async () => {
    const result = await service.validateProperties(
      { repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO" },
      "profile-task"
    );
    expect(result.valid).toBe(true);
  });

  it("refuses a rule outside the subset, typed as an invalid issue on the key", async () => {
    const result = await service.validateProperties(
      { repeat: "FREQ=HOURLY" },
      "profile-task"
    );
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({
        key: "repeat",
        kind: "invalid",
        message: expect.stringContaining(
          "Invalid repeat: FREQ is missing or unknown"
        ),
      }),
    ]);
  });

  it("refuses words that are not a rule", async () => {
    const result = await service.validateProperties(
      { repeat: "every monday" },
      "profile-task"
    );
    expect(result.valid).toBe(false);
  });
});
