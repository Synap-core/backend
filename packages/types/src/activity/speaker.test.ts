import { describe, expect, it } from "vitest";
import {
  UNNAMED_AGENT_NAME,
  externalSpeakerName,
  isAgentSpokenMessage,
  isPersonSentMessage,
  messageSpeakerIds,
  resolveMessageSpeaker,
} from "./index.js";

// One directory, as a surface holds it: the owner AND their agents.
const directory = new Map([
  ["owner-1", "Antoine"],
  ["agent-user-scout", "Scout"],
  ["agents-row-orchestrator", "Orchestrator"],
]);
const lookup = (id: string) => directory.get(id);

describe("which actor spoke", () => {
  // The discriminating row: the old desk rule (`metadata.agentId ?? userId`)
  // and this one disagree here. An agent's own post stores the OWNER as
  // `userId` and the agent user as `routedTeammateId` (`postChannelMessage`).
  it("names the agent on an agent's own post, never its owner", () => {
    const post = {
      role: "assistant",
      authorType: "ai_agent",
      userId: "owner-1",
      routedTeammateId: "agent-user-scout",
      metadata: null,
    };
    expect(resolveMessageSpeaker(post, lookup)).toBe("Scout");
    expect(messageSpeakerIds(post)).not.toContain("owner-1");
  });

  it("an agent the directory cannot name stays unnamed — the owner is never the fallback", () => {
    const reply = {
      role: "assistant",
      authorType: "ai_agent",
      userId: "owner-1",
      routedTeammateId: "agent-user-unknown",
      metadata: { agentId: "agents-row-unknown" },
    };
    expect(resolveMessageSpeaker(reply, lookup)).toBeUndefined();
    // A reply that recorded no agent at all (the a2ai worker) is the same.
    expect(
      resolveMessageSpeaker({ role: "assistant", userId: "owner-1" }, lookup)
    ).toBeUndefined();
  });

  it("the routed agent user outranks the agent definition", () => {
    const routed = {
      role: "assistant",
      authorType: "ai_agent",
      userId: "owner-1",
      routedTeammateId: "agent-user-scout",
      metadata: { agentId: "agents-row-orchestrator" },
    };
    expect(messageSpeakerIds(routed)).toEqual([
      "agent-user-scout",
      "agents-row-orchestrator",
    ]);
    expect(resolveMessageSpeaker(routed, lookup)).toBe("Scout");
  });

  it("an interactive reply with only its definition is named by it", () => {
    const reply = {
      role: "assistant",
      authorType: "ai_agent",
      userId: "owner-1",
      routedTeammateId: null,
      metadata: { agentId: "agents-row-orchestrator" },
    };
    expect(resolveMessageSpeaker(reply, lookup)).toBe("Orchestrator");
  });

  it("a person's message is named by its userId", () => {
    const said = {
      role: "user",
      authorType: "human",
      userId: "owner-1",
      // Ignored for a person, even when present.
      metadata: { agentId: "agents-row-orchestrator" },
    };
    expect(resolveMessageSpeaker(said, lookup)).toBe("Antoine");
  });

  it("an agent is the author when authorType or role says so", () => {
    expect(isAgentSpokenMessage({ authorType: "ai_agent" })).toBe(true);
    expect(isAgentSpokenMessage({ authorType: "bot", role: "system" })).toBe(
      true
    );
    // Relay's transcript carries only `role`.
    expect(isAgentSpokenMessage({ role: "assistant" })).toBe(true);
    expect(isAgentSpokenMessage({ role: "user", authorType: "human" })).toBe(
      false
    );
    expect(isAgentSpokenMessage({ role: "user", authorType: "external" })).toBe(
      false
    );
  });

  it("a bot notice whose userId is 'system' or the owner names no one", () => {
    expect(
      messageSpeakerIds({
        role: "assistant",
        authorType: "bot",
        userId: "system",
      })
    ).toEqual([]);
  });
});

