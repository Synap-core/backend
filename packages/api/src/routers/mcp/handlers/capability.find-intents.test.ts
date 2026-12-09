/**
 * `synap_find` routes a request to the space that DECLARES it (space contract
 * lot L3) — driven through the REAL handler, English and French.
 *
 * FIXTURE: the ten DRAFT requests of `space-routing.draft-requests.ts` (written
 * by an agent for the founder to validate; they are not his words) against six
 * spaces carrying their template purposes and PROPOSED declared intents.
 *
 * WHAT IS REAL: the handler, `findByIntent`, `listSpaceCandidates`, THE brief
 * reader (`readSpaceBrief`, so the stored shape is what is tested), the intent
 * matcher and `rankByTerms`. WHAT IS STUBBED: the I/O boundaries, exactly as
 * in `capability.find-spaces.test.ts`.
 *
 * NOT COVERED: the live pod. The ten drafts through `synap_find` on the
 * deployed pod are the dogfood step.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  memberIds: [] as string[],
  memberThrows: false,
  memberCalls: [] as string[],
  workspaceRows: [] as Array<Record<string, unknown>>,
  profileRows: [] as Array<Record<string, unknown>>,
  tablesRead: [] as string[],
}));

vi.mock("@synap/database", async (orig) => {
  const actual = await orig<typeof import("@synap/database")>();
  const rowsFor = (table: unknown) => {
    if (table === actual.workspaces) {
      h.tablesRead.push("workspaces");
      return h.workspaceRows;
    }
    if (table === actual.profiles) {
      h.tablesRead.push("profiles");
      return h.profileRows;
    }
    return [];
  };
  return {
    ...actual,
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: () => Promise.resolve(rowsFor(table)),
        }),
      }),
    },
  };
});

vi.mock("../../hub-protocol/rest/_shared.js", async (orig) => {
  const actual =
    await orig<typeof import("../../hub-protocol/rest/_shared.js")>();
  return {
    ...actual,
    getUserMemberWorkspaceIds: async (userId: string) => {
      h.memberCalls.push(userId);
      if (h.memberThrows) throw new Error("workspace_members down");
      return h.memberIds;
    },
  };
});

vi.mock("../../../access/door.js", async (orig) => ({
  ...(await orig<typeof import("../../../access/door.js")>()),
  canRead: async () => true,
}));

vi.mock(
  "../../../services/capabilities/capability-registry.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    listCapabilities: async () => [],
  })
);
vi.mock("../../../services/capabilities/intent-registry.js", () => ({
  listIntentSlugs: async () => [],
  listIntentRows: async () => [],
}));
vi.mock(
  "../../../services/focus-sessions/match-session-template.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    matchSessionTemplate: async () => ({ candidates: [], optOut: {} }),
  })
);

import {
  DRAFT_REQUESTS,
  DRAFT_SPACES,
} from "../../../services/discover/__tests__/space-routing.draft-requests.js";

const { capabilityHandlers } = await import("./capability.js");

const idOf = (name: string): string =>
  DRAFT_SPACES.find((s) => s.name === name)!.id;

/** Rows shaped as the workspace table holds them: intents stored in the brief. */
const rows = (withIntents: boolean) =>
  DRAFT_SPACES.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.purpose,
    settings: {
      onboarding: {
        collect: s.kinds.slice(0, 2).map((profileSlug) => ({ profileSlug })),
        ...(withIntents ? { intents: s.intents } : {}),
      },
    },
  }));

const PROFILES = DRAFT_SPACES.flatMap((s) =>
  s.kinds.map((slug) => ({ workspaceId: s.id, slug }))
);

async function find(
  args: Record<string, unknown>
): Promise<Record<string, any>> {
  const res = (await capabilityHandlers.synap_find!({
    toolName: "synap_find",
    args: { catalogs: ["spaces"], ...args },
    userId: "user-1",
    apiKeyScopes: ["mcp.read"],
    agentUserId: "agent-1",
  } as never)) as { content: Array<{ text: string }> };
  return JSON.parse(res.content[0]!.text);
}

beforeEach(() => {
  h.memberIds = DRAFT_SPACES.map((s) => s.id);
  h.memberThrows = false;
  h.memberCalls = [];
  h.workspaceRows = rows(true);
  h.profileRows = PROFILES;
  h.tablesRead = [];
});

