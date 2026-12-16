/**
 * Who is asking, in one line: moved from pod admin with its cases unchanged
 * (pod admin's own test still runs them through its re-export), plus the
 * parts a surface draws as marks and the French catalog.
 */
import { describe, expect, it } from "vitest";
import { proposalRequester, proposalRequesterParts } from "./requester.js";

describe("proposalRequester — who is asking, in one line", () => {
  it("an agent acting for a person: the agent, then the person", () => {
    expect(
      proposalRequester({
        authorName: "Claude-code",
        agentActorName: "Claude Code on devbox",
        principal: { kind: "delegated", name: "Antoine" },
      })
    ).toBe("Claude Code on devbox, for Antoine");
  });

  // Review 0d30741a: rows said "for Antoine Servant" to Antoine himself.
  it("an agent acting for the reader is named alone; for someone else, the person too", () => {
    const facts = {
      agentActorName: "Claude Code",
      principal: { kind: "delegated" as const, name: "Antoine" },
      subjectUserId: "e418d146-e495-4b8a-8e8b-985f9f885431",
    };
    expect(
      proposalRequester(facts, {
        viewerUserId: "e418d146-e495-4b8a-8e8b-985f9f885431",
      })
    ).toBe("Claude Code");
    expect(
      proposalRequesterParts(facts, {
        viewerUserId: "e418d146-e495-4b8a-8e8b-985f9f885431",
      }).forWhom
    ).toBeNull();
    expect(
      proposalRequester(facts, {
        viewerUserId: "0e0403a8-7fc4-43da-8d59-b9d2d13b4dd1",
      })
    ).toBe("Claude Code, for Antoine");
    // The reader unknown: the person is still named, never guessed away.
    expect(proposalRequester(facts)).toBe("Claude Code, for Antoine");
  });

  it("never the legacy coalesce when an agent acted", () => {
    expect(
      proposalRequester({
        authorName: "Antoine",
        agentActorName: "Scout",
        principal: { kind: "global" },
      })
    ).toBe("Scout");
  });

  it("an unrecorded owner is said, a nameless delegation is not doubted", () => {
    expect(
      proposalRequester({
        agentActorName: "Scout",
        principal: { kind: "unresolved" },
      })
    ).toBe("Scout, owner unknown");
    expect(
      proposalRequester({
        agentActorName: "Scout",
        principal: { kind: "delegated" },
      })
    ).toBe("Scout, for another user");
  });

  // Finding 1ea9774b: the request read "Claude Code asks to update the PR";
  // Claude Code asked for nothing, the person's automation did.
  it("a person's automation an AI set off is the one asking, the AI its cause", () => {
    const facts = {
      agentActorName: "Claude Code",
      principal: { kind: "delegated" as const, name: "Antoine" },
      automationName: "Name session",
      governanceReason: "AGENT_SET_OFF_AUTOMATION",
    };
    expect(proposalRequesterParts(facts)).toEqual({
      actor: { role: "automation", name: "Name session" },
      forWhom: null,
      setOffBy: "Claude Code",
    });
    expect(proposalRequester(facts)).toBe(
      "Name session, set off by Claude Code"
    );
    // Another reason keeps the AI as the one asking.
    expect(
      proposalRequester({ ...facts, governanceReason: "SCOPE_IDENTITY_CHANGE" })
    ).toBe("Claude Code, for Antoine");
    // An automation the reader may not see is not invented.
    expect(proposalRequester({ ...facts, automationName: null })).toBe(
      "Claude Code, for Antoine"
    );
  });

  it("an Application is named first, with the person it acts for", () => {
    expect(proposalRequester({ appName: "Acme", authorName: "Ana" })).toBe(
      "Acme, for Ana"
    );
    expect(proposalRequester({ appName: "Acme" })).toBe("Acme");
  });

  it("a public form's submission is a guest's, never an AI's", () => {
    expect(
      proposalRequester({
        agentActorName: "Form: Contact",
        actorKind: "guest",
        principal: { kind: "delegated", name: "Antoine" },
      })
    ).toBe("Guest, through Form: Contact");
  });

  it("a person's own proposal names the person; nothing resolved is null", () => {
    expect(proposalRequester({ authorName: "Antoine" })).toBe("Antoine");
    expect(proposalRequester({})).toBeNull();
  });

  it("the parts name each role and the person it acts for", () => {
    expect(
      proposalRequesterParts({
        agentActorName: "Scout",
        principal: { kind: "delegated", name: "Antoine" },
      })
    ).toEqual({
      actor: { role: "agent", name: "Scout" },
      forWhom: { name: "Antoine", text: "for Antoine", kind: "named" },
    });
  });

  it("speaks French through the catalog, names as written", () => {
    expect(
      proposalRequester(
        { agentActorName: "Scout", principal: { kind: "unresolved" } },
        { locale: "fr" }
      )
    ).toBe("Scout, propriétaire inconnu");
    expect(
      proposalRequester(
        { appName: "Acme", authorName: "Ana" },
        { locale: "fr" }
      )
    ).toBe("Acme, pour Ana");
  });
});
