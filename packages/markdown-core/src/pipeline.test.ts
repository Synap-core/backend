/**
 * ONE PIPELINE, and prose survives every reader of it.
 *
 * Two guards:
 *  1. Every export of this package is CLASSIFIED (derived from the module, not
 *     hand-listed): either it is a markdown READER, with a probe that runs
 *     "Meet at 10:30" and "ratio:high" through it and demands the words come
 *     back, or it is explicitly not one. A new export that is neither fails
 *     here, so a new reader cannot skip the prose check by existing.
 *  2. No source file other than `processor.ts` builds a unified pipeline or
 *     imports the parser plugins (scanned set derived by readdir).
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import * as core from "./index.js";
import { PAGE_TYPES, defaultRecipe, renderPage } from "./made-page/index.js";

const PROSE =
  "Meet at 10:30 today; the ratio:high case, a ==highlighted== word, it costs $5 and $10.";
/** v2 V1 inline formatting: every reader keeps the words and drops the syntax. */
const FORMATTED =
  "An :u[underlined] word, a :color[tinted]{tone=info} one and a ==toned=={tone=success} one.";
/** Columns (a layout frame): every reader walks INTO a row, never past it. */
const COLUMNS = `:::::synap-columns\n::::synap-column{width="40%"}\nLeftcolumnword here.\n::::\n::::synap-column{width="60%"}\nRightcolumnword there.\n::::\n:::::`;
const DOC = `# Notes 10:30, $5 and $10\n\nMeet at 10:30 today; the ratio:high case.\n\n::::synap-section{id="s1"}\n## ratio:high\n\n${PROSE}\n\n${FORMATTED}\n::::\n\n${COLUMNS}\n`;

