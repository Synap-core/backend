/**
 * `palette.route` (frame contract 67): the CHOICE, with the two reads stood
 * in (`PaletteRouteDeps`); the real SQL is `palette-route.pglite.test.ts`.
 * Each row rules out a wrong outcome:
 *  - nothing typed and no anchor reads nothing and says nothing (rules out a
 *    read per keystroke on an empty bar);
 *  - the name floor is the palette's (`PALETTE_NAME_MATCH_FLOOR`): a title the
 *    typed letters begin passes, a title one typo away does not (rules out
 *    "any near match is named");
 *  - a sentence that is not a name still finds the session whose work it
 *    names, with the route ranker's own reason (rules out "only a title
 *    typed whole fits");
 *  - the page's anchor, a session about it and a session linked to it are
 *    offered; one link query, only with an anchor (rules out "the page is
 *    ignored" and "a link read per candidate");
 *  - the order is name, page, words, at most three (rules out "the weakest
 *    evidence fills the list");
 *  - recent admits ONE session alone, only under a project lens, only of that
 *    project, only within a day (rules out "recent is a feed");
 *  - 200 sessions read set `truncated` (rules out "the list reads as all");
 *  - a failed read throws (rules out "a failure is 'nothing fits'");
 *  - no classifier or model client is imported (rules out "an AI call per
 *    keystroke").
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  paletteRoute,
  PALETTE_ROUTE_RECENT_MS,
  type PaletteRouteDeps,
  type RouteSession,
} from "./palette-route.js";
import type { PaletteScope } from "../palette-search/palette-search.js";
import type { Principal } from "../../access/door.js";

const NOW = new Date("2026-12-29T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const principal: Principal = { userId: "u1", grant: null };
const POD: PaletteScope = { kind: "pod" };
const projectScope = (projectId: string): PaletteScope => ({
  kind: "project",
  projectId,
  spaceIds: ["w1"],
  limited: false,
  lens: "w1",
});

/** A session `ageHours` old, newest rows first when listed in that order. */
function session(
  id: string,
  title: string | null,
  over: Partial<RouteSession> & { ageHours?: number } = {}
): RouteSession {
  const { ageHours = 1, ...rest } = over;
  return {
    id,
    title,
    goal: `Goal of ${id}`,
    status: "active",
    workspaceId: "w1",
    projectId: null,
    subjectEntityId: null,
    updatedAt: new Date(NOW.getTime() - ageHours * HOUR),
    ...rest,
  };
}

function depsOf(rows: RouteSession[], linked: string[] = []) {
  const sessions = vi.fn<PaletteRouteDeps["sessions"]>(async () => rows);
  const link = vi.fn<PaletteRouteDeps["linked"]>(
    async () => new Set(linked) as ReadonlySet<string>
  );
  return { deps: { sessions, linked: link }, sessions, link };
}

const run = (
  rows: RouteSession[],
  input: {
    query: string;
    scope?: PaletteScope;
    anchor?: { kind: string; id: string };
  },
  linked: string[] = []
) => {
  const d = depsOf(rows, linked);
  return {
    ...d,
    answer: paletteRoute(principal, { scope: POD, ...input }, d.deps, NOW),
  };
};

describe("palette.route: nothing to fit", () => {
  it("an empty line with no anchor is an empty list and reads nothing", async () => {
    const r = run([session("s1", "Pricing deck")], { query: "   " });
    expect(await r.answer).toEqual({ suggestions: [] });
    expect(r.sessions).not.toHaveBeenCalled();
    expect(r.link).not.toHaveBeenCalled();
  });

  it("a line no session fits is an empty list, not an error", async () => {
    const r = run([session("s1", "Pricing deck"), session("s2", "Hiring")], {
      query: "xylophone",
    });
    expect(await r.answer).toEqual({ suggestions: [] });
  });

  it("no session at all is an empty list", async () => {
    const r = run([], { query: "pricing" });
    expect(await r.answer).toEqual({ suggestions: [] });
  });
});

describe("palette.route: the name floor", () => {
  it("a title the typed letters begin is a name match (above the floor)", async () => {
    const r = run([session("s1", "Pricing deck"), session("s2", "Hiring")], {
      query: "pricin",
    });
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => [s.sessionId, s.because])).toEqual([
      ["s1", "name"],
    ]);
    expect(suggestions[0]).toMatchObject({
      title: "Pricing deck",
      workspaceId: "w1",
      status: "active",
    });
  });

  it("a title one typo away scores under the floor and is not a name match", async () => {
    const r = run([session("s1", "Pricing deck")], { query: "pricign" });
    expect(await r.answer).toEqual({ suggestions: [] });
  });

  it("a session with no title is named by its goal's first line", async () => {
    const r = run(
      [session("s1", null, { goal: "Ship the invoicing fix\nmore" })],
      {
        query: "invoicing",
      }
    );
    const { suggestions } = await r.answer;
    expect(suggestions[0]).toMatchObject({
      title: "Ship the invoicing fix",
      because: "name",
    });
  });
});

