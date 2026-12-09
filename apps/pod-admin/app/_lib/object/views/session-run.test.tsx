/**
 * Who runs it, RENDERED (react-dom/server): the session page's run line and
 * the agent page's live runs, against a tRPC stub.
 *
 * Rules out: the live run without its agent and computer as doors; a handed
 * session that vanishes while its agent starts; an ended run whose verdict is
 * a sentence (the verdict is the mark; the exit code sits one rung down, and
 * no "ended" with no time); a session nobody runs with no act, two filled
 * acts, an act to a member, a dead end when no agent takes the work, or a
 * hand-off offered to an agent the pod would refuse; a failed read drawn as
 * "nothing"; an agent page listing another agent's run or every run at once.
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

import { SessionRunSection, runLineRefetchMs } from "./session-run";
import { AgentLiveRuns } from "./agent-live-runs";
import { sessionRunView } from "../agent-runs";

const SESSION = "5e551011-0000-4000-8000-000000000001";
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "a0000000-0000-4000-8000-00000000000b";
const C = "a0000000-0000-4000-8000-00000000000c";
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

const notRunning = () =>
  holder({ waitKind: "agent_not_running", runner: null });

const render = (props: {
  holder: Parameters<typeof sessionRunView>[0];
  owner?: boolean;
  work?: "code" | "work-folder";
}) =>
  renderToStaticMarkup(
    <SessionRunSection
      sessionId={SESSION}
      work={props.work ?? "code"}
      view={sessionRunView(props.holder)}
      owner={props.owner ?? true}
      onRetry={() => undefined}
    />
  );

/** Filled acts: HeroUI's solid primary, a button or a link. */
const filled = (html: string) =>
  (html.match(/<(button|a)[^>]*bg-primary[^>]*>/g) ?? []).length;

const rosterAgent = (over: Record<string, unknown>) => ({
  agentUserId: B,
  name: "Codex",
  canTakeYourWork: true,
  paused: false,
  live: true,
  computer: { agentUserId: PC, name: "devbox" },
  wake: { state: "awake", why: null, how: null },
  allowedWork: ["code", "work-folder"],
  ...over,
});

const roster = (...agents: Array<Record<string, unknown>>) =>
  h.answers.set("agentUsers.roster", { agents, computers: [] });

