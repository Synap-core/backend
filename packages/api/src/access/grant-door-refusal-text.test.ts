import { describe, expect, it } from "vitest";
import {
  GRANT_DOOR_UNSUPPORTED,
  GRANT_OWNER_WIDE_UNSUPPORTED,
  GRANT_WRITE_DOOR_UNSUPPORTED,
} from "./grant-door-fence.js";

/**
 * A scoped key refused at a door must be told what WORKS, not pointed at a
 * guide that does not exist for it (12 Nov 2026: an agent asked the person for
 * a key it did not need). The leading words stay: the CLI matches them
 * (`synap-cli` `pod-errors.ts`, /does not support scoped keys yet/).
 *
 * Approvals v2 wave 1 (founder, 17 Dec 2026): no refusal sends the person to
 * "full access" or a settings page. A door no permission opens says so as a
 * typed reason ("nothing to ask for"), so the agent does not ask for a
 * wider key; the tripwire `refusals-ask-never-settings` scans every refusal.
 */
describe("the scoped-key door refusals are actionable", () => {
  for (const [name, text] of [
    ["read", GRANT_DOOR_UNSUPPORTED],
    ["write", GRANT_WRITE_DOOR_UNSUPPORTED],
    ["owner-wide", GRANT_OWNER_WIDE_UNSUPPORTED],
  ] as const) {
    it(`${name}: says no permission opens it, never full access or a settings page`, () => {
      expect(text).toMatch(/no permission opens it/);
      expect(text).toContain("nothing to ask for");
      expect(text).not.toMatch(/full access|Keys page|Settings/i);
      expect(text).not.toContain("API keys guide");
    });
  }

  it("read and write keep the words the CLI matches", () => {
    expect(GRANT_DOOR_UNSUPPORTED).toMatch(/does not support scoped keys yet/);
    expect(GRANT_WRITE_DOOR_UNSUPPORTED).toMatch(
      /does not support scoped keys yet/
    );
  });

  it("read: names doors that do support scoped keys", () => {
    expect(GRANT_DOOR_UNSUPPORTED).toMatch(/ask, orient or find/);
  });
});
