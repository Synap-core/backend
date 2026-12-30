/**
 * `palette.route` (frame contract 69): the CHOICE, with the two reads stood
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
 *  - a line that names nothing gets nothing, however recent the sessions
 *    (rules out "recent is a feed");
 *  - more than 200 sessions set `truncated`, exactly 200 do not (rules out
 *    "the list reads as all" and a false "there are more");
 *  - a failed read throws, the goals' too (rules out "a failure is 'nothing
 *    fits'");
 *  - goals: named, the page itself, words only, ranked before a session at
 *    equal evidence, never offered beside a session of theirs for the same
 *    evidence unless the line names the session, inside the cap of three
 *    with the sessions (rules out "a goal is a second list" and "a goal and
 *    its session fill the three"); which goals are READ (unreadable, closed)
 *    is the pglite test's;
 *  - no classifier or model client is imported (rules out "an AI call per
 *    keystroke").
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  paletteRoute,
  type PaletteRouteDeps,
  type RouteSession,
  type RouteTrack,
} from "./palette-route.js";
import type { PaletteRouteSuggestion } from "@synap-core/types/cell-bridge";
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
    trackId: null,
    updatedAt: new Date(NOW.getTime() - ageHours * HOUR),
    ...rest,
  };
}

/** A live goal `ageHours` old. */
function track(
  id: string,
  name: string,
  over: Partial<RouteTrack> & { ageHours?: number } = {}
): RouteTrack {
  const { ageHours = 1, ...rest } = over;
  return {
    id,
    name,
    direction: null,
    status: "active",
    projectId: "p-of-" + id,
    workspaceId: "w1",
    updatedAt: new Date(NOW.getTime() - ageHours * HOUR),
    ...rest,
  };
}

const idOf = (s: PaletteRouteSuggestion) =>
  s.kind === "session" ? s.sessionId : s.trackId;

function depsOf(
  rows: RouteSession[],
  linked: string[] = [],
  goals: RouteTrack[] = []
) {
  const sessions = vi.fn<PaletteRouteDeps["sessions"]>(async () => rows);
  const tracks = vi.fn<PaletteRouteDeps["tracks"]>(async () => goals);
  const link = vi.fn<PaletteRouteDeps["linked"]>(
    async () => new Set(linked) as ReadonlySet<string>
  );
  return { deps: { sessions, tracks, linked: link }, sessions, tracks, link };
}