describe("SessionRunSection", () => {
  it("live: one line, its word, the agent and the computer each a door; the page reads it again", () => {
    const html = render({ holder: holder({}) });
    const page = text(html);
    expect(page).toContain("Who runs it");
    expect(page).toContain("Working");
    expect(page).toContain("Claude on devbox");
    expect(html).toContain(`href="/open/agent/${A}"`);
    expect(html).toContain(`/${PC}"`);
    expect(page).toMatch(/since /);
    expect(filled(html)).toBe(0);
    expect(runLineRefetchMs(sessionRunView(holder({})))).toBe(30_000);
  });

  it("handed, no run yet: the agent and Starting…, never a vanished section; read again until it settles", () => {
    const h0 = holder({ waitKind: "agent_stopped", runner: null });
    const page = text(render({ holder: h0 }));
    expect(page).toContain("Who runs it");
    expect(page).toContain("Starting…");
    expect(page).toContain("Claude on devbox");
    expect(runLineRefetchMs(sessionRunView(h0))).toBe(30_000);
    // A closed session is not starting anything.
    expect(sessionRunView(h0, false)).toEqual({ kind: "none" });
  });

  it("ended: the verdict is the mark; who and the exit code one rung down", () => {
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
    const summary = text(html.slice(0, html.indexOf("</summary>")));
    expect(summary).toContain("Last run");
    expect(summary).toContain("Failed");
    expect(summary).not.toContain("SIGTERM");
    expect(text(html)).toContain("Exit code: SIGTERM");
    expect(
      runLineRefetchMs(
        sessionRunView(holder({ runner: null, waitKind: "answer" }))
      )
    ).toBe(false);
  });

  it("ended with no time and no verdict: no 'ended' sentence with a hole in it", () => {
    const html = render({
      holder: holder({
        waitKind: "agent_stopped",
        runner: {
          live: false,
          state: "ended",
          stateSince: null,
          lastSeenAt: null,
        },
      }),
    });
    const summary = text(html.slice(0, html.indexOf("</summary>")));
    expect(summary).toContain("Last run");
    expect(summary).toContain("Ended");
    expect(html).not.toContain("<time");
    expect(text(html)).toContain("It didn’t say how it ended.");
  });

  it("nobody runs it, one agent takes it: 'Hand to Codex' is the one filled act; the wake fix beside it, the reason a mark", () => {
    roster(
      rosterAgent({
        agentUserId: A,
        name: "Claude",
        live: false,
        wake: { state: "cant_wake", why: "computer_offline", how: null },
      }),
      rosterAgent({})
    );
    const html = render({ holder: notRunning() });
    const page = text(html);
    expect(page).toContain("Agent not running");
    expect(page).toContain("Hand to Codex");
    expect(page).toContain("Computer offline");
    expect(page).toContain(
      "Its computer is offline. Turn it on, or start Synap on it."
    );
    expect(page).toContain("Open its computer");
    expect(html).toContain(`/${PC}#wakes-agents"`);
    expect(filled(html)).toBe(1);
    const filledAt = html.search(/<(button|a)[^>]*bg-primary/);
    expect(
      text(html.slice(filledAt, html.indexOf("</button>", filledAt)))
    ).toContain("Hand to Codex");
    expect(h.mutations).toContain("focusSessions.attachAgent");
  });

  it("nobody runs it, several agents take it: one menu door", () => {
    roster(rosterAgent({}), rosterAgent({ agentUserId: C, name: "Gemini" }));
    const html = render({ holder: notRunning() });
    expect(text(html)).toContain("Hand to another agent");
    expect(filled(html)).toBe(1);
  });

  it("nobody runs it, none takes it but the wake fix has a page: the fix is the one filled act", () => {
    roster(
      rosterAgent({
        agentUserId: A,
        name: "Claude",
        live: false,
        wake: { state: "cant_wake", why: "paused", how: null },
      })
    );
    const html = render({ holder: notRunning() });
    expect(text(html)).toContain("Resume it");
    expect(html).toContain(`href="/open/agent/${A}"`);
    expect(filled(html)).toBe(1);
    expect(text(html)).not.toContain("Hand to");
  });

  it("no agent takes this work and nothing here wakes it: EXPLAIN, with the computer whose Takes refuses it", () => {
    roster(
      rosterAgent({
        agentUserId: A,
        name: "Claude",
        live: false,
        wake: { state: "can_wake", why: null, how: "runner" },
        allowedWork: ["code"],
      }),
      rosterAgent({ allowedWork: ["code"] })
    );
    const html = render({ holder: notRunning(), work: "work-folder" });
    const page = text(html);
    expect(page).toContain("No other agent takes playbook runs over pod data.");
    expect(page).toContain("See what devbox takes");
    expect(html).toContain(`/${PC}#takes"`);
    expect(page).not.toContain("Hand to");
    expect(filled(html)).toBe(1);
  });

  it("no agent takes it and no computer explains why: the Agents page", () => {
    roster(rosterAgent({ allowedWork: ["code"], computer: null }));
    const html = render({ holder: notRunning(), work: "work-folder" });
    expect(text(html)).toContain("Open Agents");
    expect(filled(html)).toBe(1);
  });

  it("a member reads the state and is offered nothing", () => {
    const html = render({ holder: notRunning(), owner: false });
    expect(text(html)).toContain("Agent not running");
    expect(html).not.toContain("<button");
    expect(filled(html)).toBe(0);
  });

  it("a failed roster read says so, never an empty act list", () => {
    h.failing.add("agentUsers.roster");
    const html = render({ holder: notRunning() });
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