// Finding ecfa9a1e: an imported mail is stored with the OWNER as `userId`
// (the row belongs to them) and `authorType` "external"; read by `userId`,
// every mail the owner received was "You".
describe("a message from outside the pod", () => {
  const mail = {
    role: "user",
    authorType: "external",
    userId: "owner-1",
    metadata: {
      sender: {
        name: "Bybit",
        externalId: "noreply@bybit.com",
        externalSource: "gmail",
        synapUserId: null,
      },
    },
  };

  it("is never spoken by the owner it belongs to", () => {
    expect(messageSpeakerIds(mail)).toEqual([]);
    expect(resolveMessageSpeaker(mail, lookup)).toBeUndefined();
  });

  it("is named by its sender, else the sender's address", () => {
    expect(externalSpeakerName(mail)).toBe("Bybit");
    expect(
      externalSpeakerName({
        ...mail,
        metadata: {
          sender: { name: " ", externalId: "notifications@github.com" },
        },
      })
    ).toBe("notifications@github.com");
  });

  it("with no recorded sender has no name: never the owner", () => {
    const bare = { role: "user", authorType: "external", userId: "owner-1" };
    expect(externalSpeakerName(bare)).toBeNull();
    expect(resolveMessageSpeaker(bare, lookup)).toBeUndefined();
  });

  it("is spoken by the pod user its sender is linked to", () => {
    const linked = {
      ...mail,
      metadata: { sender: { name: "Antoine", synapUserId: "owner-1" } },
    };
    expect(messageSpeakerIds(linked)).toEqual(["owner-1"]);
  });

  it("names no outside sender on a message written in the pod", () => {
    expect(
      externalSpeakerName({
        role: "user",
        authorType: "human",
        userId: "owner-1",
        metadata: { sender: { name: "Someone" } },
      })
    ).toBeNull();
  });
});

// A mail or a LinkedIn message a person sent: the row says "assistant", because
// it is the pod's side of the conversation, and "human", because a person wrote it.
describe("a message sent through a person's own account", () => {
  const sent = {
    role: "assistant",
    authorType: "human",
    direction: "outbound",
    userId: "owner-1",
  };

  it("is spoken by that person", () => {
    expect(isPersonSentMessage(sent)).toBe(true);
    expect(isAgentSpokenMessage(sent)).toBe(false);
    expect(resolveMessageSpeaker(sent, lookup)).toBe("Antoine");
  });

  it.each([
    ["an old AI reply or a notice of the pod, with no direction", undefined],
    ["the same, read as null", null],
    ["one that arrived", "inbound"],
  ])("without having been sent it is not: %s", (_what, direction) => {
    const row = { ...sent, direction };
    expect(isPersonSentMessage(row)).toBe(false);
    expect(isAgentSpokenMessage(row)).toBe(true);
    expect(messageSpeakerIds(row)).toEqual([]);
  });

  it("sent by an AI for them, it is the AI's", () => {
    const byAi = {
      ...sent,
      authorType: "ai_agent",
      routedTeammateId: "agent-user-scout",
    };
    expect(isAgentSpokenMessage(byAi)).toBe(true);
    expect(resolveMessageSpeaker(byAi, lookup)).toBe("Scout");
    expect(messageSpeakerIds(byAi)).not.toContain("owner-1");
  });

  it("sent by someone else in the space, it is theirs, and stays theirs when no name is known", () => {
    const theirs = { ...sent, userId: "colleague-1" };
    expect(isAgentSpokenMessage(theirs)).toBe(false);
    expect(messageSpeakerIds(theirs)).toEqual(["colleague-1"]);
    expect(resolveMessageSpeaker(theirs, lookup)).toBeUndefined();
  });
});

describe("UNNAMED_AGENT_NAME", () => {
  it("is the phone's word for an unknown agent, so both surfaces say the same", () => {
    expect(UNNAMED_AGENT_NAME).toBe("AI");
  });
});
