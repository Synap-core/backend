import { describe, expect, it } from "vitest";
import {
  lensRowExpiry,
  proposalFateConsequence,
  proposalFateLine,
} from "./index.js";

const NOW = Date.parse("2026-10-26T12:00:00.000Z");
const inHours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

describe("proposalFateLine", () => {
  it("an expiry reads exactly as the row's age slot", () => {
    const expiresAt = inHours(6);
    expect(
      proposalFateLine({ kind: "expires", expiresAt, orSessionEnd: false }, NOW)
    ).toBe(lensRowExpiry({ expiresAt }, NOW)?.label);
    expect(
      proposalFateLine({ kind: "expires", expiresAt, orSessionEnd: false }, NOW)
    ).toBe("Expires in 6h");
  });

  it("names the session end when it can come first, never once expired", () => {
    expect(
      proposalFateLine(
        { kind: "expires", expiresAt: inHours(6), orSessionEnd: true },
        NOW
      )
    ).toBe("Expires in 6h, or when the session ends");
    expect(
      proposalFateLine(
        { kind: "expires", expiresAt: inHours(-1), orSessionEnd: true },
        NOW
      )
    ).toBe(lensRowExpiry({ expiresAt: inHours(-1) }, NOW)?.label);
  });

  it("the three other fates", () => {
    expect(proposalFateLine({ kind: "dies_with_session" }, NOW)).toBe(
      "Ends with the session"
    );
    expect(proposalFateLine({ kind: "until_decided" }, NOW)).toBe(
      "Stays until you decide"
    );
    // An ageing request names its end, never "until you decide".
    const ends = proposalFateLine(
      { kind: "until_decided", endsAt: "2026-11-09T12:00:00.000Z" },
      NOW
    );
    expect(ends).toMatch(/^Ends \S.* if nobody decides$/);
    expect(ends).toContain("9");
    expect(ends).not.toContain("Stays until you decide");
    const line = proposalFateLine(
      { kind: "review_later", since: "2026-10-19T12:00:00.000Z" },
      NOW
    );
    expect(line).toMatch(/^In Review later since \S/);
    expect(line).toContain("19");
    expect(proposalFateLine({ kind: "review_later", since: "nope" }, NOW)).toBe(
      "In Review later"
    );
  });

  it("an unreadable expiry never claims a countdown", () => {
    expect(
      proposalFateLine(
        { kind: "expires", expiresAt: "nope", orSessionEnd: false },
        NOW
      )
    ).toBe("Stays until you decide");
  });
});

describe("proposalFateConsequence — what ignoring it does", () => {
  it("a row in Review later says it is out of the count and ends unanswered", () => {
    const line = proposalFateConsequence({
      kind: "review_later",
      since: inHours(-1),
      endsAt: inHours(24 * 6),
    });
    expect(line).toBe(
      "Out of your count. Ends after 14 days if nobody decides."
    );
    expect(line).not.toContain("In Review later");
    // From a door that stamps no end: its class says whether it ages.
    expect(
      proposalFateConsequence(
        { kind: "review_later", since: inHours(-1) },
        { proposalClass: "objectWork", proposalType: "update" }
      )
    ).toBe("Out of your count. Ends after 14 days if nobody decides.");
  });

  it("a row in Review later that nothing ends never says it ends (review 8a3cf0d7)", () => {
    // The server stamps no end on a request a job waits on.
    expect(
      proposalFateConsequence(
        { kind: "review_later", since: inHours(-1) },
        { proposalClass: "objectWork", proposalType: "update", waits: true }
      )
    ).toBe("Out of your count. Stays until you decide.");
    expect(
      proposalFateConsequence(
        { kind: "review_later", since: inHours(-1) },
        { proposalClass: "objectWork", proposalType: "playbook.stage_gate" }
      )
    ).toBe("Out of your count. Stays until you decide.");
  });

  it("objectWork still waiting says when it leaves the count, and when it ends (plan W5)", () => {
    expect(
      proposalFateConsequence(
        { kind: "until_decided" },
        { proposalClass: "objectWork" }
      )
    ).toBe(
      "Leaves your count after 7 days untouched. Ends after 14 days if nobody decides."
    );
  });

  it("a message to send outside never leaves the count, it only ends; a gate never ends", () => {
    expect(
      proposalFateConsequence(
        { kind: "until_decided" },
        { proposalClass: "objectWork", proposalType: "messaging.external.send" }
      )
    ).toBe("Ends after 14 days if nobody decides.");
    expect(
      proposalFateConsequence(
        { kind: "until_decided" },
        { proposalClass: "objectWork", proposalType: "playbook.stage_gate" }
      )
    ).toBe("Stays until you decide");
  });

  it("every other fate's line is already its consequence", () => {
    expect(
      proposalFateConsequence(
        { kind: "until_decided" },
        { proposalClass: "governance" }
      )
    ).toBe(proposalFateLine({ kind: "until_decided" }, NOW));
    expect(
      proposalFateConsequence(
        { kind: "expires", expiresAt: inHours(6), orSessionEnd: false },
        { now: NOW }
      )
    ).toBe("Expires in 6h");
  });

  it("says it with no em dash", () => {
    for (const fate of [
      { kind: "review_later", since: inHours(-1) },
      { kind: "until_decided" },
    ] as const) {
      expect(
        proposalFateConsequence(fate, { proposalClass: "objectWork" })
      ).not.toContain("—");
    }
  });
});