/** Every string a reader produced, however deep. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value))
      if (k !== "position") strings(v, out);
  }
  return out;
}

/** Text values only — for trees, where the source slice is not in play. */
function textValues(tree: unknown): string {
  const out: string[] = [];
  const walk = (n: any) => {
    if (
      typeof n?.value === "string" &&
      (n.type === "text" || n.type === "inlineCode")
    )
      out.push(n.value);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(tree);
  return out.join("\n");
}

type Probe = () => string;

/** READERS: markdown in, a reading out. Each probe returns the prose it read back. */
const READERS: Record<string, Probe> = {
  parseMarkdown: () => textValues(core.parseMarkdown(DOC)),
  parseMarkdownWithDiagnostics: () =>
    textValues(core.parseMarkdownWithDiagnostics(DOC).tree),
  createMarkdownProcessor: () => {
    const p = core.createMarkdownProcessor();
    return textValues(p.runSync(p.parse(DOC), DOC));
  },
  markdownToPlainText: () => core.markdownToPlainText(DOC),
  // listSections returns SOURCE SLICES, so it passes by construction — kept
  // here so it stays classified as a reader, not because this probe can fail.
  listSections: () => strings(core.listSections(DOC)).join("\n"),
  // Titles only: `content`/`body` are source slices and would hide a loss.
  segmentSlides: () =>
    core
      .segmentSlides(DOC)
      .map((s) => s.title)
      .join("\n"),
  // Recall passages: the heading is a reading, the text a source slice.
  segmentPassages: () =>
    core
      .segmentPassages(DOC)
      .map((p) => `${p.heading}\n${p.text}`)
      .join("\n"),
  // The document title (founder 2026-10-19): the heading TEXT is a reading
  // (the name a list shows — "10:30" and "$5 and $10" must survive it); the
  // rest is a source slice.
  leadingHeading: () => {
    const lead = core.leadingHeading(DOC);
    return lead ? `${lead.text}\n${lead.rest}` : "";
  },
  resolveDocumentTitle: () => {
    const r = core.resolveDocumentTitle({ content: DOC });
    return `${r.title ?? ""}\n${r.content}`;
  },
  // Markdown out (source slices around each embed): kept as a reader so a
  // readable export can never drop prose the stored document has.
  readableMarkdown: () => core.readableMarkdown(DOC, () => "embed"),
  stripInlineFormatting: () => core.stripInlineFormatting(DOC),
  // The hast mapping runs after the pipeline; it must not reintroduce the loss.
  remarkSynapDirectives: () => {
    const p = core.createMarkdownProcessor().use(core.remarkSynapDirectives);
    return textValues(p.runSync(p.parse(DOC), DOC));
  },
  // A renderer's transform (bare ids → object chips): every word stays.
  linkObjectIds: () => textValues(core.linkObjectIds(core.parseMarkdown(DOC))),
  remarkObjectIds: () => {
    const p = core.createMarkdownProcessor().use(core.remarkObjectIds);
    return textValues(p.runSync(p.parse(DOC), DOC));
  },
};

/** NOT readers (or not of prose), and why. */
const NOT_READERS: Record<string, string> = {
  // markers: inline grammar over a single string, no directive parse involved
  REFERENCE_KINDS: "data",
  MARKER_KIND_ALIASES: "data",
  OPEN_PLACEMENTS: "data",
  OPEN_RESOURCE_TYPES: "data",
  sanitizeMarkerLabel: "writer helper",
  formatMarker: "writer",
  matchInlinePatterns: "inline grammar",
  parseInlinePatterns: "inline grammar",
  resolvePatternMarkers: "inline rewrite before a parse",
  isReferenceKind: "predicate",
  isReferencePattern: "predicate",
  referenceId: "accessor",
  splitInlineMarkers: "inline grammar",
  markerText: "inline grammar",
  flattenInlineMarkers: "inline grammar",
  // scanner: line-level, never reads prose (bound to micromark by conformance.test.ts)
  scanContainers: "line scanner",
  parseAttributes: "attribute grammar",
  parseContainerOpener: "line grammar",
  closerColons: "line grammar",
  splitLines: "line split",
  fenceColonsFor: "line scanner",
  decodeCharacterReferences: "attribute decoding",
  // pipeline parts: exercised through the readers above
  remarkRestoreProse: "plugin (in every reader)",
  remarkRepairEmbeds: "plugin (in every reader)",
  remarkGithubAlerts: "plugin (in every reader)",
  remarkHighlight: "plugin (in every reader)",
  remarkDisplayMath: "plugin (in every reader)",
  remarkInlineFormat: "plugin (in every reader)",
  highlightToneSuffixRange: "reads a parsed node",
  // inline formatting (inline-format.ts; conformance in inline-format.test.ts)
  TEXT_TONES: "data",
  WITHHELD_TEXT_TONES: "data",
  isTextTone: "predicate",
  serializeUnderline: "writer",
  serializeTextColor: "writer",
  serializeHighlight: "writer",
  readInlineFormatAt: "inline grammar at a position (editor tokenizer)",
  readHighlightAt: "inline grammar at a position (editor tokenizer)",
  readHighlightTone: "inline grammar (a tone suffix)",
  isInlineFormatDirective: "predicate (a parsed node)",
  unknownToneDiagnostic: "diagnostic builder",
  highlightProperties: "hast properties builder",
  synapRemarkPlugins: "plugin list (in every reader)",
  ALERT_KINDS: "data",
  isMarkerHref: "predicate (a URL, no parse)",
  OBJECT_REF_SCHEME: "data",
  findObjectIds: "inline grammar (ids in one string)",
  referenceRead: "display rule over a lookup, no parse",
  referenceView: "display rule over a reference, no parse",
  readAlertMarker: "reads one text line (the alert-marker rule), no parse",
  // embeds + frames
  EMBED_DIRECTIVES: "data",
  SECTION_DIRECTIVE: "data",
  COLUMNS_DIRECTIVE: "data",
  COLUMN_DIRECTIVE: "data",
  LAYOUT_DIRECTIVES: "data",
  FRAME_DIRECTIVES: "data",
  isFrameDirective: "predicate (a directive name)",
  isLayoutDirective: "predicate (a directive name)",
  COLUMN_MIN_COLONS: "data",
  COLUMNS_MIN_COLONS: "data",
  serializeColumns: "writer",
  // columns (columns.ts; the row's readers are exercised through the readers above)
  MAX_COLUMNS: "data",
  MIN_COLUMN_WIDTH: "data",
  MAX_COLUMN_WIDTH: "data",
  readColumnWidth: "attribute grammar",
  parseAttributeBlock: "attribute grammar (one `{…}` block)",
  formatColumnWidth: "writer (an attribute value)",
  columnWeights: "arithmetic over widths",
  readColumns: "reads a parsed node, not markdown",
  columnsDiagnostics: "diagnostics over a parsed tree, no prose output",
  isFrameFenceBlock: "predicate (one diff block)",
  REQUIRED_REF: "data",
  readEmbed: "reads a node, not markdown",
  serializeEmbed: "writer",
  scanAskDefinitions:
    "line scan of SOURCE for a question definition and the asks a reader would draw (props and prose are returned as slices)",
  unchangedAskBlocks: "set of ask block SOURCE slices (no prose output)",
  rewriteAskDefinitions:
    "writer (source line splice, the prose kept as a slice)",
  ASK_DEFINITION_UNMATERIALIZED: "data (a diagnostic sentence)",
  opensFence: "predicate (one source line)",
  closesFence: "predicate (one source line)",
  serializeAttributes: "writer",
  assertSelfContainedBody: "writer guard",
  EmbedSerializeError: "error class",
  DIRECTIVE_ATTRIBUTES: "data",
  LEGACY_PROPS_ATTRIBUTES: "data",
  embedFallback: "reads parsed nodes",
  locateEmbeds: "embed source ranges (prose read through readableMarkdown)",
  DIAGNOSTIC_CODES: "data",
  EMBED_DIAGNOSTIC_CODES: "data",
  LAYOUT_DIAGNOSTIC_CODES: "data",
  DESIGN_DIAGNOSTIC_CODES: "data",
  GRAMMAR_WIRE_CODE: "data",
  collectDiagnostics: "diagnostics, no prose output",
  blame: "line diff over history, no parse",
  // diff: block/word diff over SOURCE SLICES — never parses, so prose cannot be lost
  matchSequences: "sequence matcher",
  splitMarkdownBlocks: "blank-line split (source slices)",
  diffWords: "word diff (source slices)",
  diffBlocks: "block diff (source slices)",
  hasBlockChanges: "predicate",
  isPlainProse: "predicate",
  wordDiffMarkdown: "writer",
  sectionContainerBody: "container strip (source slices)",
  diffSection: "block diff (source slices)",
  bodyWithoutTitleHeading: "source slice (leadingHeading's rest)",
  isSameTitle: "predicate",
  // merge: line 3-way merge over SOURCE SLICES (merge.ts) — never parses
  mergeText3: "line merge (source slices)",
  PASSAGE_MAX_CHARS: "data",
  PASSAGE_MIN_CHARS: "data",
};

describe("every export is classified", () => {
  const exported = Object.keys(core).sort();

  it("non-vacuous: the module exports a plausible surface", () => {
    expect(exported.length).toBeGreaterThan(30);
    expect(Object.keys(READERS).length).toBeGreaterThanOrEqual(6);
  });

  it("no export is unclassified, and no classification is stale", () => {
    const classified = new Set([
      ...Object.keys(READERS),
      ...Object.keys(NOT_READERS),
    ]);
    expect(exported.filter((k) => !classified.has(k))).toEqual([]);
    expect([...classified].filter((k) => !exported.includes(k))).toEqual([]);
  });
});

describe("prose survives every reader", () => {
  for (const [name, probe] of Object.entries(READERS)) {
    it(`${name}: "10:30", "ratio:high" and "$5 and $10" come back`, () => {
      const read = probe();
      expect(read).toContain("10:30");
      expect(read).toContain("ratio:high");
      expect(read).toContain("$5 and $10");
    });
  }

  // The made page's renderer is exported on its own subpath, so the index's
  // classification never sees it: it reads prose all the same.
  it.each(PAGE_TYPES)(
    `renderPage, %s: "10:30", "ratio:high" and "$5 and $10" come back`,
    (type) => {
      const read = renderPage({
        title: "T",
        markdown: DOC,
        recipe: defaultRecipe(type),
      });
      expect(read).toContain("10:30");
      expect(read).toContain("ratio:high");
      expect(read).toContain("$5 and $10");
    }
  );

  // listSections / segmentSlides hand back SOURCE slices (a reader renders
  // them later), so a raw `==` there is correct; every other reader must
  // have turned the highlight into its text.
  const SOURCE_SLICES = new Set([
    "listSections",
    "segmentSlides",
    "segmentPassages",
    "leadingHeading",
    "resolveDocumentTitle",
    "readableMarkdown",
    "stripInlineFormatting",
  ]);
  for (const [name, probe] of Object.entries(READERS)) {
    if (SOURCE_SLICES.has(name)) continue;
    it(`${name}: "==highlighted==" reads as its text, never raw ==`, () => {
      const read = probe();
      expect(read).toContain("highlighted");
      expect(read).not.toContain("==");
    });
  }

  // Readers that return markdown keep `==` (a highlight is markdown there) but
  // never the Synap-only syntax; tree/text readers keep only the words.
  const KEEPS_SOURCE = new Set([
    "listSections",
    "segmentSlides",
    "segmentPassages",
    "leadingHeading",
    "resolveDocumentTitle",
  ]);
  for (const [name, probe] of Object.entries(READERS)) {
    if (KEEPS_SOURCE.has(name)) continue;
    it(`${name}: :u / :color / a highlight tone read as their words`, () => {
      const read = probe();
      for (const word of ["underlined", "tinted", "toned"])
        expect(read).toContain(word);
      expect(read).not.toMatch(/:u\[|:color\[|\{tone=/);
    });
  }

  // A column row is a frame: every reader that is not a source slice reads
  // its words and none leaks a fence or a directive name.
  // (stripInlineFormatting is a step of readableMarkdown that removes inline
  // syntax only; the section's own `::::` closer is kept by readable, hence
  // the row's five-colon fence is what must be gone.)
  for (const [name, probe] of Object.entries(READERS)) {
    if (KEEPS_SOURCE.has(name) || name === "stripInlineFormatting") continue;
    it(`${name}: the words inside columns come back, never the column fences`, () => {
      const read = probe();
      expect(read).toContain("Leftcolumnword");
      expect(read).toContain("Rightcolumnword");
      expect(read).not.toMatch(/synap-columns?\b|^:{5}/m);
    });
  }

  it("synap-* text directives are still directives", () => {
    const tree = core.parseMarkdown("A :synap-entity[x]{id=e1} here.") as any;
    expect(tree.children[0].children.map((k: any) => k.type)).toEqual([
      "text",
      "textDirective",
      "text",
    ]);
  });
});

describe("unterminated repair", () => {
  it("hoists an unclosed embed's prose back to its parent, keeping the props block", () => {
    const md = [
      '::::synap-section{id="a"}',
      ':::synap-cell{cellKey="c"}',
      "```json",
      '{"a":1}',
      "```",
      "Prose after the unclosed embed.",
      "::::",
    ].join("\n");
    const { tree, diagnostics } = core.parseMarkdownWithDiagnostics(md);
    const section = tree.children[0] as any;
    expect(section.children.map((c: any) => c.type)).toEqual([
      "containerDirective",
      "paragraph",
    ]);
    expect(section.children[0].children.map((c: any) => c.type)).toEqual([
      "code",
    ]);
    expect(core.readEmbed(section.children[0])?.props).toEqual({ a: 1 });
    expect(diagnostics.map((d) => d.code)).toEqual(["unterminated-embed"]);
  });

  it("leaves a closed embed's fallback where it is", () => {
    const tree = core.parseMarkdown(
      ':::synap-entity{id="e"}\nFallback words.\n:::\nAfter.'
    ) as any;
    expect(tree.children.map((c: any) => c.type)).toEqual([
      "containerDirective",
      "paragraph",
    ]);
    expect(tree.children[0].children.map((c: any) => c.type)).toEqual([
      "paragraph",
    ]);
  });

  it("an embed implicitly closed by its parent's fence is unterminated even though a colon line ends it", () => {
    const tree = core.parseMarkdown(
      '::::synap-section{id="s"}\n:::synap-cell{cellKey="c"}\nswallowed?\n::::'
    ) as any;
    expect(tree.children[0].children.map((c: any) => c.type)).toEqual([
      "containerDirective",
      "paragraph",
    ]);
  });
});

describe("GitHub alerts", () => {
  it("marks the blockquote and removes the marker", () => {
    const tree = core.parseMarkdown("> [!WARNING]\n> Mind the gap.") as any;
    const quote = tree.children[0];
    expect(quote.data.alert).toBe("warning");
    expect(textValues(quote)).toBe("Mind the gap.");
  });

  it("a plain blockquote is untouched", () => {
    const tree = core.parseMarkdown("> [!nope] text") as any;
    expect(tree.children[0].data).toBeUndefined();
  });
});

describe("one pipeline factory (tripwire)", () => {
  const SRC = fileURLToPath(new URL("./", import.meta.url));
  const files = readdirSync(SRC).filter(
    (f) => /\.ts$/.test(f) && !f.endsWith(".test.ts")
  );
  const PIPELINE_IMPORT =
    /from\s+["'](unified|remark-parse|remark-directive|remark-gfm|remark-stringify|react-markdown)["']/;

  it("non-vacuous: scans the package source and can see a pipeline import", () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
    expect(PIPELINE_IMPORT.test(`import { unified } from "unified";`)).toBe(
      true
    );
  });

  it("only processor.ts builds a pipeline", () => {
    const offenders = files.filter(
      (f) =>
        f !== "processor.ts" &&
        PIPELINE_IMPORT.test(readFileSync(join(SRC, f), "utf-8"))
    );
    expect(offenders).toEqual([]);
  });
});
