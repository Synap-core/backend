/**
 * The agent's Knows tab draws Know-how's own rows (review fix 11: one object,
 * one look), RENDERED (react-dom/server) over a fake read: the same glyph, the
 * same Must chip, the same "Its skill is off" mark, the same words.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ reach: null as unknown }));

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
      knowhow: { agentReach: read(() => h.reach) },
      personalities: {
        forAgent: {
          useQuery: () => ({ error: { data: { code: "NOT_FOUND" } } }),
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
import { AgentKnowsTab } from "./agent-tabs";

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
    expect(html).toContain("Everywhere · Every turn");
  });
});
