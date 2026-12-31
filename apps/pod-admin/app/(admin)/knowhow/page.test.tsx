/**
 * Know-how's home, RENDERED (react-dom/server) over a fake `knowhow.overview`,
 * in both languages: the three lanes in delivery order, each with its meter
 * word; the Exceptions lane's verdicts, each a door to Exceptions filtered; the
 * personalities and whose default each is; "Needs a look" only when something
 * does; the agents reach is counted for, with both numbers; a failed read.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  me: undefined as unknown,
  failed: false,
  ended: false,
  capped: false,
}));

const item = (id: string, name: string, over: Record<string, unknown>) => ({
  id,
  kind: "skill",
  name,
  slug: null,
  when: null,
  appliesIn: { kind: "everywhere" },
  delivery: "when-it-fits",
  everyTurnBecause: [],
  ...over,
});

const items = () => [
  item("s1", "Brand voice", { delivery: "every-turn" }),
  item("s2", "Prepare a release", { when: "When a version ships" }),
  item("r1", "Never push to main", {
    kind: "rule",
    delivery: "every-turn",
    appliesIn: { kind: "space", workspaceId: "w1" },
    ...(h.ended ? { expiresAt: "2020-01-01T00:00:00.000Z" } : {}),
  }),
];

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
}));
vi.mock("./_lib/new-menu", () => ({ KnowhowNewButton: () => null }));
vi.mock("../../../lib/trpc", () => {
  const answer = (data: unknown, failed = false) => ({
    data: failed ? undefined : data,
    error: null,
    isLoading: false,
    isError: failed,
    refetch: async () => {},
  });
  const read = (data: () => unknown, failed = () => false) => ({
    useQuery: () => answer(data(), failed()),
  });
  const usedBy = () =>
    answer({
      agents: [
        { agentUserId: "a1", name: "Muse", isDefault: true },
        { agentUserId: "a2", name: "Hermes", isDefault: false },
      ],
    });
  return {
    trpc: {
      users: { me: read(() => h.me) },
      workspaces: { list: read(() => [{ id: "w1", name: "Builder" }]) },
      knowhow: {
        overview: read(
          () => ({
            items: items(),
            lenses: [{ workspaceId: "w1", roomUsed: 0.92 }],
            exceptions: {
              total: 6,
              byVerdict: { auto: 4, propose: 0, deny: 2 },
            },
            agents: [{ agentUserId: "a1", name: "Muse", runs: "turn" }],
            agentsTotal: h.capped ? 64 : 1,
            unreadAgents: 0,
            capped: h.capped,
          }),
          () => h.failed
        ),
      },
      personalities: {
        list: read(() => ({
          personalities: [{ id: "p1", slug: "dev", name: "Dev" }],
        })),
      },
      useQueries: (make: (q: unknown) => unknown[]) =>
        make({ personalities: { usedBy } }),
    },
  };
});

import KnowhowHomePage from "./page";
import { ConsoleLocaleProvider } from "../../../lib/i18n/locale-provider";

const draw = (locale: "en" | "fr") => {
  h.me = { locale };
  return renderToStaticMarkup(
    <ConsoleLocaleProvider>
      <KnowhowHomePage />
    </ConsoleLocaleProvider>
  );
};

describe.each([
  [
    "en",
    "When it fits",
    "Every turn",
    "Enforced",
    "Needs a look",
    "Who takes which",
    "Default for Muse",
  ],
  [
    "fr",
    "Quand c’est utile",
    "À chaque tour",
    "Imposée",
    "À regarder",
    "Qui prend laquelle",
    "Par défaut pour Muse",
  ],
] as const)(
  "Know-how home (%s)",
  (locale, fits, every, enforced, look, who, wears) => {
    it("draws Skills, Rules, Exceptions in that order, with the meter's words", () => {
      const html = draw(locale);
      const at = [
        html.indexOf(`aria-label="${fits}"`),
        html.indexOf("/knowhow/rules"),
        html.indexOf(`aria-label="${enforced}"`),
      ];
      expect(at[0]).toBeGreaterThan(-1);
      expect(at[1]).toBeGreaterThan(at[0]!);
      expect(at[2]).toBeGreaterThan(at[1]!);
      expect(html).toContain(`aria-label="${every}"`);
      expect(html).toContain('href="/approvals"');
      expect(html).toContain("Builder");
      expect(html).toContain('role="meter"');
    });

    it("shows whose default each personality is, and the grid's door", () => {
      const html = draw(locale);
      expect(html).toContain(who);
      expect(html).toContain('href="/knowhow/personalities"');
      // Only the agents it is the default of.
      expect(html).toContain(`aria-label="${wears}"`);
      expect(html).not.toContain("Hermes");
    });

    it("says Needs a look only when something does", () => {
      expect(draw(locale)).not.toContain(look);
      h.ended = true;
      expect(draw(locale)).toContain(look);
      h.ended = false;
    });
  }
);

describe.each([
  ["en", "Never", "Goes ahead", "Asks first", "for 1 of your 64 agents"],
  [
    "fr",
    "Jamais",
    "Agit sans demander",
    "Demande d’abord",
    "sur 1 de vos 64 agents",
  ],
] as const)(
  "Know-how home's Exceptions lane (%s)",
  (locale, never, ahead, asks, cappedWords) => {
    it("draws each verdict with an exception, strongest first, in Exceptions' words", () => {
      const html = draw(locale);
      // A row's title is its verdict's word alone.
      const at = (word: string) => html.indexOf(`>${word}</span>`);
      expect(at(never)).toBeGreaterThan(-1);
      expect(at(ahead)).toBeGreaterThan(at(never));
      // No exception asks first: no row for it.
      expect(at(asks)).toBe(-1);
    });

    it("says how many agents reach is counted for, only when capped", () => {
      expect(draw(locale)).not.toContain(cappedWords);
      h.capped = true;
      expect(draw(locale)).toContain(cappedWords);
      h.capped = false;
    });
  }
);

describe("Know-how home, a failed read", () => {
  it("says it once, with no lane and no count over it", () => {
    h.failed = true;
    const html = draw("en");
    expect(html).toContain("load Know-how.");
    expect(html).not.toContain('aria-label="Enforced"');
    expect(html).not.toContain("Needs a look");
    h.failed = false;
  });
});
