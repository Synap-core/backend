/**
 * The last guard against an agent's unfiled question DEFINITION
 * (`ask-definition-guard.ts`), in the shared create door
 * (`createDocumentWithContent`). DB-free: storage is a fake and the row write
 * (`DocumentRepository.create`) a spy, so each row says whether the body was
 * refused BEFORE anything was uploaded or inserted.
 *
 * Rows, each ruling a wrong outcome out:
 *  - an agent's markdown with a definition: refused, no upload, no row
 *    (rules out "the create door stores what a door forgot to refuse");
 *  - the same body approved for a person (`draftedByAgentUserId`): refused
 *    with the APPROVAL text (rules out "an approval of an old proposal lands
 *    raw", and "the approval says 'this door does not file questions'");
 *  - a person's body, a raw `verbatim` source, an html page, and the
 *    REFERENCE form from an agent: written (rules out "the guard eats a
 *    person's bytes" and "the guard refuses a question that WAS filed");
 *  - a definition only inside a code fence: written (an example, not a block).
 *
 * Cannot see: which doors reach the writer (tripwire
 * `agent-ask-definition-every-write-door`), the entity-body writer
 * (`entity-body-service.test.ts`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: vi.fn(async (key: string, body: string | Buffer) => ({
      url: key,
      path: key,
      size: Buffer.byteLength(body),
      checksum: "sha256:test",
    })),
  },
}));

import { storage } from "@synap/storage";
import { DocumentRepository } from "../repositories/document-repository.js";
import type { EventRepository } from "../repositories/event-repository.js";
import {
  askWriterOf,
  assertNoUnfiledAskDefinition,
  holdsAskDefinition,
  unfiledAskAfterApprovalSentence,
  unfiledAskDefinitionMessage,
  unfiledAskDefinitionRefusal,
  inlineBodyText,
  UnfiledAskDefinitionError,
} from "./ask-definition-guard.js";
import { createDocumentWithContent } from "./claim-document-revision.js";
import { runWithActingAgent, runWithGrant } from "./request-write-context.js";
import { collectDiagnostics } from "@synap-core/markdown-core/diagnostics";

const DEFINITION = [
  ":::synap-ask",
  "```json",
  JSON.stringify({
    key: "which-database",
    ask: { mode: "choose", options: [{ label: "A" }, { label: "B" }] },
  }),
  "```",
  "",
  "Which database?",
  ":::",
].join("\n");
const REFERENCE = [
  ':::synap-ask{sessionId="6f1c2b0e-0a52-4c4e-9d33-2d6c0f6d9a11" slot="which-database"}',
  "Which database?",
  ":::",
].join("\n");
const IN_A_FENCE = ["````md", DEFINITION, "````"].join("\n");

const events = {} as EventRepository;
let createSpy: any;

beforeEach(() => {
  vi.clearAllMocks();
  createSpy = vi
    .spyOn(DocumentRepository.prototype, "create")
    .mockImplementation(
      async (data: any) =>
        ({
          id: data.id ?? "doc-1",
          title: data.title,
          contentRevision: 1,
          metadata: null,
        }) as never
    );
});

function create(over: Record<string, unknown>) {
  return createDocumentWithContent({}, events, {
    ownerUserId: "person-1",
    title: "Plan",
    type: "markdown",
    content: `Plan.\n\n${DEFINITION}\n`,
    mimeType: "text/markdown",
    provenance: { createdByKind: "human" },
    ...over,
  } as never);
}

describe("holdsAskDefinition / assertNoUnfiledAskDefinition", () => {
  it("sees a definition, not a reference, not prose, not a fenced example", () => {
    expect(holdsAskDefinition([DEFINITION])).toBe(true);
    expect(holdsAskDefinition(["plain", DEFINITION])).toBe(true);
    expect(holdsAskDefinition([REFERENCE])).toBe(false);
    expect(holdsAskDefinition(["Which database?"])).toBe(false);
    expect(holdsAskDefinition([IN_A_FENCE])).toBe(false);
  });

  it("throws only for an agent, with a 400 the doors map", () => {
    expect(() =>
      assertNoUnfiledAskDefinition([DEFINITION], null)
    ).not.toThrow();
    expect(() =>
      assertNoUnfiledAskDefinition([REFERENCE], "agent-1")
    ).not.toThrow();
    let caught: unknown;
    try {
      assertNoUnfiledAskDefinition([DEFINITION], "agent-1");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(UnfiledAskDefinitionError);
    expect(caught).toMatchObject({
      code: "BAD_REQUEST",
      statusCode: 400,
      // …naming where the block is.
      message: `${unfiledAskDefinitionMessage("write")} (Line 1)`,
    });
    // A write of several texts names the text, as planAskDefinitions does.
    expect(
      unfiledAskDefinitionRefusal(["Plain.", `Plan.\n\n${DEFINITION}`], "a")
    ).toMatch(/\(Edit 2, line 3\)$/);
    // The fix names the working route.
    expect(unfiledAskDefinitionMessage("write")).toMatch(
      /synap_create_document \(no `attachTo`\).*synap_attach_surface/
    );
  });

  it("a body door names the body route; a block it could not read says why", () => {
    const body = unfiledAskDefinitionRefusal(
      [DEFINITION],
      "agent-1",
      "write",
      "body"
    );
    expect(body).toMatch(/synap_create_document\(\{entityId\}\)/);
    // An entity that already has a body cannot take a second one: that case
    // names the door that changes it.
    expect(body).toMatch(
      /already has one, change that body with synap_update_document/
    );
    // An indented opener is no definition the pod can file: the refusal adds
    // the scanner's own sentence (rules out a bare generic refusal).
    const indented = DEFINITION.split("\n")
      .map((l, i) => (i === 0 ? `  ${l}` : l))
      .join("\n");
    expect(unfiledAskDefinitionRefusal([indented], "agent-1")).toMatch(
      /\(Line 1: start `:::synap-ask` at the beginning of a line\.\)$/
    );
    expect(unfiledAskDefinitionRefusal([DEFINITION], null)).toBeNull();
  });
});

// DERIVED from the reader, not from a list of shapes the guard knows, and
// BOTH ways: a `synap-ask` the READER renders as a directive but draws nothing
// for (its `missing-ref` error) must be held, or an agent's write of it is
// neither filed nor refused and lands as a card nobody can answer (document
// 7684aee5, 15 Dec 2026: eleven bare-JSON asks); one the reader never renders
// as a directive (an HTML comment, a code fence, an indented code block) or
// draws (a filled reference) must NOT be held, or a harmless edit is refused.
describe("held exactly when the reader renders an ask it cannot draw", () => {
  const BODIES: Record<string, string[]> = {
    "prose only": ["Which database?"],
    empty: [],
    "bare JSON, one line (document 7684aee5)": [
      '{"mode":"choose","prompt":"A1: where?","options":[{"label":"Nowhere","value":"none","recommended":true}]}',
    ],
    "bare JSON, pretty-printed, with ask": [
      "{",
      '  "key": "pick",',
      '  "ask": { "mode": "confirm", "prompt": "Ship?" }',
      "}",
      "",
      "Ship?",
    ],
    "a ```js fence": ["```js", '{"ask":{"mode":"confirm"}}', "```"],
    "a ```json-x fence": ["```json-x", '{"ask":{"mode":"confirm"}}', "```"],
    "a ```json definition": [
      "```json",
      '{"key":"pick","ask":{"mode":"confirm","prompt":"Ship?"}}',
      "```",
      "",
      "Ship?",
    ],
  };
  const FILLED = 'sessionId="6f1c2b0e-0a52-4c4e-9d33-2d6c0f6d9a11" slot="pick"';
  const OPENERS: Record<string, string> = {
    plain: ":::synap-ask",
    labelled: ":::synap-ask[Pick one]",
    "legacy props attribute": `:::synap-ask{cellProps='{"ask":{"mode":"confirm"}}'}`,
    "indented 2": "  :::synap-ask",
    "half reference": ':::synap-ask{slot="pick"}',
    "empty reference": ':::synap-ask{sessionId="" slot=""}',
    "filled reference": `:::synap-ask{${FILLED}}`,
  };
  const prefix = (b: string, p: string) => p + b.split("\n").join(`\n${p}`);
  const WRAPS: Record<string, (block: string) => string> = {
    alone: (b) => b,
    "after prose": (b) => `# Plan\n\nWe ship Friday.\n\n${b}\n\nAfter.`,
    "in a section": (b) => `::::synap-section{id="d" owner="ai"}\n${b}\n::::`,
    "in a quote": (b) => prefix(b, "> "),
    "in a list item": (b) => `- item\n\n${prefix(b, "  ")}`,
    "after a code span holding <!--": (b) =>
      `Write \`<!--\` to comment.\n\n${b}`,
    "in an HTML comment": (b) => `<!--\n${b}\n-->`,
    "in a code fence": (b) => `\`\`\`\`md\n${b}\n\`\`\`\``,
    "an indented code block": (b) => `Before.\n\n${prefix(b, "    ")}`,
  };
  const corpus = [
    ...Object.entries(BODIES).flatMap(([bn, body]) =>
      Object.entries(OPENERS).flatMap(([on, opener]) =>
        Object.entries(WRAPS).map(([wn, wrap]) => {
          const indent = opener.match(/^ */)![0];
          const block = [
            opener,
            ...body.map((l) => (l ? indent + l : l)),
            `${indent}:::`,
          ].join("\n");
          return { name: `${bn} / ${on} / ${wn}`, md: wrap(block) };
        })
      )
    ),
    { name: "a leaf ask", md: '::synap-ask{mode="confirm"}' },
    { name: "an inline ask", md: "Answer :synap-ask[this] please." },
    { name: "a filled leaf reference", md: `::synap-ask{${FILLED}}` },
    // Prose that only MENTIONS an ask: plain text to the reader (micromark 4:
    // a text directive follows no `:` and no `\`), so never held.
    {
      name: "prose: a block named mid-line",
      md: "See the :::synap-ask block.",
    },
    {
      name: "prose: a line that starts with the name",
      md: ":::synap-ask blocks are how a question is asked.",
    },
    {
      name: "prose: a leaf named",
      md: "::synap-ask is a leaf, it draws nothing.",
    },
    {
      name: "prose: an escaped colon",
      md: "An escaped \\:synap-ask stays text.",
    },
    {
      name: "prose: a table cell",
      md: "| syntax |\n| --- |\n| :::synap-ask |",
    },
    // …and what the reader does draw: one colon after a word, and a root
    // definition after a fence a list item left open (the item ends it).
    { name: "an inline ask after a word", md: "x:synap-ask" },
    {
      name: "a definition after a fence a list item left open",
      md: `- item\n  \`\`\`js\n  code\n\n:::synap-ask\n\`\`\`json\n{"ask":{"mode":"confirm"}}\n\`\`\`\n:::`,
    },
  ];
  const drawsNothing = (md: string) =>
    collectDiagnostics(md).some(
      (d) => d.directive === "synap-ask" && d.code === "missing-ref"
    );

  it("the corpus holds both kinds, in number", () => {
    const blind = corpus.filter((c) => drawsNothing(c.md));
    expect(blind.length).toBeGreaterThan(150);
    expect(corpus.length - blind.length).toBeGreaterThan(150);
  });

  it.each(corpus)("$name", ({ md }) => {
    const held = drawsNothing(md);
    expect(holdsAskDefinition([md])).toBe(held);
    if (held) {
      expect(() => assertNoUnfiledAskDefinition([md], "agent-1")).toThrow(
        UnfiledAskDefinitionError
      );
    } else {
      expect(() => assertNoUnfiledAskDefinition([md], "agent-1")).not.toThrow();
    }
    // A person's write keeps its bytes either way.
    expect(() => assertNoUnfiledAskDefinition([md], null)).not.toThrow();
  });
});

