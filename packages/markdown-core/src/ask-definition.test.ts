import { describe, it, expect } from "vitest";
import { parseMarkdown } from "./processor.js";
import {
  readEmbed,
  rewriteAskDefinitions,
  scanAskDefinitions,
  unchangedAskBlocks,
  serializeEmbed,
  ASK_DEFINITION_UNMATERIALIZED,
} from "./embeds.js";

const SESSION = "6f1c2b0e-0a52-4c4e-9d33-2d6c0f6d9a11";
const ASK = `{ "key": "which-database", "label": "Which database?", "ask": { "mode": "choose", "options": [ { "label": "PostgreSQL", "recommended": true }, { "label": "SQLite" } ] } }`;

const definition = (json = ASK, prose = "Which database do you prefer?") =>
  [":::synap-ask", "```json", json, "```", "", prose, ":::"].join("\n");

function embedOf(markdown: string) {
  const tree = parseMarkdown(markdown) as any;
  return readEmbed(
    tree.children.find((n: any) => n.type === "containerDirective")
  )!;
}

describe("scanAskDefinitions", () => {
  it("reads a definition: props decoded, prose kept as the fallback", () => {
    const md = `# Plan\n\n${definition()}\n\nAfter.`;
    const scan = scanAskDefinitions(md);
    expect(scan.problems).toEqual([]);
    expect(scan.definitions).toHaveLength(1);
    const d = scan.definitions[0]!;
    expect(d.line).toBe(3);
    expect(d.props).toMatchObject({ key: "which-database" });
    expect(d.fallback.trim()).toBe("Which database do you prefer?");
    expect([d.startLine, d.endLine]).toEqual([2, 8]);
  });

  it("a reference form is not a definition (idempotent input)", () => {
    const ref = serializeEmbed({
      directive: "synap-ask",
      ref: { sessionId: SESSION, slot: "which-database" },
      fallback: "Which?",
    });
    expect(scanAskDefinitions(ref)).toEqual({ definitions: [], problems: [] });
  });

  it("a half or empty reference is no definition, and a problem: it names no question", () => {
    const md = `:::synap-ask{slot="x"}\n\`\`\`json\n${ASK}\n\`\`\`\n:::`;
    const half = scanAskDefinitions(md);
    expect(half.definitions).toEqual([]);
    expect(half.problems[0]?.message).toMatch(/both `sessionId` and `slot`/);
    const empty = scanAskDefinitions(
      ':::synap-ask{sessionId="" slot=""}\nQ?\n:::'
    );
    expect(empty.problems[0]?.message).toMatch(/both `sessionId` and `slot`/);
  });

  it("no props block and no reference: a problem (it names nothing), never a definition", () => {
    const prose = scanAskDefinitions(":::synap-ask\nJust prose.\n:::");
    expect(prose.definitions).toEqual([]);
    expect(prose.problems).toEqual([
      {
        line: 1,
        message: expect.stringMatching(/names no question/),
        text: ":::synap-ask\nJust prose.\n:::",
      },
    ]);
    expect(scanAskDefinitions(":::synap-ask\n:::").problems).toHaveLength(1);
  });

  it("its JSON written bare (no ```json fence, document 7684aee5's shape): a problem naming the fence", () => {
    const md = [
      "### Decisions for you",
      ":::synap-ask",
      '{"mode":"choose","prompt":"A1: where?","options":[{"label":"Nowhere","value":"none","recommended":true},{"label":"Everywhere","value":"all"}]}',
      ":::",
      ":::synap-ask",
      '{"mode":"choose","prompt":"Scope?","options":[{"label":"Small","value":"s"}]}',
      ":::",
    ].join("\n");
    const scan = scanAskDefinitions(md);
    expect(scan.definitions).toEqual([]);
    expect(scan.problems.map((p) => p.line)).toEqual([2, 5]);
    expect(scan.problems[0]!.message).toMatch(/not in a ```json block/);
    // The reader agrees it draws nothing: the scanner and the reader see the same block.
    expect(embedOf(md).diagnostics.map((d) => d.code)).toContain("missing-ref");
  });

  it("a prose-only ask the renderer does not read (a 4-space code block, an HTML comment) is left alone; one indented 1-3 spaces is read, so held", () => {
    expect(scanAskDefinitions("    :::synap-ask\n    prose\n    :::")).toEqual({
      definitions: [],
      problems: [],
    });
    expect(
      scanAskDefinitions("  :::synap-ask\n  prose\n  :::").problems
    ).toHaveLength(1);
    expect(scanAskDefinitions("<!--\n:::synap-ask\n{}\n:::\n-->")).toEqual({
      definitions: [],
      problems: [],
    });
  });

  it("bad JSON, non-object JSON and an unclosed json fence are problems, never definitions", () => {
    const bad = scanAskDefinitions(definition("{ nope"));
    expect(bad.definitions).toEqual([]);
    expect(bad.problems[0]!.message).toMatch(/not valid JSON/);
    expect(scanAskDefinitions(definition("[1]")).problems[0]!.message).toMatch(
      /must be a JSON object/
    );
    const unclosed = scanAskDefinitions(":::synap-ask\n```json\n{}\n:::\n");
    expect(unclosed.problems[0]!.message).toMatch(/never closed/);
  });

  it("an unterminated definition is a problem", () => {
    const md = `:::::synap-section{id="a"}\n:::synap-ask\n\`\`\`json\n${ASK}\n\`\`\`\nprose\n:::::`;
    // closed only by its parent: not materializable
    expect(scanAskDefinitions(md).problems[0]!.message).toMatch(/never closed/);
  });

  it("a fake directive inside a code fence is NOT materialized", () => {
    const md = [
      "Example:",
      "",
      "````md",
      definition(),
      "````",
      "",
      "End.",
    ].join("\n");
    expect(scanAskDefinitions(md)).toEqual({ definitions: [], problems: [] });
  });

  it("a definition nested in another ask's fallback is that ask's prose", () => {
    // hand-build: an outer ask whose fallback holds a definition
    const md = [
      "::::synap-ask",
      "```json",
      ASK,
      "```",
      definition(),
      "::::",
    ].join("\n");
    const scan = scanAskDefinitions(md);
    expect(scan.definitions).toHaveLength(1);
    expect(scan.definitions[0]!.startLine).toBe(0);
    expect(scan.definitions[0]!.fallback).toContain(":::synap-ask");
  });

  it("an opener with leading spaces is a problem: the renderer does not read it as the same block", () => {
    const md = definition()
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n");
    const scan = scanAskDefinitions(md);
    expect(scan.definitions).toEqual([]);
    expect(scan.problems[0]?.message).toMatch(/beginning of a line/);
  });

  it("only a first info word `json` is the props block (what readEmbed reads): ```json-x is not", () => {
    const notJson = scanAskDefinitions(
      definition().replace("```json", "```json-x")
    );
    expect(notJson.definitions).toEqual([]);
    // …and with no props block and no reference, the block names nothing.
    expect(notJson.problems[0]?.message).toMatch(/names no question/);
    // `json` followed by more info words is still the renderer's props block.
    expect(
      scanAskDefinitions(definition().replace("```json", "```json title=x"))
        .definitions
    ).toHaveLength(1);
  });

  it("a definition inside an HTML comment is not an ask: the reader draws nothing there, so it is neither filed nor refused", () => {
    expect(scanAskDefinitions(`<!--\n${definition()}\n-->`)).toEqual({
      definitions: [],
      problems: [],
    });
    // …and after the comment closes it is a definition again.
    expect(
      scanAskDefinitions(`<!-- note -->\n${definition()}`).definitions
    ).toHaveLength(1);
  });

  it("two definitions are both found, in order; one inside a section too", () => {
    const md = [
      definition(),
      "",
      ':::::synap-section{id="s"}',
      definition(ASK.replace("which-database", "which-cache")),
      ":::::",
    ].join("\n");
    const scan = scanAskDefinitions(md);
    expect(scan.definitions.map((d) => d.props.key)).toEqual([
      "which-database",
      "which-cache",
    ]);
  });
});

describe("rewriteAskDefinitions", () => {
  it("writes exactly what serializeEmbed writes for the reference form", () => {
    const md = `# Plan\n\n${definition()}\n\nAfter.`;
    const [d] = scanAskDefinitions(md).definitions;
    const out = rewriteAskDefinitions(md, [
      { definition: d!, sessionId: SESSION, slot: "which-database" },
    ]);
    const expected = serializeEmbed({
      directive: "synap-ask",
      ref: { sessionId: SESSION, slot: "which-database" },
      fallback: "Which database do you prefer?",
    });
    expect(out).toBe(`# Plan\n\n${expected}\n\nAfter.`);
    expect(out).toContain(
      `:::synap-ask{sessionId="${SESSION}" slot="which-database"}`
    );
    expect(out).not.toContain("```json");
  });

  it("the result reads back as a valid reference with the prose as fallback; rescanning finds nothing (idempotent)", () => {
    const md = definition();
    const [d] = scanAskDefinitions(md).definitions;
    const out = rewriteAskDefinitions(md, [
      { definition: d!, sessionId: SESSION, slot: "which-database" },
    ]);
    const e = embedOf(out);
    expect(e.ref).toEqual({ sessionId: SESSION, slot: "which-database" });
    expect(e.diagnostics).toEqual([]);
    expect(scanAskDefinitions(out)).toEqual({ definitions: [], problems: [] });
    expect(rewriteAskDefinitions(out, [])).toBe(out);
  });

  it("rewrites several definitions without shifting each other's lines", () => {
    const md = [
      definition(),
      "",
      "mid",
      "",
      definition(ASK.replace("which-database", "b"), "Second?"),
    ].join("\n");
    const scan = scanAskDefinitions(md);
    const out = rewriteAskDefinitions(
      md,
      scan.definitions.map((definition, i) => ({
        definition,
        sessionId: SESSION,
        slot: `k${i}`,
      }))
    );
    expect(out).toContain(`slot="k0"`);
    expect(out).toContain(`slot="k1"`);
    expect(out).toContain("mid");
    expect(out).toContain("Second?");
    expect(scanAskDefinitions(out).definitions).toEqual([]);
  });

  it("keeps a fallback with nested embeds and fences byte-for-byte", () => {
    const prose = [
      "See:",
      "",
      '::::synap-entity{id="e1"}',
      "Fallback",
      "::::",
    ].join("\n");
    const md = definition(ASK, prose)
      .replace(":::synap-ask", ":::::synap-ask")
      .replace(/\n:::$/, "\n:::::");
    const [d] = scanAskDefinitions(md).definitions;
    const out = rewriteAskDefinitions(md, [
      { definition: d!, sessionId: SESSION, slot: "which-database" },
    ]);
    expect(out).toContain('::::synap-entity{id="e1"}');
    expect(embedOf(out).ref).toEqual({
      sessionId: SESSION,
      slot: "which-database",
    });
  });
});

describe("readEmbed on an unmaterialized definition", () => {
  it("stays a missing-ref error, and says what happened", () => {
    const e = embedOf(definition());
    const d = e.diagnostics.find((x) => x.code === "missing-ref");
    expect(d?.severity).toBe("error");
    expect(d?.message).toBe(ASK_DEFINITION_UNMATERIALIZED);
  });

  it("a bare synap-ask keeps the original sentence (reference rule not weakened)", () => {
    const e = embedOf(':::synap-ask{sessionId="x"}\nprose\n:::');
    expect(
      e.diagnostics.find((x) => x.code === "missing-ref")?.message
    ).toMatch(/sessionId and slot/);
  });
});

describe("scanAskDefinitions: what a reader would draw decides what is an ask (one line pass)", () => {
  const BARE = ':::synap-ask\n{"mode":"confirm","prompt":"Go?"}\n:::';

  it("a `<!--` in a code span or a code fence before a bare ask does not hide it", () => {
    for (const before of [
      "Write `<!--` to open a comment.",
      "```html\n<!-- an example -->\n<!--\n```",
    ]) {
      const scan = scanAskDefinitions(`${before}\n\n${BARE}\n`);
      expect(scan.problems, before).toHaveLength(1);
      expect(scan.problems[0]!.message).toMatch(/not in a ```json block/);
    }
  });

  it("an ask in a quote or a list item is a problem: the reader draws it, and no question is filed there", () => {
    const quoted = scanAskDefinitions(
      `> ${definition().split("\n").join("\n> ")}`
    );
    expect(quoted.definitions).toEqual([]);
    expect(quoted.problems[0]?.message).toMatch(/inside a quote or a list/);
    const listed = scanAskDefinitions(
      `- item\n\n  ${definition().split("\n").join("\n  ")}`
    );
    expect(listed.definitions).toEqual([]);
    expect(listed.problems[0]?.message).toMatch(/inside a quote or a list/);
  });

  it("a leaf or inline synap-ask is a problem (it draws nothing)", () => {
    expect(
      scanAskDefinitions('::synap-ask{mode="confirm"}').problems[0]?.message
    ).toMatch(/not a leaf or inline/);
    expect(
      scanAskDefinitions("Answer :synap-ask[this] please.").problems[0]?.message
    ).toMatch(/not a leaf or inline/);
  });

  it("a reference with both attributes filled is neither, in a quote too", () => {
    const ref = `:::synap-ask{sessionId="${SESSION}" slot="x"}\nQ?\n:::`;
    expect(scanAskDefinitions(`> ${ref.split("\n").join("\n> ")}`)).toEqual({
      definitions: [],
      problems: [],
    });
  });

  it("`unchanged` leaves alone a block carried back byte-identical, and judges one added or changed", () => {
    const stored = `# Plan\n\n${BARE}\n\nText.`;
    const edited = stored.replace("Text.", "Text, edited.");
    const keep = unchangedAskBlocks(stored, edited);
    expect(scanAskDefinitions(edited, { unchanged: keep })).toEqual({
      definitions: [],
      problems: [],
    });
    // A second copy of the same block is ADDED: judged.
    const twice = `${edited}\n\n${BARE}\n`;
    expect(
      scanAskDefinitions(twice, {
        unchanged: unchangedAskBlocks(stored, twice),
      }).problems
    ).toHaveLength(2);
    // A changed block is judged.
    const changed = stored.replace("Go?", "Go now?");
    expect(
      scanAskDefinitions(changed, {
        unchanged: unchangedAskBlocks(stored, changed),
      }).problems
    ).toHaveLength(1);
    // An unchanged DEFINITION is not filed again either.
    const withDef = `${stored}\n\n${definition()}\n`;
    expect(
      scanAskDefinitions(withDef, {
        unchanged: unchangedAskBlocks(withDef, withDef),
      }).definitions
    ).toEqual([]);
  });

  // The best of five runs, in ms, floored at 5 ms: a ratio of two times is
  // read on inputs large enough that a scheduler blip cannot dominate it.
  const timed = (run: () => void) => {
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      run();
      best = Math.min(best, performance.now() - t0);
    }
    return Math.max(best, 5);
  };

  it("scans in linear time: 4x the body (and its asks) costs well under 9x (quadratic is 16x)", () => {
    const body = (asks: number) => {
      const filler = "Some prose that goes on for a while. ".repeat(70);
      const parts: string[] = [];
      for (let i = 0; i < asks; i++)
        parts.push(filler, i % 2 ? BARE : definition());
      return parts.join("\n\n");
    };
    const small = body(400);
    const big = body(1_600);
    expect(big.length).toBeGreaterThan(4_000_000);
    const scan = scanAskDefinitions(big);
    expect(scan.definitions).toHaveLength(800);
    expect(scan.problems).toHaveLength(800);
    const ratio =
      timed(() => scanAskDefinitions(big)) /
      timed(() => scanAskDefinitions(small));
    expect(ratio).toBeLessThan(9);
  });

  it('one long line of `:synap-ask{a="` mentions reads in linear time (each mention is bounded)', () => {
    const line = (n: number) => ':synap-ask{a="'.repeat(n);
    const small = line(2_500);
    const big = line(10_000);
    // Each attribute block is invalid (its quoted value runs into the next
    // mention): plain text to micromark, so nothing is held.
    expect(scanAskDefinitions(big).problems).toEqual([]);
    const ratio =
      timed(() => scanAskDefinitions(big)) /
      timed(() => scanAskDefinitions(small));
    expect(ratio).toBeLessThan(9);
  });

  it("prose that only MENTIONS an ask is plain text to the reader: never a problem", () => {
    for (const prose of [
      "See the :::synap-ask block below.",
      ":::synap-ask blocks are how a question is asked.",
      "::synap-ask is a leaf, which draws nothing.",
      "An escaped \\:synap-ask stays text.",
      "Two colons ::synap-ask mid-line.",
      "| syntax |\n| --- |\n| :::synap-ask |",
    ]) {
      expect(scanAskDefinitions(prose), prose).toEqual({
        definitions: [],
        problems: [],
      });
    }
    // One colon after a word is still a text directive (micromark 4).
    expect(scanAskDefinitions("x:synap-ask").problems).toHaveLength(1);
  });

  it("a code fence left open in a list item ends with the item: a root definition after it is judged", () => {
    const md = `- item\n  \`\`\`js\n  code\n\n${definition()}\n`;
    const scan = scanAskDefinitions(md);
    expect(scan.definitions).toEqual([]);
    expect(scan.problems[0]?.message).toMatch(/block left open above it/);
  });

  it("an unclosed ask is bounded to its opener: an edit below it leaves it unchanged", () => {
    const open = BARE.replace(/\n:::$/, "");
    const stored = `Intro.\n\n${open}\n\nWe ship on Friday.`;
    expect(scanAskDefinitions(stored).problems).toHaveLength(1);
    const edited = stored.replace("Friday", "Monday");
    expect(
      scanAskDefinitions(edited, {
        unchanged: unchangedAskBlocks(stored, edited),
      }).problems
    ).toEqual([]);
  });
});
