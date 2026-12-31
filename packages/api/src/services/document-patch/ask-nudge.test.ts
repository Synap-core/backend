import { describe, it, expect } from "vitest";
import {
  ASK_DEFERRAL_NUDGE,
  ASK_NUDGE,
  askNudgeFor,
  askRefusalFor,
  assertNoBuriedAsk,
  findDeferredQuestions,
  findProseQuestion,
  patchOpTexts,
} from "./ask-nudge.js";

const Q =
  "# Plan\n\n## Open questions\n\n- Should we ship the change on Friday?\n";
const ASK =
  ':::synap-ask\n```json\n{"ask":{"mode":"confirm","prompt":"Ship?"}}\n```\n\nShip?\n:::\n';

describe("ask nudge", () => {
  it("nudges a prose question under a question heading", () => {
    expect(askNudgeFor([Q])).toBe(ASK_NUDGE);
    expect(
      findProseQuestion(
        "## Decisions needed\n\n1. **Which vendor do we pick?**\n"
      )
    ).toBe("Which vendor do we pick?");
  });
  it("is quiet when an ask block exists, definition or reference", () => {
    expect(askNudgeFor([Q + ASK])).toBeNull();
    expect(
      askNudgeFor([Q + ':::synap-ask{sessionId="s" slot="k"}\n:::\n'])
    ).toBeNull();
  });
  it("is quiet outside question headings, in code, and for rhetorical prose", () => {
    expect(askNudgeFor(["# Notes\n\nWhy does this matter?\n"])).toBeNull();
    expect(
      askNudgeFor(["## Open questions\n\n```\nWhat is this thing here?\n```\n"])
    ).toBeNull();
    expect(askNudgeFor(["## Open questions\n\nNone.\n"])).toBeNull();
  });
  it("is quiet when the document already holds an ask the patch does not touch", () => {
    expect(
      askNudgeFor(patchOpTexts([{ op: "append", body: Q } as never]), ASK + Q)
    ).toBeNull();
  });
  it("tells a document that sends the reader elsewhere for its questions to hold them", () => {
    // The founder's case (27 Dec 2026): a proposal that ended this way.
    const deferred =
      "# Review inside the editor\n\n## Two things I need from you\n\nSee the questions on the session page.\n";
    expect(askNudgeFor([deferred])).toBe(ASK_DEFERRAL_NUDGE);
    expect(findDeferredQuestions(deferred)).toBe(
      "See the questions on the session page."
    );
    expect(askNudgeFor(["Answer the asks in the room when you can.\n"])).toBe(
      ASK_DEFERRAL_NUDGE
    );
    expect(askNudgeFor(["Les deux questions sont sur la session.\n"])).toBe(
      ASK_DEFERRAL_NUDGE
    );
    // The heading alone now reads as a question section.
    expect(
      findProseQuestion(
        "## Two things I need from you\n\n- Ship it on Friday?\n"
      )
    ).toBe("Ship it on Friday?");
  });
  it("is quiet on a line that only mentions asks near a room", () => {
    // The founder's own design section (28 Dec 2026) tripped the looser form.
    expect(
      askNudgeFor([
        "**The founder's ask (28 Dec 2026):** when an AI asks him to decide, he answers in the room.\n",
      ])
    ).toBeNull();
    expect(
      askNudgeFor(["Questions for the person are answered in the room.\n"])
    ).toBeNull();
  });
  it("is quiet on a deferral once the document holds the asks, and on prose about sessions", () => {
    const deferred =
      "## What I need from you\n\nSee the questions on the session page.\n";
    expect(
      askNudgeFor([deferred + ':::synap-ask{sessionId="s" slot="k"}\n:::\n'])
    ).toBeNull();
    expect(
      askNudgeFor(["The session page lists runs; a room shows messages.\n"])
    ).toBeNull();
    expect(
      askNudgeFor(["```\nsee the questions on the session page\n```\n"])
    ).toBeNull();
  });
  it("reads a section op's title as its heading", () => {
    const texts = patchOpTexts([
      {
        op: "upsert_section",
        id: "q",
        title: "Open questions",
        body: "- Which one do you want?",
      } as never,
    ]);
    expect(askNudgeFor(texts)).toBe(ASK_NUDGE);
  });
});

describe("ask refusal (agent writes only)", () => {
  it("refuses an agent's prose question, says nothing was written, quotes the line and gives the fix", () => {
    const msg = askRefusalFor([Q]);
    expect(msg).toContain("NOTHING WAS WRITTEN");
    expect(msg).toContain("Should we ship the change on Friday?");
    expect(msg).toContain(":::synap-ask");
    expect(msg).toContain('sessionId="…" slot="…"');
    expect(() => assertNoBuriedAsk(true, [Q])).toThrow(/NOTHING WAS WRITTEN/);
    try {
      assertNoBuriedAsk(true, [Q]);
    } catch (e) {
      expect((e as { code?: string }).code).toBe("BAD_REQUEST");
    }
  });
  it("refuses an agent's deferral to the session's questions", () => {
    const deferred = "See the questions on the session page.\n";
    expect(askRefusalFor([deferred])).toContain("sends the reader elsewhere");
    expect(() => assertNoBuriedAsk(true, [deferred])).toThrow(
      /NOTHING WAS WRITTEN/
    );
  });
  it("clips a long offending line", () => {
    const long = `## Open questions\n\n- ${"Should we really do this? ".repeat(20)}\n`;
    expect(askRefusalFor([long])!.length).toBeLessThan(900);
  });
  it("never refuses a human's write", () => {
    expect(() => assertNoBuriedAsk(false, [Q])).not.toThrow();
  });
  it("does not refuse a document that holds an ask block", () => {
    expect(askRefusalFor([Q + ASK])).toBeNull();
    expect(() => assertNoBuriedAsk(true, [Q + ASK])).not.toThrow();
    expect(
      askRefusalFor(patchOpTexts([{ op: "append", body: Q } as never]), ASK + Q)
    ).toBeNull();
  });
});
