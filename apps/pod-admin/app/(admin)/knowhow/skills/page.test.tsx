/**
 * Know-how › Skills, RENDERED (react-dom/server) over a fake
 * `knowhow.overview`, in both languages: the three groups, each named by the
 * delivery meter's word; the cause chip; the "when" line and its absence; the
 * skip mark; Off folded; a failed read.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  me: undefined as unknown,
  failed: false,
  search: "",
  query: "",
}));

const skill = (id: string, name: string, over: Record<string, unknown>) => ({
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

const items = [
  skill("s1", "Brand voice", {
    delivery: "every-turn",
    everyTurnBecause: [{ kind: "space", workspaceId: "w1" }],
  }),
  skill("s2", "Read the repo first", {
    delivery: "every-turn",
    everyTurnBecause: [{ kind: "personality", slug: "dev", name: "Dev" }],
  }),
  skill("s3", "Prepare a release", {
    when: "When a version ships",
    description: "Checklist and rollback",
  }),
  skill("s4", "Import contacts", { noTrigger: true }),
  skill("s5", "Long one", { when: "Sometimes", skipped: "too-long" }),
  skill("s6", "Price grid", { delivery: "off" }),
];

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => "/knowhow/skills",
  useSearchParams: () => new URLSearchParams(h.search),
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
  const read = (data: () => unknown, failed = () => false) => ({
    useQuery: () => ({
      data: failed() ? undefined : data(),
      error: null,
      isLoading: false,
      isError: failed(),
      refetch: async () => {},
    }),
  });
  return {
    trpc: {
      users: { me: read(() => h.me) },
      workspaces: { list: read(() => [{ id: "w1", name: "Brand" }]) },
      knowhow: {
        overview: read(
          () => ({ items, unreadAgents: 0 }),
          () => h.failed
        ),
      },
    },
  };
});

import SkillsPage from "./page";
import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";

const draw = (locale: "en" | "fr") => {
  h.me = { locale };
  return renderToStaticMarkup(
    <ConsoleLocaleProvider>
      <SkillsPage />
    </ConsoleLocaleProvider>
  );
};

describe.each([
  ["en", "Every turn", "When it fits", "Off", "Too long to send"],
  [
    "fr",
    "À chaque tour",
    "Quand c’est utile",
    "Désactivée",
    "Trop longue pour être envoyée",
  ],
] as const)("Skills by delivery (%s)", (locale, every, fits, off, long) => {
  it("draws the three groups in order, each with the meter's word", () => {
    const html = draw(locale);
    const at = [every, fits, off].map((w) => html.indexOf(`aria-label="${w}"`));
    expect(at[0]).toBeGreaterThan(-1);
    expect(at[1]).toBeGreaterThan(at[0]!);
    expect(at[2]).toBeGreaterThan(at[1]!);
  });

  it("says why, when, and only the exceptions; Off is folded", () => {
    const html = draw(locale);
    // A member's chips: the space through its receiver, the personality
    // named with no door.
    expect(html).toContain('href="/open/workspace/w1"');
    expect(html).toContain("</svg>Dev</span>");
    expect(html).toContain("When a version ships");
    expect(html).toContain(long);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Price grid");
  });
});

describe("Skills: the no-“when” mark, the focus receiver, a failed read", () => {
  it("marks a skill with no “when”", () => {
    expect(draw("en")).toContain("No “when” yet");
    expect(draw("fr")).toContain("Pas encore de « quand »");
  });

  it("opens Off for a ?focus= on an off skill", () => {
    h.search = "focus=s6";
    expect(draw("en")).toContain("Price grid");
    h.search = "";
  });

  it("searches a skill's description beside its “when”", () => {
    h.query = "rollback";
    const html = draw("en");
    expect(html).toContain("Prepare a release");
    expect(html).not.toContain("Brand voice");
    h.query = "";
  });

  it("says a failed read, with no group over it", () => {
    h.failed = true;
    const html = draw("en");
    expect(html).toContain("load the skills.");
    expect(html).not.toContain('aria-label="Every turn"');
    h.failed = false;
  });
});
