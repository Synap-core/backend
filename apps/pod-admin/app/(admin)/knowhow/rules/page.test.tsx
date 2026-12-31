/**
 * Know-how › Rules, RENDERED (react-dom/server) over a fake
 * `knowhow.overview`, in both languages: the groups by where, each budget bar
 * and its words, the "Needs a look" strip and its absence when all is well,
 * and the one quiet line when something could not be read.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  me: undefined as unknown,
  items: [] as unknown[],
  unread: 0,
  capped: false,
  query: "",
}));

const rule = (
  id: string,
  name: string,
  over: Record<string, unknown> = {}
) => ({
  id,
  kind: "rule",
  name,
  slug: null,
  description: null,
  when: null,
  appliesIn: { kind: "everywhere" },
  delivery: "every-turn",
  everyTurnBecause: [],
  strength: "guidance",
  ...over,
});

const inSpace = { kind: "space", workspaceId: "w1" };

const healthy = [
  rule("r1", "Answer in French."),
  rule("r2", "No emoji in public.", { appliesIn: inSpace }),
  rule("r3", "Keep summaries short.", {
    appliesIn: { kind: "person", userId: "u" },
    description: "brevity",
  }),
];

const troubled = [
  ...healthy,
  rule("e", "Offer the discount.", {
    delivery: "ended",
    expiresAt: "2020-01-01T00:00:00.000Z",
  }),
  rule("s", "Quote from the grid.", {
    blockedBy: "skill-off",
    factSkillId: "k1",
  }),
  rule("l", "A very long one.", { skipped: "too-long" }),
  rule("a", "Chase late invoices.", { automationFailing: true }),
  rule("o", "Switched off.", { delivery: "off" }),
];

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => "/knowhow/rules",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../_lib/new-menu", () => ({ KnowhowNewButton: () => null }));
vi.mock("../../components/list-search-box", () => ({
  useDebouncedQuery: () => ({
    input: h.query,
    query: h.query,
    setInput() {},
  }),
  ListSearch: () => null,
}));
vi.mock("../../../../lib/trpc", () => {
  const read = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      error: null,
      isLoading: false,
      isError: false,
      refetch: async () => {},
    }),
  });
  return {
    trpc: {
      users: { me: read(() => h.me) },
      workspaces: { list: read(() => [{ id: "w1", name: "Brand" }]) },
      skills: { listRules: read(() => ({ rules: [] })) },
      knowhow: {
        overview: read(() => ({
          items: h.items,
          lenses: [
            { workspaceId: null, roomUsed: 0.4 },
            { workspaceId: "w1", roomUsed: 0.92 },
          ],
          agents: [{ agentUserId: "a1", name: "Muse", runs: "turn" }],
          agentsTotal: h.capped ? 64 : 1,
          unreadAgents: h.unread,
          capped: h.capped,
        })),
      },
    },
  };
});

import RulesPage from "./page";
import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";

const draw = (locale: "en" | "fr", items: unknown[]) => {
  h.me = { locale };
  h.items = items;
  return renderToStaticMarkup(
    <ConsoleLocaleProvider>
      <RulesPage />
    </ConsoleLocaleProvider>
  );
};

describe.each([
  [
    "en",
    ["Everywhere", "Brand", "Only me"],
    "Sent every turn",
    "Almost full",
    "Needs a look",
  ],
  [
    "fr",
    ["Partout", "Brand", "Moi seul"],
    "Envoyé à chaque tour",
    "Presque plein",
    "À regarder",
  ],
] as const)("Rules by where (%s)", (locale, groups, room, full, look) => {
  it("draws the groups in order, each with its own room, no strip", () => {
    const html = draw(locale, healthy);
    const at = groups.map((g) => html.indexOf(`>${g}</span>`));
    expect(at[0]).toBeGreaterThan(-1);
    expect(at[1]).toBeGreaterThan(at[0]!);
    expect(at[2]).toBeGreaterThan(at[1]!);
    // Only Brand is almost full: Everywhere (40%) says nothing.
    expect(html.split('role="meter"').length - 1).toBe(1);
    expect(html).toContain(`aria-label="${room}"`);
    expect(html).not.toContain('aria-valuenow="40"');
    expect(html).toContain('aria-valuenow="92"');
    // It is coloured and says so.
    expect(html.split(full).length - 1).toBe(1);
    expect(html.split("bg-status-stale").length - 1).toBe(1);
    expect(html).not.toContain(look);
  });

  it("draws the strip only when something needs the person", () => {
    expect(draw(locale, troubled)).toContain(look);
  });
});

describe("Rules: the strip's actions, the search, what was not read", () => {
  it("one action each: renew, read and turn on, open", () => {
    const html = draw("en", troubled);
    const strip = html.slice(
      html.indexOf("Needs a look"),
      html.indexOf("data-row-id=")
    );
    expect(strip).toContain("Offer the discount.");
    expect(strip).toContain("Its skill is off");
    expect(strip).toContain("Too long to send");
    expect(strip).toContain("Its automation is failing");
    // Off on purpose: not asked about.
    expect(strip).not.toContain("Switched off.");
    // A member renews and turns on nothing: every action opens the rule.
    expect(strip).not.toContain("Renew");
    expect(strip).toContain('href="/open/skill/e"');
  });

  it("lists a skill the turns leave out, with a door to it", () => {
    const skill = rule("k9", "A long skill.", {
      kind: "skill",
      skipped: "too-long",
    });
    const html = draw("en", [...healthy, skill]);
    expect(html).toContain("Needs a look");
    expect(html).toContain("A long skill.");
    expect(html).toContain('href="/open/skill/k9"');
  });

  it("searches a rule's description", () => {
    h.query = "brevity";
    const html = draw("en", healthy);
    expect(html).toContain("Keep summaries short.");
    expect(html).not.toContain("Answer in French.");
    h.query = "";
  });

  it("says once what could not be read, and nothing when all was", () => {
    expect(draw("en", healthy)).not.toContain("couldn’t be read");
    h.unread = 2;
    h.capped = true;
    const html = draw("en", healthy);
    expect(html).toContain("2 agents couldn’t be read");
    expect(html).toContain(
      "Who each skill and rule reaches is counted for 1 of your 64 agents."
    );
    h.unread = 0;
    h.capped = false;
  });
});
