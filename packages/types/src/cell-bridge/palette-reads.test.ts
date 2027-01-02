/**
 * The palette brain's reads (frame contract 39, wave 6f5b924c): what the
 * browser's palette reads directly, now asked through the frame bridge. Each
 * row rules out a wrong outcome:
 *  - `search.records` forwards `viewTypes` as a list (rules out "the view
 *    sub-filter is dropped and every view comes back");
 *  - `query.understand` answers the kinds, the confidence and the words left,
 *    never the routing or the hints, and a read with no understanding throws
 *    (rules out "a failed parse reads as 'names no kind'");
 *  - `intelligence.commands` answers each command lean: the start of its
 *    prompt and its inputs, never the whole prompt or its permissions;
 *  - only the two searches may be stamped pod-wide.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_LIST_PARAMS,
  CELL_BRIDGE_POD_LENS_OPS,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_READ_OPS,
  INTELLIGENCE_COMMAND_PREVIEW_CHARS,
  intelligenceCommandsAnswer,
  isCellBridgePodLensOp,
  pickBridgeParams,
  queryUnderstandAnswer,
} from "./index.js";

describe("search.records: the view sub-filter", () => {
  it("carries viewTypes as a list, forwarded as one comma string", () => {
    expect(CELL_BRIDGE_READ_OPS["search.records"]).toContain("viewTypes");
    expect(CELL_BRIDGE_LIST_PARAMS.has("viewTypes")).toBe(true);
    expect(
      pickBridgeParams("search.records", {
        query: "board",
        collections: ["views"],
        viewTypes: ["kanban", "table"],
        workspaceId: "not-yours",
      })
    ).toEqual({
      query: "board",
      collections: "views",
      viewTypes: "kanban,table",
    });
  });
});

describe("query.understand", () => {
  it("is asked with the words only, and is not a set of records", () => {
    expect(CELL_BRIDGE_READ_OPS["query.understand"]).toEqual(["query"]);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["query.understand"]).toBe(
      "unaffected"
    );
  });

  it("answers the kinds named, how sure, and the words left; nothing else", () => {
    expect(
      queryUnderstandAnswer({
        query: "people at acme",
        routedTo: ["structured"],
        understanding: {
          profileTypes: ["person", 7, ""],
          propertyHints: [{ key: "company", value: "acme" }],
          temporal: false,
          confidence: 0.8,
          cleanedQuery: "acme",
        },
        lens: { workspaceId: "w" },
      })
    ).toEqual({
      query: "people at acme",
      understanding: {
        profileTypes: ["person"],
        confidence: 0.8,
        cleanedQuery: "acme",
      },
    });
  });

  it("a confidence outside 0..1 is held to it", () => {
    const read = (confidence: unknown) =>
      queryUnderstandAnswer({
        query: "x",
        understanding: { profileTypes: [], confidence, cleanedQuery: "x" },
      }).understanding.confidence;
    expect(read(3)).toBe(1);
    expect(read(-1)).toBe(0);
    expect(read("high")).toBe(0);
  });

  it("an answer with no understanding was not that read: it throws", () => {
    expect(() => queryUnderstandAnswer({ query: "x" })).toThrow();
    expect(() => queryUnderstandAnswer(null)).toThrow();
  });
});

describe("intelligence.commands", () => {
  it("is asked with a limit, and is what the space runs", () => {
    expect(CELL_BRIDGE_READ_OPS["intelligence.commands"]).toEqual(["limit"]);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["intelligence.commands"]).toBe(
      "unaffected"
    );
  });

  it("answers each command lean: its preview and its inputs, never its prompt or permissions", () => {
    const prompt = "Summarise @{arg:topic:text} for me. ".repeat(10);
    const answer = intelligenceCommandsAnswer({
      commands: [
        {
          id: "c1",
          title: "Summarise",
          promptTemplate: prompt,
          derivedInputs: [
            { name: "topic", label: "Topic", type: "text", default: null },
            { name: "tone", type: "choice", options: ["dry", "warm", 3] },
            { label: "no name" },
          ],
          allowedTools: ["web.read"],
          permissionsProfile: "propose_writes",
          outputMode: "text",
          workspaceId: "w1",
          updatedAt: new Date("2026-12-17T10:00:00Z"),
        },
        { title: "no id" },
      ],
    });
    expect(answer).toEqual({
      commands: [
        {
          id: "c1",
          title: "Summarise",
          preview: prompt.slice(0, INTELLIGENCE_COMMAND_PREVIEW_CHARS),
          inputs: [
            {
              name: "topic",
              label: "Topic",
              type: "text",
              options: [],
              default: null,
            },
            {
              name: "tone",
              label: null,
              type: "choice",
              options: ["dry", "warm"],
              default: null,
            },
          ],
          outputMode: "text",
          workspaceId: "w1",
          updatedAt: "2026-12-17T10:00:00.000Z",
        },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain("propose_writes");
    expect(JSON.stringify(answer)).not.toContain("web.read");
  });

  it("an answer with no commands list was not that read: it throws", () => {
    expect(() => intelligenceCommandsAnswer({})).toThrow();
  });
});

describe("the pod-wide lens", () => {
  it("only the find, the record search and the palette doors may be stamped pod-wide", () => {
    expect([...CELL_BRIDGE_POD_LENS_OPS].sort()).toEqual([
      "find.things",
      "palette.acts",
      "palette.route",
      "palette.search",
      "search.records",
    ]);
    expect(isCellBridgePodLensOp("search.records")).toBe(true);
    expect(isCellBridgePodLensOp("entities.list")).toBe(false);
    expect(isCellBridgePodLensOp("ask.answer")).toBe(false);
  });
});