describe("palette.route: the words of a sentence", () => {
  it("a full sentence naming a session's work finds it, with the ranker's reason", async () => {
    const r = run(
      [
        session("s-newsletter", "Newsletter", {
          goal: "Draft the weekly issue",
        }),
        session("s-deck", "Pricing deck for board", {
          goal: "Prepare the pricing deck",
        }),
        session("s-hiring", "Hiring plan", { goal: "Open roles" }),
      ],
      { query: "please send the pricing deck to the board before friday" }
    );
    const { suggestions } = await r.answer;
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      sessionId: "s-deck",
      because: "words",
    });
    expect(suggestions[0]!.reason).toMatch(/^You mentioned “pricing”/);
    // Plain words: no id, and not the ranker's "anything new" filler.
    expect(suggestions[0]!.reason).not.toMatch(/s-deck|anything new/);
  });

  it("words in a session's goal alone never admit it (the name is the evidence)", async () => {
    const r = run(
      [session("s1", "Margin work", { goal: "Review pricing assumptions" })],
      { query: "send the pricing sheet around" }
    );
    expect(await r.answer).toEqual({ suggestions: [] });
  });
});

describe("palette.route: what the page shows", () => {
  it("the anchor's own session is offered, even with nothing typed", async () => {
    const r = run([session("s1", "Weekly sync"), session("s2", "Other")], {
      query: "",
      anchor: { kind: "session", id: "s1" },
    });
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => [s.sessionId, s.because])).toEqual([
      ["s1", "page"],
    ]);
    expect(suggestions[0]!.reason).toBe(
      "This is the session you are looking at"
    );
  });

  it("a session about the anchor record is offered with the ranker's reason", async () => {
    const r = run(
      [
        session("s1", "Weekly sync"),
        session("s2", "Acme renewal", { subjectEntityId: "e1" }),
        session("s3", "Other", { subjectEntityId: "e2" }),
      ],
      { query: "", anchor: { kind: "entity", id: "e1" } }
    );
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => [s.sessionId, s.because])).toEqual([
      ["s2", "page"],
    ]);
    expect(suggestions[0]!.reason).toMatch(/^Already open on this /);
  });

  it("a session of the anchor project is about it", async () => {
    const r = run(
      [
        session("s1", "Roadmap", { projectId: "p1" }),
        session("s2", "Other", { projectId: "p2" }),
      ],
      { query: "", anchor: { kind: "project", id: "p1" } }
    );
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => s.sessionId)).toEqual(["s1"]);
  });

  it("a linked session is offered, after the ones about it; ONE link read, only with an anchor", async () => {
    const rows = [
      session("s1", "Linked work"),
      session("s2", "About it", { subjectEntityId: "e1" }),
      session("s3", "Unrelated"),
    ];
    const withAnchor = run(
      rows,
      { query: "", anchor: { kind: "entity", id: "e1" } },
      ["s1"]
    );
    const { suggestions } = await withAnchor.answer;
    expect(suggestions.map((s) => s.sessionId)).toEqual(["s2", "s1"]);
    expect(suggestions[1]!.reason).toMatch(/^Linked to this /);
    expect(withAnchor.link).toHaveBeenCalledTimes(1);
    expect(withAnchor.link).toHaveBeenCalledWith(["s1", "s2", "s3"], {
      kind: "entity",
      id: "e1",
    });

    const without = run(rows, { query: "linked" });
    await without.answer;
    expect(without.link).not.toHaveBeenCalled();
  });
});

describe("palette.route: order and cap", () => {
  it("offers name, then page, then words, at most three", async () => {
    const r = run(
      [
        session("s-extra", "Pricing review"),
        session("s-words", "Deck review"),
        session("s-anchor", "Weekly sync"),
        session("s-name", "Pricing deck sign off"),
      ],
      {
        query: "pricing deck sign off",
        anchor: { kind: "session", id: "s-anchor" },
      }
    );
    const { suggestions } = await r.answer;
    expect(suggestions).toHaveLength(3);
    expect(suggestions.map((s) => s.because)).toEqual([
      "name",
      "page",
      "words",
    ]);
    expect(suggestions[0]!.sessionId).toBe("s-name");
    expect(suggestions[1]!.sessionId).toBe("s-anchor");
  });

  it("a session is offered once, under its strongest evidence", async () => {
    const r = run([session("s1", "Pricing deck")], {
      query: "pricing deck",
      anchor: { kind: "session", id: "s1" },
    });
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => [s.sessionId, s.because])).toEqual([
      ["s1", "name"],
    ]);
  });

  it("recent breaks a tie: of two equal name matches the newer comes first", async () => {
    const r = run(
      [
        session("s-new", "Pricing deck", { ageHours: 1 }),
        session("s-old", "Pricing deck", { ageHours: 5 }),
      ],
      { query: "pricing deck" }
    );
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => s.sessionId)).toEqual(["s-new", "s-old"]);
  });
});

