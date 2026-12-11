/**
 * Know-how draws an agent with THE agent mark (`AgentMark`, the one the
 * Agents list draws; polish rule 2: one object, one look). RENDERED
 * (react-dom/server; pod-admin's vitest runs in node) over a tRPC stub.
 *
 * Pinned: Reaches now draws a person's Synap AI (`synapAi`) as the AI tile
 * and any other agent with its own mark (its initials here), never a generic
 * robot glyph.
 * NOT covered: the personality page's "Agents that hold it" rows draw the
 * same mark from `personalities.usedBy` (`synapAi` pinned on the api side,
 * agent-personalities.pglite.test.ts).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ answers: new Map<string, unknown>() }));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery") {
          return () => {
            const data = h.answers.get(path);
            return {
              data,
              isLoading: false,
              isSuccess: data !== undefined,
              isError: false,
              error: null,
              refetch: () => undefined,
            };
          };
        }
        if (key === "useMutation") {
          return () => ({ mutate: vi.fn(), isPending: false });
        }
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => "/knowhow/skills/x",
  useSearchParams: () => new URLSearchParams(),
}));

import { ReachesNow } from "./object-parts";

describe("Know-how draws an agent with the one agent mark", () => {
  it("Reaches now: a person's Synap AI is the AI tile, another agent its own mark", () => {
    h.answers.set("knowhow.reachesNow", {
      kind: "skill",
      capped: false,
      unreadAgents: 0,
      agents: [
        {
          agentUserId: "a1",
          name: "Synap AI",
          synapAi: true,
          delivery: "turn",
          reaches: "always",
        },
        {
          agentUserId: "a2",
          name: "Release Bot",
          delivery: "connects",
          reaches: "when-it-fits",
        },
      ],
    });
    const html = renderToStaticMarkup(<ReachesNow skillId="s1" />);
    expect(html.match(/data-agent-mark="ai"/g)).toHaveLength(1);
    expect(html).toMatch(/data-agent-mark="(initials|service)"/);
    expect(html).toContain("Release Bot");
  });
});
