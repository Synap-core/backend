import { describe, expect, it } from "vitest";
import {
  attemptFor,
  chargeChoices,
  composerShows,
  deliveryKey,
  leadBlock,
  leadWord,
  needsClamp,
  previewLine,
  WORD_CLAMP_CHARS,
  type LeadMessage,
} from "./goal-lead-model";

const at = (n: number) => new Date(2026, 11, 20, 10, n).toISOString();
const agent = (id: string, n: number, extra: Partial<LeadMessage> = {}) => ({
  id,
  role: "assistant",
  authorType: "ai_agent",
  content: `agent ${id}`,
  timestamp: at(n),
  ...extra,
});
const person = (id: string, n: number, extra: Partial<LeadMessage> = {}) => ({
  id,
  role: "user",
  authorType: "human",
  content: `person ${id}`,
  timestamp: at(n),
  ...extra,
});
const question = (id: string, n: number) =>
  agent(id, n, { metadata: { roomPost: { kind: "question" } } });

describe("leadWord — the newest word an agent wrote", () => {
  it("is the newest agent message, whoever spoke after it", () => {
    const w = leadWord([person("p2", 5), agent("a2", 4), agent("a1", 1)]);
    expect(w.agent?.id).toBe("a2");
    expect(w.waiting?.id).toBe("p2");
    expect(w.asking).toBe(false);
  });

  it("leaves the pod's own lines and an outside contact's out of both", () => {
    const system = {
      id: "s",
      role: "system",
      authorType: "bot",
      content: "x",
      timestamp: at(9),
    };
    const outside = person("o", 8, { authorType: "external" });
    const w = leadWord([system, outside, agent("a", 1)]);
    expect(w.agent?.id).toBe("a");
    expect(w.waiting).toBeNull();
  });

  it("a person's message older than the word is answered, not waiting", () => {
    const w = leadWord([agent("a", 5), person("p", 2)]);
    expect(w.agent?.id).toBe("a");
    expect(w.waiting).toBeNull();
  });

  it("with no agent word, the person's newest message still waits", () => {
    const w = leadWord([person("p2", 3), person("p1", 1)]);
    expect(w.agent).toBeNull();
    expect(w.waiting?.id).toBe("p2");
  });

  it("an empty read has neither", () => {
    expect(leadWord([])).toEqual({ agent: null, asking: false, waiting: null });
  });

  it("an open question is flagged, so Needs you alone draws it", () => {
    const w = leadWord([question("q", 5), agent("a", 1)]);
    expect(w.agent?.id).toBe("q");
    expect(w.asking).toBe(true);
  });

  it("a question that is not the newest agent message is not what is shown", () => {
    // The lead spoke again after asking: its newest word is the update.
    const w = leadWord([agent("update", 6), question("q", 5)]);
    expect(w.agent?.id).toBe("update");
    expect(w.asking).toBe(false);
  });

  it("an update (not a question) is never flagged", () => {
    const update = agent("u", 5, {
      metadata: { roomPost: { kind: "update" } },
    });
    expect(leadWord([update]).asking).toBe(false);
  });
});

describe("needsClamp", () => {
  it("clamps a long text and a tall one, never a short one", () => {
    expect(needsClamp("short")).toBe(false);
    expect(needsClamp("x".repeat(WORD_CLAMP_CHARS))).toBe(false);
    expect(needsClamp("x".repeat(WORD_CLAMP_CHARS + 1))).toBe(true);
    expect(needsClamp(Array(9).fill("a").join("\n"))).toBe(true);
    expect(needsClamp(Array(8).fill("a").join("\n"))).toBe(false);
  });
});