const run = (
  rows: RouteSession[],
  input: {
    query: string;
    scope?: PaletteScope;
    anchor?: { kind: string; id: string };
  },
  linked: string[] = [],
  goals: RouteTrack[] = []
) => {
  const d = depsOf(rows, linked, goals);
  return {
    ...d,
    answer: paletteRoute(principal, { scope: POD, ...input }, d.deps),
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
    expect(suggestions.map((s) => [idOf(s), s.because])).toEqual([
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
      kind: "session",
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
    expect(suggestions.map((s) => [idOf(s), s.because])).toEqual([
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
    expect(suggestions.map((s) => [idOf(s), s.because])).toEqual([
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
    expect(suggestions.map((s) => idOf(s))).toEqual(["s1"]);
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
    expect(suggestions.map((s) => idOf(s))).toEqual(["s2", "s1"]);
    expect(suggestions[1]!.reason).toMatch(/^Linked to this /);
    expect(withAnchor.link).toHaveBeenCalledTimes(1);
    expect(withAnchor.link).toHaveBeenCalledWith(
      { sessionIds: ["s1", "s2", "s3"], trackIds: [] },
      { kind: "entity", id: "e1" }
    );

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
    expect(idOf(suggestions[0]!)).toBe("s-name");
    expect(idOf(suggestions[1]!)).toBe("s-anchor");
  });

  it("a session is offered once, under its strongest evidence", async () => {
    const r = run([session("s1", "Pricing deck")], {
      query: "pricing deck",
      anchor: { kind: "session", id: "s1" },
    });
    const { suggestions } = await r.answer;
    expect(suggestions.map((s) => [idOf(s), s.because])).toEqual([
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
    expect(suggestions.map((s) => idOf(s))).toEqual(["s-new", "s-old"]);
  });
});

describe("palette.route: goals", () => {
  const kinds = (s: PaletteRouteSuggestion[]) =>
    s.map((x) => [x.kind, idOf(x), x.because]);

  it("a line that names a goal offers it, saying what it is, with its project and no raw status in the reason", async () => {
    const r = run(
      [session("s1", "Weekly sync")],
      { query: "launch plan" },
      [],
      [track("g1", "Launch plan", { projectId: "p9", status: "paused" })]
    );
    const { suggestions } = await r.answer;
    expect(suggestions).toEqual([
      {
        kind: "track",
        trackId: "g1",
        projectId: "p9",
        title: "Launch plan",
        workspaceId: "w1",
        status: "paused",
        because: "name",
        reason: "Its name matches what you typed",
      },
    ]);
  });

  it("the page IS a goal: it is offered first, even with nothing typed; its reason names the goal with the shared noun", async () => {
    const r = run(
      [session("s1", "Hiring plan")],
      { query: "", anchor: { kind: "track", id: "g1" } },
      [],
      [track("g1", "Launch plan"), track("g2", "Other goal")]
    );
    const { suggestions } = await r.answer;
    expect(kinds(suggestions)).toEqual([["track", "g1", "page"]]);
    expect(suggestions[0]!.reason).toBe("This is the goal you are looking at");
    expect(suggestions[0]!.reason).not.toMatch(/active|g1/);
  });

  it("a project page offers its goals and its sessions, goals first", async () => {
    const r = run(
      [session("s1", "Roadmap", { projectId: "p1" })],
      { query: "", anchor: { kind: "project", id: "p1" } },
      [],
      [track("g1", "Launch", { projectId: "p1" }), track("g2", "Elsewhere")]
    );
    const { suggestions } = await r.answer;
    expect(kinds(suggestions)).toEqual([
      ["track", "g1", "page"],
      ["session", "s1", "page"],
    ]);
    expect(suggestions[0]!.reason).toMatch(/^A goal of this /);
  });

  it("a goal linked to the anchor is offered; the link read is ONE query for sessions and goals", async () => {
    const r = run(
      [session("s1", "Weekly sync")],
      { query: "", anchor: { kind: "entity", id: "e1" } },
      ["g1"],
      [track("g1", "Launch")]
    );
    const { suggestions } = await r.answer;
    expect(kinds(suggestions)).toEqual([["track", "g1", "page"]]);
    expect(suggestions[0]!.reason).toMatch(/^Linked to this /);
    expect(r.link).toHaveBeenCalledTimes(1);
    expect(r.link).toHaveBeenCalledWith(
      { sessionIds: ["s1"], trackIds: ["g1"] },
      { kind: "entity", id: "e1" }
    );
  });

  it("words only: a sentence naming a goal's work finds the goal, with the ranker's reason", async () => {
    const r = run(
      [session("s1", "Hiring plan", { goal: "Open roles" })],
      { query: "please check the onboarding checklist before friday" },
      [],
      [track("g1", "Onboarding checklist"), track("g2", "Fundraising")]
    );
    const { suggestions } = await r.answer;
    expect(kinds(suggestions)).toEqual([["track", "g1", "words"]]);
    expect(suggestions[0]!.reason).toMatch(/^You mentioned “/);
  });

  it("equal evidence: a goal comes before a session, though the session is newer", async () => {
    const r = run(
      [session("s1", "Pricing deck", { ageHours: 1 })],
      { query: "pricing deck" },
      [],
      [track("g1", "Pricing deck", { ageHours: 50 })]
    );
    const { suggestions } = await r.answer;
    expect(kinds(suggestions)).toEqual([
      ["track", "g1", "name"],
      ["session", "s1", "name"],
    ]);
  });

  it("a goal and a session of it are not both offered for the same evidence: the goal stays", async () => {
    // Both are about the project (page), and both carry the sentence's words.
    const page = run(
      [session("s1", "Roadmap", { projectId: "p1", trackId: "g1" })],
      { query: "", anchor: { kind: "project", id: "p1" } },
      [],
      [track("g1", "Launch", { projectId: "p1" })]
    );
    expect(kinds((await page.answer).suggestions)).toEqual([
      ["track", "g1", "page"],
    ]);
    const words = run(
      [
        session("s1", "Onboarding checklist work", {
          trackId: "g1",
          goal: "Onboarding checklist",
        }),
      ],
      { query: "please check the onboarding checklist before friday" },
      [],
      [track("g1", "Onboarding checklist")]
    );
    expect(kinds((await words.answer).suggestions)).toEqual([
      ["track", "g1", "words"],
    ]);
  });

  it("a session of another goal, or of none, is not dropped for a goal it does not serve", async () => {
    const r = run(
      [
        session("s1", "Roadmap", { projectId: "p1", trackId: "g-other" }),
        session("s2", "Notes", { projectId: "p1" }),
      ],
      { query: "", anchor: { kind: "project", id: "p1" } },
      [],
      [track("g1", "Launch", { projectId: "p1" })]
    );
    expect(kinds((await r.answer).suggestions)).toEqual([
      ["track", "g1", "page"],
      ["session", "s1", "page"],
      ["session", "s2", "page"],
    ]);
  });

  it("except when the line names the session: both are offered", async () => {
    const r = run(
      [session("s1", "Launch plan", { trackId: "g1" })],
      { query: "launch plan" },
      [],
      [track("g1", "Launch plan")]
    );
    expect(kinds((await r.answer).suggestions)).toEqual([
      ["track", "g1", "name"],
      ["session", "s1", "name"],
    ]);
  });

  it("the page IS a goal: its sessions are not offered beside it, and are when the goal itself is not offered", async () => {
    const rows = [session("s1", "Kickoff", { trackId: "g1" })];
    const anchor = { kind: "track", id: "g1" };
    const withGoal = run(
      rows,
      { query: "", anchor },
      [],
      [track("g1", "Launch")]
    );
    expect(kinds((await withGoal.answer).suggestions)).toEqual([
      ["track", "g1", "page"],
    ]);
    // The goal is closed or unreadable (so not read): the session still says
    // what it serves, naming nothing of the goal.
    const without = run(rows, { query: "", anchor }, [], []);
    const { suggestions } = await without.answer;
    expect(kinds(suggestions)).toEqual([["session", "s1", "page"]]);
    expect(suggestions[0]!.reason).toBe("Serves this goal");
  });

  it("the cap of three holds for goals and sessions together", async () => {
    const r = run(
      [
        session("s1", "Pricing deck"),
        session("s2", "Pricing deck"),
        session("s3", "Pricing deck"),
      ],
      { query: "pricing deck" },
      [],
      [track("g1", "Pricing deck"), track("g2", "Pricing deck")]
    );
    const { suggestions } = await r.answer;
    expect(suggestions).toHaveLength(3);
    // The goals come first at equal evidence.
    expect(suggestions.map((s) => s.kind)).toEqual([
      "track",
      "track",
      "session",
    ]);
  });

  it("a goal read is made even with no session; no session and no goal is an empty list", async () => {
    const r = run([], { query: "launch" }, [], [track("g1", "Launch")]);
    expect(kinds((await r.answer).suggestions)).toEqual([
      ["track", "g1", "name"],
    ]);
    expect(await run([], { query: "launch" }).answer).toEqual({
      suggestions: [],
    });
  });

  it("a line naming nothing suggests no goal, however recent", async () => {
    const r = run(
      [],
      { query: "xylophone" },
      [],
      [track("g1", "Launch"), track("g2", "Hiring")]
    );
    expect(await r.answer).toEqual({ suggestions: [] });
  });
});

describe("palette.route: a line that names nothing", () => {
  it("shows no suggestion, however recent the sessions and whatever the lens", async () => {
    const rows = [
      session("r1", "Alpha", { projectId: "p1", ageHours: 1 }),
      session("r2", "Beta", { projectId: "p1", ageHours: 2 }),
    ];
    for (const scope of [
      POD,
      { kind: "space", workspaceId: "w1" } as const,
      projectScope("p1"),
    ]) {
      const r = run(rows, { query: "xylophone", scope });
      expect(await r.answer).toEqual({ suggestions: [] });
    }
  });
});

describe("palette.route: the cap and failures", () => {
  it("asks for one more than the 200 it reads, once, as the caller in the lens", async () => {
    const r = run([session("s1", "Pricing deck")], { query: "pricing" });
    await r.answer;
    expect(r.sessions).toHaveBeenCalledTimes(1);
    expect(r.sessions).toHaveBeenCalledWith(principal, POD, 201);
  });

  it("asks for goals ONCE, one more than the 200 it reads, in the same lens", async () => {
    const r = run([session("s1", "Pricing deck")], { query: "pricing" });
    await r.answer;
    expect(r.tracks).toHaveBeenCalledTimes(1);
    expect(r.tracks).toHaveBeenCalledWith(principal, POD, 201);
  });

  it("sets truncated when there are more goals than the cap, and only then", async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => track(`g${i}`, `Goal ${i}`));
    const full = await run([], { query: "xylophone" }, [], many(201)).answer;
    expect(full).toEqual({ suggestions: [], truncated: true });
    const under = await run([], { query: "xylophone" }, [], many(200)).answer;
    expect(under).toEqual({ suggestions: [] });
  });

  it("the goals read rejecting makes the read throw, never an empty list", async () => {
    const deps: PaletteRouteDeps = {
      sessions: async () => [session("s1", "Pricing deck")],
      tracks: async () => {
        throw new Error("goals down");
      },
      linked: async () => new Set(),
    };
    await expect(
      paletteRoute(principal, { query: "pricing", scope: POD }, deps)
    ).rejects.toThrow("goals down");
  });

  it("sets truncated when there are more than the cap, and only then", async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => session(`s${i}`, `Session ${i}`));
    const full = await run(many(201), { query: "xylophone" }).answer;
    expect(full).toEqual({ suggestions: [], truncated: true });
    const under = await run(many(200), { query: "xylophone" }).answer;
    expect(under).toEqual({ suggestions: [] });
    expect("truncated" in under).toBe(false);
  });

  it("the sessions read rejecting makes the read throw, never an empty list", async () => {
    const deps: PaletteRouteDeps = {
      sessions: async () => {
        throw new Error("db down");
      },
      tracks: async () => [],
      linked: async () => new Set(),
    };
    await expect(
      paletteRoute(principal, { query: "pricing", scope: POD }, deps)
    ).rejects.toThrow("db down");
  });

  it("the link read rejecting makes the read throw", async () => {
    const deps: PaletteRouteDeps = {
      sessions: async () => [session("s1", "Weekly sync")],
      tracks: async () => [],
      linked: async () => {
        throw new Error("links down");
      },
    };
    await expect(
      paletteRoute(
        principal,
        { query: "", scope: POD, anchor: { kind: "entity", id: "e1" } },
        deps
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
