/**
 * Being done now, RENDERED (react-dom/server): the session page's run line
 * and the agent page's live runs, against a tRPC stub.
 *
 * Rules out: the live run without its agent and computer as doors; an ended
 * run's verdict and exit code at rest (they sit one rung down); a session
 * nobody runs with no act, with two filled acts, or with an act to a member;
 * a failed read drawn as "nothing"; an agent page listing another agent's
 * run or every run at once.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  failing: new Set<string>(),
  mutations: new Set<string>(),
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery") {
          return () => {
            const failed = h.failing.has(path);
            const data = failed ? undefined : h.answers.get(path);
            return {
              data,
              isLoading: false,
              isSuccess: data !== undefined,
              isError: failed,
              error: failed ? new Error("down") : null,
              refetch: () => undefined,
            };
          };
        }
        if (key === "useMutation") {
          return () => {
            h.mutations.add(path);
            return { mutate: vi.fn(), isPending: false };
          };
        }
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
}));

import { SessionRunSection } from "./session-run";
import { AgentLiveRuns } from "./agent-live-runs";

const SESSION = "5e551011-0000-4000-8000-000000000001";
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "a0000000-0000-4000-8000-00000000000b";
const PC = "c0000000-0000-4000-8000-000000000001";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const holder = (over: Record<string, unknown>) => ({
  status: "ok" as const,
  holder: {
    waitKind: "agent_work",
    since: "2026-12-09T09:00:00.000Z",
    agent: {
      agentUserId: A,
      name: "Claude",
      displayName: "Claude Code on devbox",
      computer: { agentUserId: PC, name: "devbox" },
    },
    runner: {
      live: true,
      state: "busy",
      stateSince: "2026-12-09T09:30:00.000Z",
      lastSeenAt: "2026-12-09T09:31:00.000Z",
      exitCode: null,
      verdict: null,
    },
    ...over,
  },
});

const render = (props: {
  holder: Parameters<typeof SessionRunSection>[0]["holder"];
  owner?: boolean;
  work?: "code" | "work-folder";
}) =>
  renderToStaticMarkup(
    <SessionRunSection
      sessionId={SESSION}
      work={props.work ?? "code"}
      holder={props.holder}
      owner={props.owner ?? true}
      onRetry={() => undefined}
    />
  );

/** Filled buttons: HeroUI's solid primary. */
const filled = (html: string) =>
  (html.match(/<button[^>]*bg-primary[^>]*>/g) ?? []).length;

