/**
 * The resume read's words (`session-topics.ts`): how a query splits into
 * topics, and the TypeScript twin of the window clause. The SQL clause runs
 * for real in `work-graph.query.pglite.test.ts` on the same rows.
 */
import { describe, it, expect } from "vitest";
import {
  parseSessionQuery,
  sessionMatchesTopic,
  topicWords,
  SESSION_QUERY_NO_WORDS_ERROR,
  SESSION_QUERY_TOO_MANY_TOPICS_ERROR,
  SESSION_TOPICS_MAX,
} from "./session-topics.js";

describe("parseSessionQuery", () => {
  it("splits the founder's sentence into topics of words", () => {
    const parsed = parseSessionQuery(
      "display page, timeline for docs and channels, channel renderer"
    );
    expect(parsed).toEqual({
      ok: true,
      topics: [
        { topic: "display page", words: ["display", "page"] },
        {
          topic: "timeline for docs and channels",
          words: ["timeline", "docs", "channels"],
        },
        { topic: "channel renderer", words: ["channel", "renderer"] },
      ],
    });
  });

  it("splits on semicolons and new lines too, and drops a topic with no word", () => {
    const parsed = parseSessionQuery("map;\n ui ;  Floating MAP, variant C");
    expect(parsed).toEqual({
      ok: true,
      topics: [
        { topic: "map", words: ["map"] },
        { topic: "Floating MAP", words: ["floating", "map"] },
        { topic: "variant C", words: ["variant"] },
      ],
    });
  });

  it("refuses a query with no word to match", () => {
    expect(parseSessionQuery("a, of, ui")).toEqual({
      ok: false,
      error: SESSION_QUERY_NO_WORDS_ERROR,
    });
    expect(parseSessionQuery("  ,  ")).toEqual({
      ok: false,
      error: SESSION_QUERY_NO_WORDS_ERROR,
    });
  });

  it("refuses more topics than it reads", () => {
    const many = Array.from(
      { length: SESSION_TOPICS_MAX + 1 },
      (_, i) => `topic${i}`
    ).join(", ");
    expect(parseSessionQuery(many)).toEqual({
      ok: false,
      error: SESSION_QUERY_TOO_MANY_TOPICS_ERROR,
    });
  });

  it("keeps letters beyond ASCII", () => {
    expect(topicWords("Écran d'accueil")).toEqual(["écran", "accueil"]);
  });
});

describe("sessionMatchesTopic", () => {
  const row = {
    title: "W0: Display page shell",
    goal: "Draw the channel renderer.",
  };
  it("matches when every word is in the title or the goal", () => {
    expect(sessionMatchesTopic(row, ["display", "page"])).toBe(true);
    expect(sessionMatchesTopic(row, ["display", "renderer"])).toBe(true);
  });
  it("does not match when one word is missing", () => {
    expect(sessionMatchesTopic(row, ["display", "timeline"])).toBe(false);
  });
  it("reads a missing title or goal as empty", () => {
    expect(
      sessionMatchesTopic({ title: null, goal: "Channel cell" }, ["channel"])
    ).toBe(true);
    expect(sessionMatchesTopic({}, ["channel"])).toBe(false);
  });
});