describe("leadBlock — what is drawn, and whether the composer shows", () => {
  it("an open goal draws it in full, with or without a room yet", () => {
    for (const conversationId of ["room-1", null]) {
      const block = leadBlock({ closed: false, conversationId });
      expect(block).toBe("full");
      expect(composerShows(block)).toBe(true);
    }
  });

  it("a pod that does not say draws nothing, open or closed", () => {
    expect(leadBlock({ closed: false, conversationId: undefined })).toBe(
      "hidden"
    );
    expect(leadBlock({ closed: true, conversationId: undefined })).toBe(
      "hidden"
    );
  });

  it("a closed goal keeps the transcript door and takes no line", () => {
    const block = leadBlock({ closed: true, conversationId: "room-1" });
    expect(block).toBe("door");
    expect(composerShows(block)).toBe(false);
  });

  it("a closed goal that never had a conversation has no door to show", () => {
    expect(leadBlock({ closed: true, conversationId: null })).toBe("hidden");
  });
});

describe("chargeChoices — who may be put in charge", () => {
  const rows = [
    { id: "a", status: "active", title: "Writer" },
    { id: "b", status: "closed", title: "Done one" },
    { id: "c", status: "active", title: "Lead already" },
    { id: "d", status: "paused", title: "Paused one" },
  ];
  it("offers the active sessions only", () => {
    expect(chargeChoices(rows, null).map((c) => c.id)).toEqual(["a", "c"]);
  });
  it("leaves the lead itself out", () => {
    expect(chargeChoices(rows, { sessionId: "c" }).map((c) => c.id)).toEqual([
      "a",
    ]);
  });
  it("none active: nothing to offer, so no menu", () => {
    expect(chargeChoices([rows[1]!, rows[3]!], null)).toEqual([]);
  });
});

describe("previewLine — who gets the line", () => {
  it("names the session in charge", () => {
    expect(
      previewLine({ holder: { kind: "session", title: "Writer" } })
    ).toEqual({ key: "goal.lead.to.session", name: "Writer" });
  });
  it("says somebody for a session the reader may not see", () => {
    expect(previewLine({ holder: { kind: "somebody" } }).key).toBe(
      "goal.lead.to.somebody"
    );
  });
  it("says nobody when nobody leads", () => {
    expect(previewLine({ holder: null }).key).toBe("goal.lead.to.nobody");
  });
});

describe("deliveryKey — the five answers, in words", () => {
  it("maps each delivery to its own sentence", () => {
    const keys = (
      ["woken", "delivered", "nobody_to_wake", "unknown", "answered"] as const
    ).map(deliveryKey);
    expect(new Set(keys).size).toBe(5);
    expect(deliveryKey("nobody_to_wake")).toBe("goal.lead.sent.nobody");
  });
  it("a delivery this page does not know reads as unknown, never a raw token", () => {
    expect(deliveryKey("teleported")).toBe("goal.lead.sent.unknown");
    expect(deliveryKey("toString")).toBe("goal.lead.sent.unknown");
  });
});

describe("attemptFor — a retry of the same words reuses its id", () => {
  let n = 0;
  const mint = () => `id-${++n}`;
  it("mints for the first send", () => {
    expect(attemptFor(null, "hello", null, mint)).toEqual({
      answering: null,
      text: "hello",
      id: "id-1",
    });
  });
  it("the same words sent as an answer are another message", () => {
    const beside = attemptFor(null, "EU", null, mint);
    const answer = attemptFor(beside, "EU", "q", mint);
    expect(answer).not.toBe(beside);
    expect(answer.answering).toBe("q");
    expect(attemptFor(answer, "EU", "q", mint)).toBe(answer);
  });

  it("keeps the id for the same text, even with stray spaces", () => {
    const first = attemptFor(null, "hello", null, mint);
    expect(attemptFor(first, "  hello \n", null, mint)).toBe(first);
  });
  it("mints a new id for other words", () => {
    const first = attemptFor(null, "hello", null, mint);
    const second = attemptFor(first, "hello again", null, mint);
    expect(second.id).not.toBe(first.id);
    expect(second.text).toBe("hello again");
  });
});