describe("SessionRunSection", () => {
  it("live: one line, its word, the agent and the computer each a door", () => {
    const html = render({ holder: holder({}) });
    const page = text(html);
    expect(page).toContain("Being done now");
    expect(page).toContain("Working");
    expect(page).toContain("Claude on devbox");
    expect(html).toContain(`href="/open/agent/${A}"`);
    expect(html).toContain(`/${PC}"`);
    expect(page).toMatch(/since /);
    expect(filled(html)).toBe(0);
  });

  it("ended: one quiet line; verdict and exit code one rung down", () => {
    const html = render({
      holder: holder({
        waitKind: "agent_stopped",
        runner: {
          live: false,
          state: "ended",
          stateSince: "2026-12-09T10:00:00.000Z",
          lastSeenAt: "2026-12-09T10:00:00.000Z",
          exitCode: "SIGTERM",
          verdict: "failed",
        },
      }),
    });
    expect(html).toMatch(/^<details/);
    expect(html).not.toMatch(/<details[^>]*open/);
    const summary = html.slice(0, html.indexOf("</summary>"));
    expect(text(summary)).toContain("Its last run ended");
    expect(text(summary)).not.toContain("SIGTERM");
    const page = text(html);
    expect(page).toContain("Verdict: Failed");
    expect(page).toContain("Exit code: SIGTERM");
  });

  it("nobody runs it, wake fixable: ONE filled act, its computer; the hand-off beside it", () => {
    h.answers.set("agentUsers.roster", {
      agents: [
        {
          agentUserId: A,
          name: "Claude",
          canTakeYourWork: true,
          paused: false,
          live: false,
          computer: { agentUserId: PC, name: "devbox" },
          wake: { state: "cant_wake", why: "computer_offline", how: null },
          allowedWork: ["code", "work-folder"],
        },
        {
          agentUserId: B,
          name: "Codex",
          canTakeYourWork: true,
          paused: false,
          live: true,
          computer: { agentUserId: PC, name: "devbox" },
          wake: { state: "awake", why: null, how: null },
          allowedWork: ["code", "work-folder"],
        },
      ],
      computers: [],
    });
    const html = render({
      holder: holder({ waitKind: "agent_not_running", runner: null }),
    });
    const page = text(html);
    expect(page).toContain("Agent not running");
    expect(page).toContain("Open its computer");
    expect(page).toContain("Hand to another agent");
    expect(
      filled(html) + (html.match(/<a[^>]*bg-primary[^>]*>/g) ?? []).length
    ).toBe(1);
    expect(h.mutations).toContain("focusSessions.attachAgent");
  });

  it("nobody runs it, no fix known: the hand-off is the one filled act", () => {
    h.answers.set("agentUsers.roster", {
      agents: [
        {
          agentUserId: B,
          name: "Codex",
          canTakeYourWork: true,
          paused: false,
          live: true,
          computer: null,
          wake: { state: "awake", why: null, how: null },
          allowedWork: ["code", "work-folder"],
        },
      ],
      computers: [],
    });
    const html = render({
      holder: holder({ waitKind: "agent_not_running", runner: null }),
    });
    expect(text(html)).not.toContain("Open its computer");
    expect(filled(html)).toBe(1);
    expect(text(html)).toContain("Hand to another agent");
  });

  it("no agent takes this session's work: no hand-off is offered, never one the pod refuses", () => {
    h.answers.set("agentUsers.roster", {
      agents: [
        {
          agentUserId: B,
          name: "Codex",
          canTakeYourWork: true,
          paused: false,
          live: true,
          computer: null,
          wake: { state: "awake", why: null, how: null },
          allowedWork: ["code"],
        },
      ],
      computers: [],
    });
    const html = render({
      holder: holder({ waitKind: "agent_not_running", runner: null }),
      work: "work-folder",
    });
    expect(text(html)).toContain("Agent not running");
    expect(text(html)).not.toContain("Hand to another agent");
    expect(html).not.toContain("<button");
  });

  it("a member reads the state and is offered nothing", () => {
    const html = render({
      holder: holder({ waitKind: "agent_not_running", runner: null }),
      owner: false,
    });
    expect(text(html)).toContain("Agent not running");
    expect(html).not.toContain("<button");
  });

  it("a failed roster read says so, never an empty act list", () => {
    h.failing.add("agentUsers.roster");
    const html = render({
      holder: holder({ waitKind: "agent_not_running", runner: null }),
    });
    expect(text(html)).toContain("Who else could take it couldn’t be read.");
    h.failing.delete("agentUsers.roster");
  });

  it("a failed holder read says so; no agent omits the section", () => {
    expect(
      text(render({ holder: { status: "unavailable", reason: "x" } }))
    ).toContain("Who runs it couldn’t be read.");
    expect(render({ holder: holder({ agent: null }) })).toBe("");
  });
});

describe("AgentLiveRuns", () => {
  const live = (n: number, agentUserId = A) => ({
    id: `5e551011-0000-4000-8000-00000000010${n}`,
    title: `Run ${n}`,
    holder: holder({
      agent: {
        agentUserId,
        name: "x",
        displayName: "x",
        computer: null,
      },
    }),
  });

  it("this agent's live runs, 3 then Show all, each a door to its session", () => {
    h.answers.set("focusSessions.list", [
      live(1),
      live(2, B),
      live(3),
      live(4),
      live(5),
    ]);
    const html = renderToStaticMarkup(<AgentLiveRuns agentId={A} />);
    const page = text(html);
    expect(page).toContain("Being done now");
    expect(page).toContain("Run 1");
    expect(page).toContain("Run 4");
    expect(page).not.toContain("Run 5");
    expect(page).not.toContain("Run 2");
    expect(page).toContain("Show all 4 sessions");
  });

  it("nothing running omits the section; a failed read says so", () => {
    h.answers.set("focusSessions.list", [live(2, B)]);
    expect(renderToStaticMarkup(<AgentLiveRuns agentId={A} />)).toBe("");
    h.failing.add("focusSessions.list");
    expect(text(renderToStaticMarkup(<AgentLiveRuns agentId={A} />))).toContain(
      "What it is doing couldn’t be read."
    );
    h.failing.delete("focusSessions.list");
  });
});
