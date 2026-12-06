/**
 * EDITING MAKES IT YOURS, the pure half: which sections a person's save takes
 * over. Each case is the input that DISCRIMINATES one rule (the edit a weaker
 * rule would get wrong), not one every rule agrees on.
 */
import { describe, it, expect } from "vitest";
import { takeOverEditedSections } from "./take-over-edited-sections.js";

const ai = (id: string, body: string, extra = "") =>
  [
    `::::synap-section{id="${id}" owner="ai" author="agent-1" authorName="Claude Code" proposal="p-1"${extra}}`,
    `## ${id}`,
    "",
    body,
    "::::",
  ].join("\n");
const human = (id: string, body: string) =>
  [
    `::::synap-section{id="${id}" owner="human"}`,
    `## ${id}`,
    "",
    body,
    "::::",
  ].join("\n");
const doc = (...blocks: string[]) => `# Title\n\n${blocks.join("\n\n")}\n`;

describe("takeOverEditedSections", () => {
  it("takes over an AI section whose body the person changed, keeping who wrote it first", () => {
    const before = doc(ai("a", "Agent text."));
    const after = doc(ai("a", "Agent text, then mine."));
    const r = takeOverEditedSections(before, after);
    expect(r.takenOver).toEqual(["a"]);
    expect(r.content).toContain('owner="human"');
    expect(r.content).not.toContain('owner="ai"');
    // the history stays in the text: the time mark still says who and which request
    expect(r.content).toContain('authorName="Claude Code"');
    expect(r.content).toContain('proposal="p-1"');
    expect(r.content).toContain("Agent text, then mine.");
  });

  it("leaves an AI section the person did not touch with the agent, and takes only the edited one", () => {
    const before = doc(ai("a", "One."), ai("b", "Two."));
    const after = doc(ai("a", "One."), ai("b", "Two, edited."));
    const r = takeOverEditedSections(before, after);
    expect(r.takenOver).toEqual(["b"]);
    expect(r.content).toContain(ai("a", "One."));
  });

  it("takes over nothing when only text outside the sections changed", () => {
    const before = doc(ai("a", "One."));
    const after = before.replace("# Title", "# New title");
    expect(takeOverEditedSections(before, after)).toEqual({
      content: after,
      takenOver: [],
    });
  });

  it("does not touch a person's section, nor one the editor already flipped to human", () => {
    const before = doc(human("h", "Mine."), ai("a", "One."));
    const after = doc(human("h", "Mine, again."), human("a", "One, edited."));
    expect(takeOverEditedSections(before, after)).toEqual({
      content: after,
      takenOver: [],
    });
  });

  it("does not treat a section the person added as taken over", () => {
    const before = doc(ai("a", "One."));
    const after = doc(ai("a", "One."), ai("new", "Pasted agent block."));
    expect(takeOverEditedSections(before, after).takenOver).toEqual([]);
  });

  it("does not guess when a section id repeats", () => {
    const before = doc(ai("a", "One."), ai("a", "Two."));
    const after = doc(ai("a", "One!"), ai("a", "Two."));
    expect(takeOverEditedSections(before, after)).toEqual({
      content: after,
      takenOver: [],
    });
  });

  it("keeps the fence length and every other attribute of the opener", () => {
    const before = doc(ai("a", "One.", ' status="open"'));
    const after = doc(ai("a", "One!", ' status="open"'));
    const r = takeOverEditedSections(before, after);
    expect(r.content).toContain(
      '::::synap-section{id="a" owner="human" author="agent-1" authorName="Claude Code" proposal="p-1" status="open"}'
    );
  });
});