describe("palette.route: recent, alone", () => {
  const rows = [
    session("r1", "Alpha", { projectId: "p1", ageHours: 1 }),
    session("r2", "Beta", { projectId: "p1", ageHours: 2 }),
    session("r-other", "Gamma", { projectId: "p2", ageHours: 1 }),
    session("r-old", "Delta", { projectId: "p1", ageHours: 30 }),
  ];

  it("under a project lens it admits ONE session of that project touched within a day, the newest", async () => {
    const r = run(rows, { query: "xylophone", scope: projectScope("p1") });
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => [s.sessionId, s.because])).toEqual([
      ["r1", "recent"],
    ]);
    expect(suggestions[0]!.reason).toBe(
      "Worked on in the last day in this project"
    );
  });

  it("a project whose sessions are all older than a day admits none", async () => {
    const r = run(
      [session("r-old", "Delta", { projectId: "p1", ageHours: 30 })],
      {
        query: "xylophone",
        scope: projectScope("p1"),
      }
    );
    expect(await r.answer).toEqual({ suggestions: [] });
    expect(PALETTE_ROUTE_RECENT_MS).toBe(24 * HOUR);
  });

  it("with no project lens, recency alone admits nothing", async () => {
    for (const scope of [POD, { kind: "space", workspaceId: "w1" } as const]) {
      const r = run(rows, { query: "xylophone", scope });
      expect(await r.answer).toEqual({ suggestions: [] });
    }
  });
});

describe("palette.route: the cap and failures", () => {
  it("asks for at most 200 sessions, once, as the caller in the lens", async () => {
    const r = run([session("s1", "Pricing deck")], { query: "pricing" });
    await r.answer;
    expect(r.sessions).toHaveBeenCalledTimes(1);
    expect(r.sessions).toHaveBeenCalledWith(principal, POD, 200);
  });

  it("sets truncated when the cap is reached, and only then", async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => session(`s${i}`, `Session ${i}`));
    const full = await run(many(200), { query: "xylophone" }).answer;
    expect(full).toEqual({ suggestions: [], truncated: true });
    const under = await run(many(199), { query: "xylophone" }).answer;
    expect(under).toEqual({ suggestions: [] });
    expect("truncated" in under).toBe(false);
  });

  it("the sessions read rejecting makes the read throw, never an empty list", async () => {
    const deps: PaletteRouteDeps = {
      sessions: async () => {
        throw new Error("db down");
      },
      linked: async () => new Set(),
    };
    await expect(
      paletteRoute(principal, { query: "pricing", scope: POD }, deps, NOW)
    ).rejects.toThrow("db down");
  });

  it("the link read rejecting makes the read throw", async () => {
    const deps: PaletteRouteDeps = {
      sessions: async () => [session("s1", "Weekly sync")],
      linked: async () => {
        throw new Error("links down");
      },
    };
    await expect(
      paletteRoute(
        principal,
        { query: "", scope: POD, anchor: { kind: "entity", id: "e1" } },
        deps,
        NOW
      )
    ).rejects.toThrow("links down");
  });
});

describe("palette.route: no AI, no classifier", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const specifiers = (file: string): string[] => {
    const src = readFileSync(join(here, file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    return [...src.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map(
      (m) => m[1]!
    );
  };

  it("NON-VACUITY: the scan sees the imports it is meant to judge", () => {
    expect(specifiers("palette-route.ts")).toContain(
      "../routing/suggest-routes.js"
    );
    expect(specifiers("palette-route.deps.ts")).toContain("@synap/database");
  });

  it.each(["palette-route.ts", "palette-route.deps.ts"])(
    "%s imports no classifier, model client or embedding",
    (file) => {
      const bad = specifiers(file).filter((s) =>
        /classify|anthropic|openai|ai-sdk|\/ai\/|intelligence|llm|embed|knowledge\//i.test(
          s
        )
      );
      expect(bad).toEqual([]);
    }
  );
});
