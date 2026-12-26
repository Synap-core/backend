/**
 * The agent's Knows tab draws Know-how's own rows (review fix 11: one object,
 * one look), RENDERED (react-dom/server) over a fake read: the same glyph, the
 * same Must chip, the same "Its skill is off" mark, the same words.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  reach: null as unknown,
  /** `personalities.forAgent`; null: not readable (NOT_FOUND). */
  forAgent: null as unknown,
  me: undefined as unknown,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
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
  const write = { useMutation: () => ({ isPending: false, error: null }) };
  return {
    trpc: {
      useUtils: () => ({}),
      workspaces: { list: read(() => []) },
      users: { me: read(() => h.me) },
      knowhow: { agentReach: read(() => h.reach) },
      personalities: {
        forAgent: {
          useQuery: () =>
            h.forAgent
              ? { data: h.forAgent, error: null, isLoading: false }
              : { error: { data: { code: "NOT_FOUND" } } },
        },
        list: read(() => undefined),
        setAgentDefault: write,
        addToAgent: write,
        removeFromAgent: write,
      },
    },
  };
});

import { MustChip, RuleIcon, SkillIcon } from "../../knowhow/knowhow-parts";
import { AgentKnowsTab, personalityHref } from "./agent-tabs";
import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";

const row = (over: Record<string, unknown>) => ({
  from: { kind: "pod" },
  fromPersonality: null,
  reaches: "always",
  ...over,
});

describe("the Knows tab's rows are Know-how's", () => {
  h.reach = {
    agent: { delivery: "turn" },
    unavailable: [],
    hiddenPersonal: 0,
    skills: [
      row({ id: "s1", kind: "skill", name: "House style" }),
      row({ id: "s2", kind: "skill", name: "Long one", skipped: "too-long" }),
    ],
    rules: [
      row({
        id: "r1",
        kind: "rule",
        name: "Never publish on Friday",
        strength: "must",
        blockedBy: "skill-off",
      }),
    ],
  };
  const html = renderToStaticMarkup(
    <AgentKnowsTab
      agentUserId="a"
      mayChangePersonalities={false}
      viewerId="v"
    />
  );
  // The glyph exactly as a Know-how row draws it (`ResourceRow`).
  const glyph = (Icon: typeof SkillIcon) =>
    renderToStaticMarkup(
      <Icon
        className="h-4 w-4 shrink-0 text-foreground/40"
        strokeWidth={2}
        aria-hidden
      />
    );

  it("draws each through the shared row, with its glyph", () => {
    for (const id of ["s1", "s2", "r1"])
      expect(html).toContain(`data-row-id="${id}"`);
    expect(html).toContain(glyph(SkillIcon));
    expect(html).toContain(glyph(RuleIcon));
  });

  it("marks Must, off and skipped as Know-how does", () => {
    expect(html).toContain(renderToStaticMarkup(<MustChip />));
    expect(html).toContain("Its skill is off");
    expect(html).toContain("Too long to send");
    expect(html).toContain("Everywhere · <span");
    expect(html).toContain('aria-label="Every turn"');
  });
});

describe("the personality a connected agent wears", () => {
  const worn = { slug: "reviewer", name: "Reviewer" };
  /** The tab as one agent's reads draw it, in the console's language. */
  const draw = (
    delivery: "turn" | "connects",
    def: typeof worn | null,
    locale: "en" | "fr" = "en",
    personalityTooLong?: true
  ): string => {
    h.me = { locale };
    h.reach = {
      agent: { delivery },
      personalityTooLong,
      unavailable: [],
      hiddenPersonal: 0,
      skills: [],
      rules: [],
    };
    h.forAgent = {
      defaultSlug: def?.slug ?? null,
      default: def,
      available: [],
    };
    return renderToStaticMarkup(
      <ConsoleLocaleProvider>
        <AgentKnowsTab
          agentUserId="a"
          mayChangePersonalities={false}
          viewerId="v"
        />
      </ConsoleLocaleProvider>
    );
  };
  const line = (html: string) =>
    /data-default-line="">([^<]*)</.exec(html)?.[1] ?? null;

  it("names it and says when it is sent, in both languages", () => {
    const en = draw("connects", worn);
    expect(en).toContain(`href="${personalityHref("reviewer")}"`);
    expect(en).toContain("Reviewer");
    expect(line(en)).toBe("Sent when it starts work");
    expect(line(draw("connects", worn, "fr"))).toBe(
      "Envoyée quand il commence à travailler"
    );
  });

  it("says its words are too long to send, never that they are sent", () => {
    const en = draw("connects", worn, "en", true);
    expect(line(en)).toBe("Too long to send");
    expect(en).not.toContain("Sent when it starts work</span>");
    expect(line(draw("connects", worn, "fr", true))).toBe(
      "Trop longue pour être envoyée"
    );
  });

  it("says nothing about sending when it has none", () => {
    for (const locale of ["en", "fr"] as const)
      expect(line(draw("connects", null, locale))).toBeNull();
  });

  it("an agent the pod runs keeps its own line", () => {
    expect(line(draw("turn", worn))).toBe(
      "Used when a playbook step asks for it"
    );
  });
});
