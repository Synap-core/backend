/**
 * Who wears each personality (decision c4e710b9), RENDERED
 * (react-dom/server) over fake reads: one row per personality listing only
 * the agents that wear it, a dot for the default and a ring for "can also
 * be", said in words in both languages; namesakes told apart; only the
 * reader's own agents carry a remove control; "Never changes access" once.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  locale: "en",
  usageFails: false,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
}));
vi.mock("../../../../lib/trpc", () => {
  const ok = (data: unknown) => ({
    data,
    error: null,
    isLoading: false,
    isError: false,
    refetch: async () => {},
  });
  const read = (data: () => unknown) => ({ useQuery: () => ok(data()) });
  const write = { useMutation: () => ({ isPending: false, error: null }) };
  const wearer = (agentUserId: string, name: string, isDefault: boolean) => ({
    agentUserId,
    name,
    isDefault,
  });
  const usedBy = ({ slug }: { slug: string }) =>
    h.usageFails
      ? { ...ok(undefined), isError: true }
      : ok({
          agents:
            slug === "dev"
              ? [
                  wearer("muse", "Muse", false),
                  wearer("claude", "Claude Code", true),
                  wearer("codex-1", "Codex", false),
                  wearer("codex-2", "Codex", false),
                ]
              : [],
        });
  const personality = (id: string, slug: string, name: string) => ({
    id,
    slug,
    name,
    skills: [],
    scope: "pod",
    archived: false,
  });
  return {
    trpc: {
      useUtils: () => ({}),
      useQueries: (make: (q: unknown) => unknown[]) =>
        make({
          personalities: { usedBy },
          skills: { list: () => ok({ skills: [] }) },
        }),
      users: { me: read(() => ({ id: "me", locale: h.locale })) },
      workspaces: {
        listPodMembers: read(() => [{ id: "lee", name: "Lee" }]),
      },
      agentUsers: {
        list: read(() => [
          { id: "muse", name: "Muse", createdByUserId: "lee" },
          { id: "claude", name: "Claude Code", createdByUserId: "me" },
          { id: "idle", name: "Idle Agent", createdByUserId: "me" },
          {
            id: "codex-1",
            name: "Codex",
            createdByUserId: "me",
            hostComputer: { id: "c1", name: "Studio" },
          },
          {
            id: "codex-2",
            name: "Codex",
            createdByUserId: "me",
            hostComputer: { id: "c2", name: "Laptop" },
          },
        ]),
        roster: read(() => ({ agents: [] })),
      },
      personalities: {
        list: read(() => ({
          personalities: [
            personality("p1", "dev", "Dev"),
            personality("p2", "cto", "CTO"),
          ],
        })),
        setAgentDefault: write,
        addToAgent: write,
        removeFromAgent: write,
      },
    },
  };
});

import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";
import PersonalitiesPage from "./page";

function draw(locale: "en" | "fr", usageFails = false): string {
  h.locale = locale;
  h.usageFails = usageFails;
  return renderToStaticMarkup(
    <ConsoleLocaleProvider>
      <PersonalitiesPage />
    </ConsoleLocaleProvider>
  );
}

/** One group of a row's wearers ("default" / "also"), up to the next. */
const group = (html: string, wears: "default" | "also") => {
  const at = html.indexOf(`data-wears="${wears}"`);
  if (at < 0) return null;
  const next = html.indexOf("data-wears=", at + 1);
  return html.slice(at, next < 0 ? undefined : next);
};

describe("who wears each personality", () => {
  it("never draws an agent that wears nothing, nor an agent grid", () => {
    const html = draw("en");
    expect(html).not.toContain("Idle Agent");
    expect(html).not.toContain('role="grid"');
  });

  it.each([
    ["en", "Default", "Can also be"],
    ["fr", "Par défaut", "Peut aussi être"],
  ] as const)(
    "groups the default apart from 'can also be', each said (%s)",
    (locale, dflt, also) => {
      const html = draw(locale);
      const defaults = group(html, "default")!;
      const others = group(html, "also")!;
      expect(defaults).toContain(`aria-label="${dflt}"`);
      expect(defaults).toContain('data-hold="default"');
      expect(defaults).toContain("Claude Code");
      expect(defaults).not.toContain("Muse");
      expect(others).toContain(`aria-label="${also}"`);
      expect(others).toContain('data-hold="also"');
      expect(others).toContain("Muse");
      expect(others).not.toContain("Claude Code");
    }
  );

  it("tells two agents of one name apart by their computer", () => {
    const html = draw("en");
    expect(html).toContain("Codex · Studio");
    expect(html).toContain("Codex · Laptop");
    expect(html).not.toContain("Claude Code ·");
  });

  it("offers remove and Add on the reader's own agents only, theirs first", () => {
    const html = draw("en");
    expect(html).toContain('aria-label="Remove Claude Code from Dev"');
    expect(html).not.toContain("Remove Muse");
    expect(html).toContain('aria-label="Add an agent to Dev"');
    const also = group(html, "also")!;
    expect(also.indexOf("/agents/codex-1")).toBeLessThan(
      also.indexOf("/agents/muse")
    );
  });

  it("says a personality nobody wears in one quiet line, and never changes access once", () => {
    const html = draw("en");
    expect(html.match(/No agent yet/g)).toHaveLength(1);
    expect(html.match(/Never changes access/g)).toHaveLength(1);
    expect(draw("fr")).toContain("Aucun agent pour l’instant");
  });

  it("draws nothing for unread wearers, never 'no agent', and says so", () => {
    const html = draw("en", true);
    expect(html).not.toContain("data-hold");
    expect(html).not.toContain("No agent yet");
    expect(html).not.toContain("Add an agent to");
    expect(html).toContain("Couldn’t read who uses it.");
  });
});
