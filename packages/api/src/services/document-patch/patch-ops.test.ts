/**
 * The document patch door's PURE half: ops + floors, driven with real markdown
 * through the real section scanner and the real markdown-core parser.
 *
 * Each floor is asserted on the input that DISCRIMINATES it — the edit a
 * weaker rule would let through — not on an input every rule refuses.
 */

import { describe, it, expect } from "vitest";
import {
  DocumentPatchOpsSchema,
  previewPatch,
  removedEmbeds,
  isSectionOnlyPatch,
  isWholeRewrite,
  changesPageCode,
  renderDocumentPatch,
  resolvePatchFields,
  resolvePatchTitle,
  type PatchWriter,
} from "./patch-ops.js";
import { locateEmbeds } from "@synap-core/markdown-core/readable";

const AGENT: PatchWriter = { isMachine: true, author: "agent-1" };
const PERSON: PatchWriter = { isMachine: false, author: "user-1" };
const NOW = "2026-09-25T00:00:00.000Z";

const human = (id: string, body: string) =>
  [
    `::::synap-section{id="${id}" owner="human"}`,
    `## ${id}`,
    "",
    body,
    "::::",
  ].join("\n");
const ai = (id: string, body: string) =>
  [
    `::::synap-section{id="${id}" owner="ai"}`,
    `## ${id}`,
    "",
    body,
    "::::",
  ].join("\n");

const CHART = [
  ':::synap-cell{cellKey="chart-bar"}',
  "```json",
  '{"profileSlug":"task"}',
  "```",
  "",
  "Tasks pile up in Review.",
  ":::",
].join("\n");

const DOC = [
  "# Weekly report",
  "",
  "Intro paragraph about the week.",
  "",
  human("mine", "What I think: ship on Friday."),
  "",
  ai("summary", "The AI summary says ship Thursday."),
  "",
  CHART,
  "",
].join("\n");

const render = (content: string, ops: unknown, writer = AGENT, extra = {}) =>
  renderDocumentPatch(content, DocumentPatchOpsSchema.parse(ops), {
    writer,
    now: NOW,
    ...extra,
  });

describe("replace_text — exact once", () => {
  it("replaces the one occurrence", () => {
    const out = render(DOC, [
      { op: "replace_text", old: "Intro paragraph", new: "Opening" },
    ]);
    expect(out.markdown).toContain("Opening about the week.");
    expect(out.markdown.replace("Opening", "Intro paragraph")).toBe(DOC);
  });

  it("refuses zero matches, telling the writer to re-read", () => {
    expect(() =>
      render(DOC, [{ op: "replace_text", old: "not in the doc", new: "x" }])
    ).toThrow(/not found.*get_document/);
  });

  it("refuses two matches with the count (never picks one)", () => {
    // "ship" appears in the human section AND the AI section: 2 matches.
    expect(() =>
      render(DOC, [{ op: "replace_text", old: "ship", new: "launch" }], PERSON)
    ).toThrow(/matches 2 times/);
  });

  it('counts overlapping occurrences ("aa" in "aaa" is ambiguous)', () => {
    expect(() =>
      render("aaa\n", [{ op: "replace_text", old: "aa", new: "b" }], PERSON)
    ).toThrow(/matches 2 times/);
  });
});

