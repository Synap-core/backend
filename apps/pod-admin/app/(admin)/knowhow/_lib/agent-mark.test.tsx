/**
 * Know-how draws an agent with THE agent mark (`AgentMark`, the one the
 * Agents list draws; polish rule 2: one object, one look). RENDERED
 * (react-dom/server; pod-admin's vitest runs in node) over a tRPC stub.
 *
 * Pinned: Reaches now draws a person's Synap AI (`synapAi`) as the AI tile
 * and any other agent with its own mark (its initials here), never a generic
 * robot glyph; it counts only the agents it reaches, says how once, and puts
 * the agents it does not reach now in a quiet group apart, each with why.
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

import { ReachesNow, reachRail } from "./object-parts";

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

  it("Reaches now counts only the agents it reaches; the others are apart, each with why", () => {
    h.answers.set("knowhow.reachesNow", {
      kind: "rule",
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
          name: "Muse",
          delivery: "turn",
          reaches: "always",
        },
        {
          agentUserId: "a3",
          name: "Capture agent",
          delivery: "turn",
          reaches: "always",
          skipped: "too-long",
        },
        {
          agentUserId: "a4",
          name: "Claude.ai",
          delivery: "connects",
          reaches: "always",
        },
      ],
    });
    const html = renderToStaticMarkup(<ReachesNow skillId="s1" />);
    expect(html).toContain("Reaches now · 2 agents");
    expect(html).toContain("Not reaching now");
    expect(html).toContain("Too long to send");
    expect(html).toContain("Not sent to this agent");
    // How it reaches them is said once, not on every row.
    expect(html.split("Every turn").length - 1).toBe(1);
  });
});

describe("a rule sent to agents that connect", () => {
  const sent = (id: string, over: Record<string, unknown> = {}) => ({
    agentUserId: id,
    name: id,
    delivery: "connects",
    reaches: "always",
    sentBy: "session-start",
    ...over,
  });
  const render = (agents: unknown[], kind = "rule") => {
    h.answers.set("knowhow.reachesNow", {
      kind,
      capped: false,
      unreadAgents: 0,
      agents,
    });
    return renderToStaticMarkup(<ReachesNow skillId="s1" />);
  };

  it("reaches them: said as sent at start, with the last send when known", () => {
    const html = render([
      sent("Claude Code", { lastSentAt: new Date().toISOString() }),
      sent("Codex"),
    ]);
    expect(html).toContain("Reaches now · 2 agents");
    expect(html).toContain("Sent when it starts work");
    expect(html.split("Last sent").length - 1).toBe(1);
    expect(html).not.toContain("Not sent to this agent");
    expect(html).not.toContain("Every turn");
  });

  it("says an edit that was not sent, instead of the last send", () => {
    const html = render([
      sent("Claude Code", {
        lastSentAt: "2026-01-01T00:00:00.000Z",
        editedSinceSent: true,
      }),
    ]);
    expect(html).toContain("Not sent since your edit");
    expect(html).not.toContain("Last sent");
  });

  it("a skill named at start says it is loaded on request", () => {
    const html = render(
      [
        sent("Claude Code", {
          sentBy: undefined,
          reaches: "when-it-fits",
          namedAtStart: true,
        }),
      ],
      "skill"
    );
    expect(html).toContain("Named at start, loaded on request");
  });
});

describe("reachRail", () => {
  const a = (id: string, over: Record<string, unknown> = {}) => ({
    agentUserId: id,
    name: id,
    delivery: "turn" as const,
    reaches: "always" as const,
    ...over,
  });
  it("a rule the pod does not send stays apart; a skill loads by name", () => {
    const agents = [a("x", { delivery: "connects" })];
    expect(reachRail("skill", agents).reached).toHaveLength(1);
    expect(reachRail("rule", agents).notReached).toEqual([
      { agent: agents[0], why: "notSent" },
    ]);
  });
  it("names the usual way once and marks only the rows that differ", () => {
    const r = reachRail("skill", [
      a("x", { reaches: "when-it-fits" }),
      a("y", { reaches: "when-it-fits" }),
      a("z"),
    ]);
    expect(r.usual).toBe("when-it-fits");
    expect(reachRail("skill", []).usual).toBeNull();
  });
});