// WHO writes is derived by the guard itself, so every door inherits it.
describe("askWriterOf: the caller class every door inherits", () => {
  const FULL = [{ permissions: ["*"] }];
  const KEY = { scopes: FULL, clientId: null } as never;
  const APP = { scopes: FULL, clientId: "app_test" } as never;
  const BODY = `Plan.\n\n${DEFINITION}\n`;

  it("names each class", () => {
    expect(askWriterOf("agent-1")).toBe("agent");
    expect(askWriterOf(null)).toBe("person");
    expect(runWithGrant(KEY, () => askWriterOf(null))).toBe("unattributed");
    expect(runWithGrant(APP, () => askWriterOf(null))).toBe("person");
    // An agent acting in the request writes, even when its door names none;
    // the pod's own words say so with `writer: "person"`.
    expect(
      runWithGrant(KEY, () =>
        runWithActingAgent("agent-1", () => askWriterOf(null))
      )
    ).toBe("agent");
  });

  it("an unattributed key's question is refused with its line and a fix that is true for it", () => {
    let caught: unknown;
    try {
      runWithGrant(KEY, () => assertNoUnfiledAskDefinition([BODY], null));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(UnfiledAskDefinitionError);
    const message = (caught as Error).message;
    expect(message).toMatch(/line 3\b/);
    expect(message).toMatch(/acts as no agent.*only an agent key/);
    expect(message).not.toMatch(/synap_start_session|synap_create_document/);
    // A broken block says what to change.
    expect(() =>
      runWithGrant(KEY, () =>
        assertNoUnfiledAskDefinition(
          [':::synap-ask\n{"mode":"confirm"}\n:::'],
          null
        )
      )
    ).toThrow(/Line 1: the JSON of this/);
  });

  it("a person, a person's app sign-in and the pod keep their bytes; the shared writer too", async () => {
    expect(() => assertNoUnfiledAskDefinition([BODY], null)).not.toThrow();
    expect(() =>
      runWithGrant(APP, () => assertNoUnfiledAskDefinition([BODY], null))
    ).not.toThrow();
    // The last guard in the shared create door refuses the unattributed key.
    await expect(
      runWithGrant(KEY, () =>
        create({ provenance: { createdByKind: "human" } })
      )
    ).rejects.toThrow(/acts as no agent/);
    expect(storage.upload).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("the pod's own words (system provenance) are kept inside a key's request", async () => {
    await runWithGrant(KEY, () =>
      create({ provenance: { createdByKind: "system" } })
    );
    expect(storage.upload).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });
});

describe("a step's refusal", () => {
  it("says what an automation's author can do, in plain words: no tool names, no block syntax, no agent session advice", () => {
    const step = unfiledAskDefinitionMessage("write", "step");
    expect(step).toMatch(/Remove the question from this step's body/);
    expect(step).toMatch(/ask the person from a session instead/);
    expect(step).not.toMatch(
      /synap_|:::synap-ask|your own session|props block|definition/
    );
    expect(
      unfiledAskDefinitionRefusal([DEFINITION], "agent-1", "write", "step")
    ).toBe(step);
  });
});

describe("the sentence for a request already approved", () => {
  it("tells the person nothing was written and what moves it on, with no tool names and no 'reject it'", () => {
    const words = unfiledAskAfterApprovalSentence();
    expect(words).toMatch(/approved, but nothing was written/);
    expect(words).toMatch(/Ask whoever wrote it/);
    expect(words).not.toMatch(/synap_|:::synap-ask|Reject it|props block/);
  });
});

describe("createDocumentWithContent refuses an agent's unfiled definition", () => {
  it("an agent's markdown: refused before any upload or row", async () => {
    await expect(
      create({
        provenance: { createdByKind: "ai_agent", agentUserId: "agent-1" },
      })
    ).rejects.toThrow(unfiledAskDefinitionMessage("write"));
    expect(storage.upload).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("an agent's words approved for a person: refused with the approval text", async () => {
    await expect(create({ draftedByAgentUserId: "agent-1" })).rejects.toThrow(
      unfiledAskDefinitionMessage("approval")
    );
    expect(storage.upload).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("a person's body keeps its bytes", async () => {
    await create({});
    expect(storage.upload).toHaveBeenCalledTimes(1);
    const body = String(vi.mocked(storage.upload).mock.calls[0]![1]);
    expect(body).toContain("```json");
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("an agent's REFERENCE form, a fenced example, a verbatim source and an html page are written", async () => {
    const agent = {
      provenance: { createdByKind: "ai_agent", agentUserId: "agent-1" },
    };
    await create({ ...agent, content: `Plan.\n\n${REFERENCE}\n` });
    await create({ ...agent, content: IN_A_FENCE });
    await create({ ...agent, verbatim: true });
    expect(createSpy).toHaveBeenCalledTimes(3);
    // An html page is not markdown: its door judges it, this guard does not.
    // (Refused here only for skipping the html page door, never for an ask.)
    await expect(
      create({ ...agent, type: "html", mimeType: "text/html" })
    ).rejects.toThrow(/createHtmlPage/);
  });
});

describe("the file-upload door", () => {
  it("names dropping properties.content, says a retry cannot succeed, and never the document route", () => {
    const m = unfiledAskDefinitionRefusal(
      [DEFINITION],
      "agent-1",
      "write",
      "file"
    );
    expect(m).toMatch(/Drop `properties.content`/);
    expect(m).toMatch(/cannot succeed/);
    expect(m).not.toMatch(/synap_create_document/);
  });

  it("inlineBodyText reads only a string `content`", () => {
    expect(inlineBodyText({ content: "x" })).toBe("x");
    expect(inlineBodyText({ content: 3 })).toBe("");
    expect(inlineBodyText(undefined)).toBe("");
  });
});