describe("synap_find: a request reaches the space that declares it (DRAFT requests)", () => {
  it("the fixture covers English and French, a tie, a weak match and a request nobody takes", () => {
    expect(DRAFT_REQUESTS).toHaveLength(10);
    expect(new Set(DRAFT_REQUESTS.map((r) => r.locale))).toEqual(
      new Set(["en", "fr"])
    );
    expect(DRAFT_REQUESTS.some((r) => r.expect.kind === "tie")).toBe(true);
    expect(DRAFT_REQUESTS.some((r) => r.expect.kind === "none")).toBe(true);
    expect(
      DRAFT_REQUESTS.some(
        (r) => r.expect.kind === "space" && r.expect.match === "words"
      )
    ).toBe(true);
  });

  for (const r of DRAFT_REQUESTS) {
    it(`#${r.n} (${r.locale}) ${r.request}`, async () => {
      const out = await find({ intent: r.request });
      const matches = out.spaces.matches as Array<Record<string, any>>;
      if (r.expect.kind === "none") {
        expect(matches).toEqual([]);
        expect(out.spaces.tie).toBeUndefined();
        return;
      }
      if (r.expect.kind === "tie") {
        const ids = r.expect.names.map(idOf).sort();
        expect([...out.spaces.tie.workspaceIds].sort()).toEqual(ids);
        expect(out.spaces.tie.note).toMatch(/Do not pick one silently/);
        expect(
          matches
            .slice(0, 2)
            .map((m) => m.workspaceId)
            .sort()
        ).toEqual(ids);
        // Each tied space says WHICH declared request it matched.
        for (const m of matches.slice(0, 2)) {
          expect(m.intent).toMatchObject({ match: "phrase" });
        }
        return;
      }
      expect(matches[0]!.workspaceId).toBe(idOf(r.expect.name));
      expect(matches[0]!.intent.match).toBe(r.expect.match);
      // The WHY: the declared phrase, as its owner wrote it.
      const declared = DRAFT_SPACES.find(
        (s) => s.name === (r.expect as { name: string }).name
      )!.intents.map((i) => i.phrase);
      expect(declared).toContain(matches[0]!.intent.phrase);
      // One clear winner is not a tie.
      expect(out.spaces.tie).toBeUndefined();
    });
  }

  it("a declared request outranks a word that only appears in another space's name or purpose", async () => {
    // "brand" is in the Brand space's name, but the request is Content OS's.
    const out = await find({ intent: "write a LinkedIn post about the brand" });
    expect(out.spaces.matches[0].workspaceId).toBe(idOf("Content OS"));
    expect(
      out.spaces.matches.some(
        (m: { workspaceId: string }) => m.workspaceId === idOf("Brand")
      )
    ).toBe(true);
  });

  it("the lexical score of a space is not driven by glue words or by 'post' inside a kind name", async () => {
    const SENTENCE =
      "Rédige-moi un post LinkedIn sur la souveraineté des données";
    h.profileRows = [
      ...PROFILES,
      { workspaceId: idOf("Builder"), slug: "dogfood-postfix-probe" },
    ];
    const out = await find({ intent: SENTENCE });
    // Content OS leads on its declared intent.
    expect(out.spaces.matches[0].workspaceId).toBe(idOf("Content OS"));
    for (const m of out.spaces.matches as Array<{
      workspaceId: string;
      termCoverage: { hit: number; of: number };
      match: { terms: string[] };
    }>) {
      // The sentence is 5 terms (glue and the clitic dropped), for EVERY row.
      expect(m.termCoverage.of, idOf("Content OS")).toBe(5);
      for (const glue of ["un", "sur", "la", "des", "rédige-moi"])
        expect(m.match.terms, glue).not.toContain(glue);
    }
  });

  it("the French request does not need the English phrase (and vice versa)", async () => {
    h.workspaceRows = rows(true).map((w) => ({
      ...w,
      settings: {
        onboarding: {
          ...w.settings.onboarding,
          intents: DRAFT_SPACES.find((s) => s.id === w.id)!.intents.filter(
            (i) => i.locale === "fr"
          ),
        },
      },
    }));
    const fr = await find({
      intent: "Rédige-moi un post LinkedIn sur le lancement",
    });
    expect(fr.spaces.matches[0].workspaceId).toBe(idOf("Content OS"));
    expect(fr.spaces.matches[0].intent.locale).toBe("fr");
    // No translation: the English phrase is gone, so the same request in
    // English matches no declared phrase (a name or purpose word may still hit).
    const en = await find({ intent: "Plan the editorial calendar" });
    expect(
      (en.spaces.matches as Array<Record<string, unknown>>).every(
        (m) => m.intent === undefined
      )
    ).toBe(true);
  });

  it("with NO declared intents anywhere, no row carries an intent or a tie", async () => {
    h.workspaceRows = rows(false);
    const plain = await find({ intent: "store a brand asset logo" });
    expect(plain.spaces.matches[0].workspaceId).toBe(idOf("Brand"));
    for (const m of plain.spaces.matches) {
      expect(m.intent).toBeUndefined();
      expect(m.match.fields).not.toContain("intents");
    }
    expect(plain.spaces.tie).toBeUndefined();
  });

  it("a request no declared phrase matches falls back to the lexical ranking unchanged", async () => {
    const declared = await find({ intent: "contract engagement status" });
    h.workspaceRows = rows(false);
    const plain = await find({ intent: "contract engagement status" });
    // Non-vacuity: the lexical ranking did answer.
    expect(plain.spaces.matches.length).toBeGreaterThan(0);
    expect(declared.spaces).toEqual(plain.spaces);
  });

  it("a failed read is still spaces.error, never 'no space takes it'", async () => {
    h.memberThrows = true;
    const out = await find({ intent: "write a LinkedIn post" });
    expect(out.spaces).toEqual({ error: "workspace_members down" });
  });

  it("a declared one-word phrase never takes a request that merely contains it", async () => {
    h.workspaceRows = rows(true).map((w) =>
      w.id === idOf("Builder")
        ? {
            ...w,
            settings: {
              onboarding: {
                ...w.settings.onboarding,
                intents: [{ phrase: "post" }],
              },
            },
          }
        : w
    );
    const out = await find({ intent: "post a bug in the tracker" });
    for (const m of out.spaces.matches as Array<Record<string, any>>) {
      expect(m.intent).toBeUndefined();
    }
    // …and does not tie with a longer phrase in another space: that space wins.
    const win = await find({ intent: "write a LinkedIn post" });
    expect(win.spaces.matches[0].workspaceId).toBe(idOf("Content OS"));
    expect(win.spaces.tie).toBeUndefined();
  });

  it("'list my clients' does not reach a space that declares 'add a client'", async () => {
    h.workspaceRows = rows(true).map((w) =>
      w.id === idOf("CRM")
        ? {
            ...w,
            settings: {
              onboarding: {
                ...w.settings.onboarding,
                intents: [{ phrase: "add a client", locale: "en" }],
              },
            },
          }
        : w
    );
    const out = await find({ intent: "list my clients" });
    for (const m of out.spaces.matches as Array<Record<string, any>>) {
      expect(m.intent).toBeUndefined();
    }
    // The same space DOES take a request with two of its words.
    const ok = await find({ intent: "Please add a client for the launch" });
    expect(ok.spaces.matches[0].workspaceId).toBe(idOf("CRM"));
    expect(ok.spaces.matches[0].intent.match).toBe("phrase");
    // Two of its words in another order are a words match.
    const order = await find({ intent: "the client I want to add" });
    expect(order.spaces.matches[0].workspaceId).toBe(idOf("CRM"));
    expect(order.spaces.matches[0].intent.match).toBe("words");
  });

  it("a row that ranked on a declared request only shows the words as written and its own coverage", async () => {
    h.workspaceRows = rows(true).map((w) =>
      w.id === idOf("Finance")
        ? {
            ...w,
            settings: {
              onboarding: {
                ...w.settings.onboarding,
                intents: [{ phrase: "rédiger la newsletter hebdomadaire" }],
              },
            },
          }
        : w
    );
    const out = await find({ intent: "Rédige la newsletter hebdomadaire stp" });
    const top = out.spaces.matches[0];
    expect(top.workspaceId).toBe(idOf("Finance"));
    expect(top.match.fields).toEqual(["intents"]);
    expect(top.match.terms).toEqual(["rédige", "newsletter", "hebdomadaire"]);
    expect(top.termCoverage).toEqual({ hit: 3, of: 3 });
    expect(top.confidence).toBe(1);
    expect(top.intent.words).toEqual(top.match.terms);
  });

  it("the tie is read over every candidate and names only spaces that are returned", async () => {
    // Five spaces declare the same request, the caller asks for two rows.
    h.workspaceRows = rows(true).map((w, i) =>
      i < 5
        ? {
            ...w,
            settings: {
              onboarding: {
                ...w.settings.onboarding,
                intents: [{ phrase: "write our brand story" }],
              },
            },
          }
        : w
    );
    const out = await find({ intent: "Write our brand story", limit: 2 });
    expect(out.spaces.tie.workspaceIds).toHaveLength(5);
    const shown = (out.spaces.matches as Array<{ workspaceId: string }>).map(
      (m) => m.workspaceId
    );
    for (const id of out.spaces.tie.workspaceIds) expect(shown).toContain(id);
    expect(out.spaces.tie.note).toMatch(/all are listed in matches/);
  });

  it("the scoring text says a declared match's confidence is at least its coverage", async () => {
    const out = await find({ intent: "write our brand story", explain: true });
    expect(out.scoring.spaces.scale).toMatch(/best space score/);
    expect(out.scoring.spaces.scale).toMatch(/at least that match's coverage/);
  });
});

describe("synap_find: an empty catalogs list is refused", () => {
  it("names the way out and searches nothing; a named catalog still searches", async () => {
    const refused = await find({ intent: "deal", catalogs: [] });
    expect(refused.error).toMatch(/catalogs is an empty list/);
    expect(refused.error).toMatch(/omit `catalogs`/);
    expect(h.memberCalls).toEqual([]);
    expect(h.tablesRead).toEqual([]);

    const named = await find({ intent: "deal", catalogs: ["spaces"] });
    expect(named.error).toBeUndefined();
  });
});
