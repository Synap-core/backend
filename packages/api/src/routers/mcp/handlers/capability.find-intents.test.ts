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

const { capabilityHandlers } = await import("./capability.js");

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

  it("with NO declared intents anywhere, the order and numbers are today's, byte for byte", async () => {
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
});
