/**
 * The personalities grid, RENDERED (react-dom/server) over fake reads: a dot
 * for the default, a ring for "can also be", each said in words in both
 * languages; only the reader's own agents carry a menu; "Never changes
 * access" once.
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
  const usedBy = () =>
    h.usageFails
      ? { ...ok(undefined), isError: true }
      : ok({
          agents: [
            { agentUserId: "claude", isDefault: true },
            { agentUserId: "muse", isDefault: false },
          ],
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
        ]),
        roster: read(() => ({ agents: [] })),
      },
      personalities: {
        list: read(() => ({
          personalities: [
            {
              id: "p1",
              slug: "dev",
              name: "Dev",
              skills: [],
              scope: "pod",
              archived: false,
            },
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

/** One grid cell's markup, by what a screen reader hears. */
const cell = (html: string, label: string) =>
  new RegExp(`<td[^>]*aria-label="${label}"[^>]*>(.*?)</td>`).exec(html)?.[1] ??
  null;

describe("the personalities grid", () => {
  it.each([
    ["en", "Dev, Claude Code: Default", "Dev, Muse: Can also be"],
    ["fr", "Dev, Claude Code : Par défaut", "Dev, Muse : Peut aussi être"],
  ] as const)(
    "says the dot and the ring in words (%s)",
    (locale, own, other) => {
      const html = draw(locale);
      expect(cell(html, own)).toContain('data-hold="default"');
      expect(cell(html, own)).toContain("bg-foreground");
      expect(cell(html, other)).toContain('data-hold="also"');
      expect(cell(html, other)).toContain("ring-2");
    }
  );

  it("offers a menu on the reader's own agent only, theirs first", () => {
    const html = draw("en");
    expect(cell(html, "Dev, Claude Code: Default")).toContain("<button");
    expect(cell(html, "Dev, Muse: Can also be")).not.toContain("<button");
    expect(html.indexOf("/agents/claude")).toBeLessThan(
      html.indexOf("/agents/muse")
    );
  });

  it("says it never changes access once, and whose default it is on a card", () => {
    const html = draw("en");
    expect(html.match(/Never changes access/g)).toHaveLength(1);
    expect(html).not.toContain("Never a change of access");
    expect(html).toContain("Default for Claude Code");
    expect(draw("fr")).toContain("Par défaut pour Claude Code");
  });

  it("draws nothing for unread holders, and says so", () => {
    const html = draw("en", true);
    expect(html).not.toContain("data-hold");
    expect(html).not.toContain("Claude Code: None");
    expect(html).toContain("Couldn’t read who uses it.");
  });
});