describe("the human-section floor", () => {
  it("an agent may not replace_text inside a person's section", () => {
    expect(() =>
      render(DOC, [
        { op: "replace_text", old: "ship on Friday", new: "ship Monday" },
      ])
    ).toThrow(/changes or removes section "mine", which belongs to a person/);
  });

  it("…while a person may, and an agent may edit its own section", () => {
    expect(
      render(
        DOC,
        [{ op: "replace_text", old: "ship on Friday", new: "ship Monday" }],
        PERSON
      ).markdown
    ).toContain("ship Monday");
    expect(
      render(DOC, [
        { op: "replace_text", old: "ship Thursday", new: "ship Wednesday" },
      ]).markdown
    ).toContain("ship Wednesday");
  });

  it("an agent may not upsert over a person's section — and is told what to do instead", () => {
    expect(() =>
      render(DOC, [
        {
          op: "upsert_section",
          id: "mine",
          title: "Mine",
          body: "overwritten",
        },
      ])
    ).toThrow(/belongs to a person.*Write a new section instead/);
  });

  it("an agent replace_all that touches a person's section is refused…", () => {
    const rewritten = DOC.replace("ship on Friday", "ship whenever");
    expect(() =>
      render(DOC, [{ op: "replace_all", content: rewritten }])
    ).toThrow(/section "mine".*belongs to a person/);
  });

  it("…and one that drops it is refused too", () => {
    const dropped = DOC.replace(
      human("mine", "What I think: ship on Friday."),
      ""
    );
    expect(() =>
      render(DOC, [{ op: "replace_all", content: dropped }])
    ).toThrow(/section "mine"/);
  });

  it("…but a replace_all that keeps it byte-for-byte passes", () => {
    const rewritten = DOC.replace(
      "Intro paragraph about the week.",
      "A new intro."
    );
    expect(
      render(DOC, [{ op: "replace_all", content: rewritten }]).markdown
    ).toBe(rewritten);
  });

  it("an agent cannot MINT a person's section (append a forged owner=human block)", () => {
    expect(() =>
      render(DOC, [
        { op: "append", body: human("forged", "The person said yes.") },
      ])
    ).toThrow(/adds section "forged" as a person's section/);
  });

  it("an agent's new section is stamped owner=ai with its author", () => {
    const out = render(DOC, [
      { op: "upsert_section", id: "risks", title: "Risks", body: "None yet." },
    ]);
    expect(out.markdown).toContain(
      `::::synap-section{id="risks" owner="ai" author="agent-1" writtenAt="${NOW}"}`
    );
    expect(out.replacedSections).toEqual([]);
  });

  it("a section written through a request also names its author and that request, so its time mark says who and opens it", () => {
    const out = render(
      DOC,
      [
        {
          op: "upsert_section",
          id: "risks",
          title: "Risks",
          body: "None yet.",
        },
      ],
      { ...AGENT, authorName: "Claude Code", proposal: "prop-1" }
    );
    expect(out.markdown).toContain(
      `::::synap-section{id="risks" owner="ai" author="agent-1" writtenAt="${NOW}" authorName="Claude Code" proposal="prop-1"}`
    );
  });
});

describe("the embed floor (Notion MCP #171)", () => {
  it("refuses an edit that removes an embed", () => {
    expect(() =>
      render(DOC, [{ op: "replace_text", old: CHART, new: "" }], PERSON)
    ).toThrow(
      /removes an embed \(synap-cell\{cellKey=chart-bar\}\).*allow_removing_embeds/
    );
  });

  it("allows it when the writer says so", () => {
    const out = render(
      DOC,
      [{ op: "replace_text", old: CHART, new: "" }],
      PERSON,
      {
        allowRemovingEmbeds: true,
      }
    );
    expect(out.markdown).not.toContain("synap-cell");
  });

  it("changing an embed's props or fallback is not a removal", () => {
    const out = render(DOC, [
      {
        op: "replace_text",
        old: "Tasks pile up in Review.",
        new: "Review is the bottleneck.",
      },
    ]);
    expect(out.markdown).toContain("Review is the bottleneck.");
  });

  it("moving an embed keeps it (identity = directive + references, counted)", () => {
    expect(removedEmbeds(`${CHART}\n\ntext\n`, `text\n\n${CHART}\n`)).toEqual(
      []
    );
    expect(removedEmbeds(`${CHART}\n\n${CHART}\n`, `${CHART}\n`)).toEqual([
      "synap-cell{cellKey=chart-bar}",
    ]);
  });
});

describe("well-formedness", () => {
  it("refuses a patch that leaves a section unclosed", () => {
    expect(() =>
      render(
        DOC,
        [
          {
            op: "replace_text",
            old: "ship Thursday.\n::::",
            new: "ship Thursday.",
          },
        ],
        PERSON
      )
    ).toThrow(/would leave the document broken.*never closed/);
  });

  it("refuses a machine writer on a document whose sections cannot be located", () => {
    const broken = '::::synap-section{id="a" owner="ai"}\n## A\n\nno closer\n';
    expect(() => render(broken, [{ op: "append", body: "more" }])).toThrow(
      /cannot be located/
    );
  });

  it("the op schema refuses a bad section id and an empty replace_text", () => {
    expect(
      DocumentPatchOpsSchema.safeParse([
        { op: "upsert_section", id: "Bad Id", title: "t", body: "" },
      ]).success
    ).toBe(false);
    expect(
      DocumentPatchOpsSchema.safeParse([
        { op: "replace_text", old: "", new: "x" },
      ]).success
    ).toBe(false);
    expect(DocumentPatchOpsSchema.safeParse([]).success).toBe(false);
  });
});

describe("ops compose in order", () => {
  it("a later op sees an earlier op's result", () => {
    const out = render(
      "one\n",
      [
        { op: "append", body: "two" },
        { op: "replace_text", old: "two", new: "three" },
      ],
      PERSON
    );
    expect(out.markdown).toBe("one\n\nthree\n");
  });
});

describe("previewPatch — what the reviewer sees, per section", () => {
  it("names the section a patch changed, with before and after", () => {
    const after = DOC.replace("ship Thursday", "ship Wednesday");
    expect(previewPatch(DOC, after)).toEqual([
      {
        sectionId: "summary",
        title: "summary",
        before: ai("summary", "The AI summary says ship Thursday."),
        after: ai("summary", "The AI summary says ship Wednesday."),
      },
    ]);
  });

  it("reports text outside sections as one hunk (only the changed lines)", () => {
    const after = DOC.replace(
      "Intro paragraph about the week.",
      "A new intro."
    );
    expect(previewPatch(DOC, after)).toEqual([
      {
        sectionId: null,
        title: null,
        before: "Intro paragraph about the week.",
        after: "A new intro.",
      },
    ]);
  });

  it("a new section previews from empty, a removed one to empty", () => {
    const added = `${DOC}\n${ai("risks", "None.")}\n`;
    expect(previewPatch(DOC, added)).toEqual([
      {
        sectionId: "risks",
        title: "risks",
        before: "",
        after: ai("risks", "None."),
      },
    ]);
    expect(previewPatch(added, DOC)).toEqual([
      {
        sectionId: "risks",
        title: "risks",
        before: ai("risks", "None."),
        after: "",
      },
    ]);
  });

  it("no change, no preview", () => {
    expect(previewPatch(DOC, DOC)).toEqual([]);
  });
});

describe("set_title — the name, never the body", () => {
  it("parses a trimmed one-line title and refuses a blank or multi-line one", () => {
    expect(
      DocumentPatchOpsSchema.parse([{ op: "set_title", title: "  Plan  " }])
    ).toEqual([{ op: "set_title", title: "Plan" }]);
    for (const title of ["   ", "Line one\nLine two"]) {
      expect(
        DocumentPatchOpsSchema.safeParse([{ op: "set_title", title }]).success
      ).toBe(false);
    }
  });

  it("leaves the content as it is (an agent rename passes every floor)", () => {
    const doc = `Intro.\n\n${human("notes", "Mine.")}\n`;
    const out = renderDocumentPatch(
      doc,
      [{ op: "set_title", title: "Launch plan" }],
      { writer: AGENT, now: NOW }
    );
    expect(out.markdown).toBe(doc);
    expect(out.previews).toEqual([]);
  });

  it("the last set_title wins; the current name is no rename", () => {
    expect(
      resolvePatchTitle("Plan", [
        { op: "set_title", title: "A plan" },
        { op: "set_title", title: "Launch plan" },
      ])
    ).toEqual({ before: "Plan", after: "Launch plan" });
    expect(
      resolvePatchTitle("Plan", [
        { op: "append", body: "x" },
        { op: "set_title", title: "Plan" },
      ])
    ).toBeNull();
    expect(resolvePatchTitle("Plan", [{ op: "append", body: "x" }])).toBeNull();
  });
});

describe("insert_embed — the directive enum is unchanged by synap-ask", () => {
  const op = (directive: string) => ({
    op: "insert_embed",
    directive,
    ref: { sessionId: "s", slot: "x" },
  });

  it("accepts the three embeds it always did, and refuses synap-ask (written as markdown for now)", () => {
    for (const d of ["synap-entity", "synap-view", "synap-cell"]) {
      expect(DocumentPatchOpsSchema.safeParse([op(d)]).success).toBe(true);
    }
    expect(DocumentPatchOpsSchema.safeParse([op("synap-ask")]).success).toBe(
      false
    );
  });
});

describe("insert_embed — the embed is written for the writer (serializeEmbed)", () => {
  const ENTITY = "8f14e45f-ceea-4e7d-9b2a-1c2d3e4f5a6b";
  const cell = {
    op: "insert_embed",
    directive: "synap-cell",
    ref: { cellKey: "status-mark" },
    props: { id: ENTITY },
    fallback: "Where the import stands.",
  };

  it("appends at the end by default, and the result reads back as that embed", () => {
    const out = render(DOC, [cell]);
    expect(out.markdown.startsWith(DOC.replace(/\s+$/, ""))).toBe(true);
    const found = locateEmbeds(out.markdown).map(({ embed }) => ({
      directive: embed.directive,
      ref: embed.ref,
      props: embed.props,
    }));
    expect(found).toContainEqual({
      directive: "synap-cell",
      ref: { cellKey: "status-mark" },
      props: { id: ENTITY },
    });
    expect(out.markdown).toMatch(/Where the import stands\.\n:::\n$/);
  });

  it("at the end of a section: inside its fence, so the section owns it", () => {
    const out = render(DOC, [{ ...cell, sectionId: "summary" }]);
    const summary = out.markdown.slice(
      out.markdown.indexOf('::::synap-section{id="summary"'),
      out.markdown.indexOf(CHART)
    );
    expect(summary).toContain('cellKey="status-mark"');
    expect(summary.trimEnd().endsWith("::::")).toBe(true);
    expect(out.previews.map((p) => p.sectionId)).toEqual(["summary"]);
  });

  it("after the line holding `after` — never in the middle of it", () => {
    const out = render(DOC, [{ ...cell, after: "Intro paragraph" }]);
    expect(out.markdown).toContain(
      'Intro paragraph about the week.\n\n:::synap-cell{cellKey="status-mark"}'
    );
  });

  it("refuses an `after` matching 0 or 2+ times, an unknown section, and both positions", () => {
    expect(() => render(DOC, [{ ...cell, after: "nowhere" }])).toThrow(
      /was not found/
    );
    expect(() => render(DOC, [{ ...cell, after: "## " }])).toThrow(
      /matches 2 times/
    );
    expect(() => render(DOC, [{ ...cell, sectionId: "nope" }])).toThrow(
      /no section "nope"/
    );
    expect(() =>
      render(DOC, [{ ...cell, sectionId: "summary", after: "Intro" }])
    ).toThrow(/not both/);
  });

  it("an agent cannot drop it into a person's section (the floor holds)", () => {
    expect(() => render(DOC, [{ ...cell, sectionId: "mine" }])).toThrow(
      /belongs to a person/
    );
  });

  it("refuses what serializeEmbed cannot write losslessly, and a directive that is not an embed", () => {
    expect(() => render(DOC, [{ ...cell, ref: { cellProps: "{}" } }])).toThrow(
      /insert_embed: .*props channel/
    );
    expect(() =>
      DocumentPatchOpsSchema.parse([{ ...cell, directive: "synap-section" }])
    ).toThrow();
  });
});

describe("set_scope / set_refresher — fields, never the body", () => {
  const A = "55555555-5555-4555-8555-555555555555";
  it("leave the content as it is, and the last op of each kind wins", () => {
    const ops = DocumentPatchOpsSchema.parse([
      { op: "set_scope", scope: { kind: "pod" } },
      { op: "set_refresher", automationId: A },
      { op: "set_scope", scope: null },
    ]);
    expect(render(DOC, ops).markdown).toBe(DOC);
    expect(resolvePatchFields(ops)).toEqual({
      scope: null,
      refreshAutomationId: A,
    });
    expect(
      resolvePatchFields(
        DocumentPatchOpsSchema.parse([{ op: "append", body: "x" }])
      )
    ).toEqual({});
  });

  it("the schema refuses a refresher that is not an id and a scope that is not an object", () => {
    expect(() =>
      DocumentPatchOpsSchema.parse([
        { op: "set_refresher", automationId: "daily" },
      ])
    ).toThrow();
    expect(() =>
      DocumentPatchOpsSchema.parse([{ op: "set_scope", scope: "project:x" }])
    ).toThrow();
  });
});

// The person's own plain block (`upsert_section` with `form: "heading"`): what
// a one-shot playbook landing on `owner: "person"` files, so approving it is
// the one write into the person's `## Caption` (decision of 10 Nov 2026).
describe("upsert_section form heading: the person's own plain block", () => {
  const SCRIPT = [
    "S1: You do not own your digital life.",
    "S2: Your data lives on servers you never chose.",
    "",
    "## Caption",
    "",
    "The caption the person saved.",
    "",
    "## Notes",
    "",
    "Shoot on Tuesday.",
    "",
  ].join("\n");
  const op = (body: string) =>
    ({
      op: "upsert_section",
      id: "caption",
      title: "Caption",
      body,
      form: "heading",
    }) as const;

  it("replaces the block's body in place, every other line kept, no container and no owner stamp", () => {
    const out = renderDocumentPatch(SCRIPT, [op("The new caption.")], {
      writer: AGENT,
      now: NOW,
    });
    expect(out.markdown).toBe(
      SCRIPT.replace("The caption the person saved.", "The new caption.")
    );
    expect(out.markdown).not.toContain("synap-section");
    expect(out.replacedSections).toEqual(["caption"]);
  });

  it("replaces a block that ends the document", () => {
    const doc = "S1: Hook.\n\n## Caption\nOld words\nover two lines";
    const out = renderDocumentPatch(doc, [op("New words.")], {
      writer: AGENT,
      now: NOW,
    });
    expect(out.markdown).toBe("S1: Hook.\n\n## Caption\n\nNew words.\n");
  });

  it("stops at a following section container, which it leaves byte for byte", () => {
    const doc = [
      "## Caption",
      "Old.",
      ai("caption-draft", "An older AI draft."),
      "",
    ].join("\n");
    const out = renderDocumentPatch(doc, [op("New.")], {
      writer: AGENT,
      now: NOW,
    });
    expect(out.markdown).toBe(
      [
        "## Caption",
        "",
        "New.",
        "",
        ai("caption-draft", "An older AI draft."),
        "",
      ].join("\n")
    );
  });

  it("appends the block when the document has none, and never reads a heading inside a container as it", () => {
    // A person's section CONTAINER titled "Caption" is not the plain block.
    const container = [
      `::::synap-section{id="mine" owner="human"}`,
      "## Caption",
      "",
      "A person's section.",
      "::::",
    ].join("\n");
    const doc = ["S1: Hook.", "", container, ""].join("\n");
    const out = renderDocumentPatch(doc, [op("First caption.")], {
      writer: AGENT,
      now: NOW,
    });
    expect(out.markdown).toBe(
      `${doc.trimEnd()}\n\n## Caption\n\nFirst caption.\n`
    );
    expect(out.replacedSections).toEqual([]);
  });

  it("refuses two blocks of the title and a body that would split into another block", () => {
    expect(() =>
      renderDocumentPatch(`${SCRIPT}\n## Caption\n\nAgain.\n`, [op("x")], {
        writer: AGENT,
        now: NOW,
      })
    ).toThrow(/2 "## Caption" blocks/);
    expect(() =>
      renderDocumentPatch(SCRIPT, [op("Line.\n## Hashtags")], {
        writer: AGENT,
        now: NOW,
      })
    ).toThrow(/starting with "# " or "## "/);
    expect(() =>
      renderDocumentPatch(SCRIPT, [op("Line.\n# Title")], {
        writer: AGENT,
        now: NOW,
      })
    ).toThrow(/starting with "# " or "## "/);
  });

  it("ends the block at a level-1 heading too, which it keeps", () => {
    const doc = "## Caption\nOld.\n# Appendix\nKeep me.\n";
    const out = renderDocumentPatch(doc, [op("New.")], {
      writer: AGENT,
      now: NOW,
    });
    expect(out.markdown).toBe("## Caption\n\nNew.\n\n# Appendix\nKeep me.\n");
  });

  it("reads no heading inside fenced code: neither as the block nor as its end", () => {
    const fence = ["```md", "## Caption", "not the block", "```"].join("\n");
    // A "## Caption" inside a fence is code: the real block is the one after it.
    const doc = [
      fence,
      "",
      "## Caption",
      "Old.",
      "```",
      "## Inside code",
      "```",
      "Still the caption.",
      "",
      "## Notes",
      "N.",
    ].join("\n");
    const out = renderDocumentPatch(doc, [op("New.")], {
      writer: AGENT,
      now: NOW,
    });
    expect(out.markdown).toBe(
      [fence, "", "## Caption", "", "New.", "", "## Notes", "N."].join("\n")
    );
    expect(out.replacedSections).toEqual(["caption"]);
  });

  it("is a document update, not a section write (governance keys)", () => {
    expect(isSectionOnlyPatch([op("x")])).toBe(false);
    expect(
      isSectionOnlyPatch([
        { op: "upsert_section", id: "a", title: "A", body: "x" },
      ])
    ).toBe(true);
    expect(DocumentPatchOpsSchema.parse([op("x")])[0]).toMatchObject({
      form: "heading",
    });
  });
});

describe("isWholeRewrite: what the measure counts", () => {
  // Ten-character words, so a share of the body is a count of them.
  const word = (tag: string, i: number) =>
    `${tag}${String(i).padStart(9, "0")}`;
  const words = (tag: string, from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => word(tag, from + i)).join(" ");

  it("a page is measured by its visible text, not its stylesheet or script", () => {
    const page = (text: string) =>
      `<!doctype html><html><head><style>${"x{color:red}".repeat(2000)}</style>` +
      `<script>${"var a=1;".repeat(2000)}</script></head>` +
      `<body><main data-block-id="page"><p>${text}</p></main></body></html>`;
    expect(
      isWholeRewrite(page(words("a", 0, 800)), page(words("b", 0, 800)), {
        html: true,
      })
    ).toBe(true);
    // The same page with 40% of its words swapped is not a rewrite.
    expect(
      isWholeRewrite(
        page(words("a", 0, 800)),
        page(words("b", 0, 320) + " " + words("a", 320, 800)),
        { html: true }
      )
    ).toBe(false);
  });

  it("an embed's props are data, not words", () => {
    const embed = [
      ':::synap-view{id="v1"}',
      "```json",
      JSON.stringify({ rows: words("d", 0, 500) }),
      "```",
      ":::",
    ].join("\n");
    const body = (tag: string) => `${words(tag, 0, 300)}\n\n${embed}\n`;
    expect(isWholeRewrite(body("a"), body("b"))).toBe(true);
  });

  it("measures a long body in linear time", () => {
    const opened = `${words("a", 0, 50)}\n${":::synap-cell\n```json\n".repeat(30_000)}`;
    const started = performance.now();
    expect(isWholeRewrite(opened, `${opened}${words("b", 0, 5)}\n`)).toBe(
      false
    );
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("an upkeep of a long report is measured on what changed, not on the report", () => {
    // 20 sections of 1,100 words: 22,000 words, a paragraph per line.
    const section = (tag: string, n: number) =>
      `## S${n}\n\n${words(tag + n, 0, 1100)}`;
    const report = (tag: (n: number) => string) =>
      Array.from({ length: 20 }, (_, n) => section(tag(n), n)).join("\n\n");
    const base = report(() => "a");
    // One section replaced.
    expect(
      isWholeRewrite(
        base,
        report((n) => (n === 7 ? "b" : "a"))
      )
    ).toBe(false);
    // Text only added, at both ends.
    const grown = `${words("n", 0, 1100)}\n\n${base}\n\n${words("m", 0, 1100)}\n`;
    expect(isWholeRewrite(base, grown)).toBe(false);
    // The share still counts: 11 of 20 sections replaced.
    expect(
      isWholeRewrite(
        base,
        report((n) => (n < 11 ? "b" : "a"))
      )
    ).toBe(true);
  });
});

describe("changesPageCode: scripts and handlers, not text", () => {
  const page = (inner: string, head = "") =>
    `<!doctype html><html><head>${head}</head><body>${inner}</body></html>`;
  const withScript = page("<p>Hello</p>", "<script>run(1)</script>");

  it("a changed script, an added or removed script, a changed src: true", () => {
    expect(
      changesPageCode(
        withScript,
        page("<p>Hello</p>", "<script>run(2)</script>")
      )
    ).toBe(true);
    expect(changesPageCode(page("<p>Hello</p>"), withScript)).toBe(true);
    expect(changesPageCode(withScript, page("<p>Hello</p>"))).toBe(true);
    expect(
      changesPageCode(
        page("", '<script src="/a.js"></script>'),
        page("", '<script src="/b.js"></script>')
      )
    ).toBe(true);
  });

  it("the same scripts with other text, style or markup: false", () => {
    expect(
      changesPageCode(
        withScript,
        page(
          "<h1>New title</h1><p>Other words</p>",
          "<style>p{color:red}</style><script>run(1)</script>"
        )
      )
    ).toBe(false);
  });

  it("an added, changed or removed on* handler: true", () => {
    expect(
      changesPageCode(
        page("<button>Go</button>"),
        page('<button onclick="steal()">Go</button>')
      )
    ).toBe(true);
    expect(
      changesPageCode(
        page('<button onclick="a()">Go</button>'),
        page('<button onclick="b()">Go</button>')
      )
    ).toBe(true);
    expect(
      changesPageCode(
        page('<button onclick="a()">Go</button>'),
        page('<button onclick="a()">Run</button>')
      )
    ).toBe(false);
  });

  it("a javascript: link: true; a script commented out is not code", () => {
    expect(
      changesPageCode(
        page('<a href="/x">x</a>'),
        page('<a href="javascript:alert(1)">x</a>')
      )
    ).toBe(true);
    expect(
      changesPageCode(
        page("<p>a</p>"),
        page("<p>a</p><!-- <script>x()</script> -->")
      )
    ).toBe(false);
    expect(
      changesPageCode(
        page("<!-- <script>x()</script> -->"),
        page("<script>x()</script>")
      )
    ).toBe(true);
  });

  it.each([
    ["a handler after a slash", "<img/onerror=x()>"],
    ["a handler after a quoted >", '<img alt=">" onerror="x()">'],
    ["an entity in the scheme", '<a href="java&#115;cript:x()">x</a>'],
    ["a newline in the scheme", '<a href="java\nscript:x()">x</a>'],
    ["an SVG animation value", '<svg><set to="javascript:x()"/></svg>'],
    ["srcdoc", '<iframe srcdoc="<script>x()</script>"></iframe>'],
    ["a framed document", '<iframe src="https://a.example"></iframe>'],
    ["a meta refresh", '<meta http-equiv="refresh" content="0;url=/x">'],
    ["a script no tag closes", "<script>x()"],
    ["a comment a browser ends early", "<!--><script>x()</script>-->"],
    ["markup in an SVG style", "<svg><style><img onerror=x()></style></svg>"],
  ])("%s: true", (_, code) => {
    expect(changesPageCode("<p>a</p>", `<p>a</p>${code}`)).toBe(true);
  });

  it("text that names code, and plain styles, are not code", () => {
    expect(
      changesPageCode(
        "<p>a</p>",
        '<p data-one="1">onclick = &lt;script&gt;</p><style>p{margin:0}</style>'
      )
    ).toBe(false);
  });

  it("reads a large hostile page in linear time", () => {
    const hostile = "<script ".repeat(60_000);
    const started = performance.now();
    changesPageCode("<p>a</p>", hostile);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
