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
  /** Reads still in flight. */
  loading: new Set<string>(),
  mutations: new Set<string>(),
  /** A mutation's last answer, as react-query keeps it (`error`, `variables`). */
  settled: new Map<string, { error: unknown; variables?: unknown }>(),
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery") {
          return () => {
            const failed = h.failing.has(path);
            const loading = h.loading.has(path);
            const data = failed || loading ? undefined : h.answers.get(path);
            return {
              data,
              isLoading: loading,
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
            return {
              mutate: vi.fn(),
              reset: vi.fn(),
              isPending: false,
              error: null,
              ...h.settled.get(path),
            };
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

import {
  NotRunningReason,
  SessionRunSection,
  runLineRefetchMs,
} from "./session-run";
import { AgentLiveRuns } from "./agent-live-runs";
import { sessionRunView } from "../agent-runs";
import { catalogProblems } from "@synap-core/types/i18n";
import { resolveCannotRunLine } from "@synap-core/types/vocabulary";
import { en, fr } from "./copy";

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
    // The run line is a live region: a change of state is announced.
    expect(html).toMatch(/<p role="status"[^>]*data-run="live"/);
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
          verdictReason: "the tests did not build",
        },
      }),
    });
    expect(html).toMatch(/^<details/);
    expect(html).not.toMatch(/<details[^>]*open/);
    const summary = text(html.slice(0, html.indexOf("</summary>")));
    expect(summary).toContain("Last run");
    expect(summary).toContain("Failed");
    // The run's own reason sits with its verdict.
    expect(summary).toContain("the tests did not build");
    expect(summary).not.toContain("SIGTERM");
    expect(text(html)).toContain("Exit code: SIGTERM");
    // How the process exited is machinery: one more rung down, behind Details.
    const exit = html.slice(html.indexOf('data-run="exit"'));
    expect(html).toContain('<details data-run="exit"');
    expect(text(exit.slice(0, exit.indexOf("</summary>")))).toContain(
      "Details"
    );
    expect(text(exit)).toContain("Exit code: SIGTERM");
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
    // ONE line: the mark, why its agent can't start, the agent; never a
    // second mark stacked under it.
    const at = html.indexOf('data-run="not-running-line"');
    const line = html.slice(at, html.indexOf("</p>", at));
    expect(text(line)).toMatch(/Agent not running · Computer offline · Claude/);
    expect(html.match(/rounded-full/g)).toHaveLength(1);
    expect(page).toContain(
      "Its computer is offline. Turn it on, or start Synap on it."
    );
    expect(page).toContain("Open its computer");
    expect(html).toContain(`/${PC}#start-agents"`);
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
    // Resumed right here (with Undo), never a link away to its page.
    expect(text(html)).toContain("Resume Claude");
    expect(h.mutations).toContain("agentUsers.setPaused");
    expect(html).not.toMatch(/<a[^>]*bg-primary[^>]*href="\/open\/agent/);
    expect(filled(html)).toBe(1);
    const filledAt = html.search(/<(button|a)[^>]*bg-primary/);
    expect(html.slice(filledAt, filledAt + 7)).toBe("<button");
    expect(text(html)).not.toContain("Hand to");
  });

  it("no computer: the act moves it onto one, from its page's Computer section", () => {
    roster(
      rosterAgent({
        agentUserId: A,
        name: "Claude",
        live: false,
        computer: null,
        wake: { state: "cant_wake", why: "no_computer", how: null },
      })
    );
    const html = render({ holder: notRunning() });
    expect(text(html)).toContain("Move it to a computer");
    expect(html).toContain(`href="/open/agent/${A}#computer"`);
    expect(filled(html)).toBe(1);
  });

  // MUST 2 (audit, 10 Dec 2026): a refused hand-over folded away in a toast.
  it("a refused hand-over stays on the section in the person's words, until the next act", () => {
    roster(rosterAgent({}));
    h.settled.set("focusSessions.attachAgent", {
      error: {
        message: "agent_wrong_work: synap_list_agents …",
        data: { code: "FORBIDDEN", reasonCode: "wrong_work" },
      },
      variables: { id: SESSION, agentId: B, removeAgentId: A },
    });
    try {
      const html = render({ holder: notRunning(), work: "work-folder" });
      const alert = html.slice(html.indexOf('role="alert"'));
      expect(text(alert)).toContain("Not handed over");
      expect(text(alert)).toContain("Codex does not take");
      expect(html).not.toContain("synap_list_agents");
      expect(filled(html)).toBe(1);
    } finally {
      h.settled.delete("focusSessions.attachAgent");
    }
  });

  it("an untyped hand-over failure says so with the plain hint, never the pod's sentence", () => {
    roster(rosterAgent({}));
    h.settled.set("focusSessions.attachAgent", {
      error: {
        message: "socket hang up",
        data: { code: "INTERNAL_SERVER_ERROR" },
      },
      variables: { id: SESSION, agentId: B, removeAgentId: A },
    });
    try {
      const page = text(render({ holder: notRunning() }));
      expect(page).toContain("Couldn’t hand it over");
      expect(page).toContain("Nothing changed. Try again.");
      expect(page).not.toContain("socket hang up");
    } finally {
      h.settled.delete("focusSessions.attachAgent");
    }
  });

  it("a refused resume stays on the section", () => {
    roster(
      rosterAgent({
        agentUserId: A,
        name: "Claude",
        live: false,
        wake: { state: "cant_wake", why: "paused", how: null },
      })
    );
    h.settled.set("agentUsers.setPaused", {
      error: { message: "x", data: { code: "INTERNAL_SERVER_ERROR" } },
    });
    try {
      const html = render({ holder: notRunning() });
      expect(html).toContain('role="alert"');
      expect(text(html)).toContain("Couldn’t resume Claude");
    } finally {
      h.settled.delete("agentUsers.setPaused");
    }
  });

  it("while who else could take it is read: the line and the acts' shape, never nothing", () => {
    h.loading.add("agentUsers.roster");
    try {
      const html = render({ holder: notRunning() });
      expect(text(html)).toContain("Agent not running");
      expect(html).toContain('data-run="acts-loading"');
      expect(filled(html)).toBe(0);
    } finally {
      h.loading.delete("agentUsers.roster");
    }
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

  // Finding 86dca58d: Codex ran three times on a handed session (no result,
  // blocked, done) and the line still said "Nothing has picked it up since it
  // was handed over". Rules out: a run that DID run told as none, its verdict
  // or its reason dropped, and "nothing picked it up" said while a run ended.
  const ranThenStopped = (verdict: string, reason: string | null) =>
    holder({
      waitKind: "agent_not_running",
      runner: {
        live: false,
        state: "ended",
        stateSince: "2026-12-09T10:00:00.000Z",
        lastSeenAt: "2026-12-09T09:59:00.000Z",
        exitCode: "0",
        verdict,
        verdictReason: reason,
      },
    });

  it("nobody runs it, but its run DID run and ended blocked: the last run, its verdict, when and its reason; never 'nothing picked it up'", () => {
    for (const owner of [false, true]) {
      // The owner's agent could start (no fix sentence): a hand-over leads.
      roster(rosterAgent({ agentUserId: A, name: "Claude" }), rosterAgent({}));
      const html = render({
        holder: ranThenStopped("blocked", "a writable sandbox is needed"),
        owner,
      });
      const page = text(html);
      expect(page).toContain("Agent not running");
      const at = html.indexOf('data-run="last-run"');
      expect(at).toBeGreaterThan(-1);
      const line = text(html.slice(at, html.indexOf("</p>", at)));
      expect(line).toMatch(/Last run Blocked .*· a writable sandbox is needed/);
      expect(html.slice(at, html.indexOf("</p>", at))).toContain(
        'dateTime="2026-12-09T10:00:00.000Z"'
      );
      expect(page).not.toContain("Nothing has picked it up");
      // No new control: the owner keeps exactly one filled act.
      expect(filled(html)).toBe(owner ? 1 : 0);
    }
  });

  it.each([
    ["done", "Done"],
    ["failed", "Failed"],
  ])(
    "nobody runs it, its run ended %s: the last run says so, never 'nothing picked it up'",
    (verdict, word) => {
      roster(rosterAgent({ agentUserId: A, name: "Claude" }), rosterAgent({}));
      const page = text(render({ holder: ranThenStopped(verdict, null) }));
      expect(page).toMatch(new RegExp(`Last run ${word}`));
      expect(page).not.toContain("Nothing has picked it up");
    }
  );

  it("a start fix or no taker leads: the last run is still told, one line, no control (review of #2197)", () => {
    // A fix sentence leads (its computer is offline), a hand-over is the act.
    roster(
      rosterAgent({
        agentUserId: A,
        name: "Claude",
        live: false,
        wake: { state: "cant_wake", why: "computer_offline", how: null },
      }),
      rosterAgent({})
    );
    const blocked = ranThenStopped("blocked", "a writable sandbox is needed");
    let html = render({ holder: blocked });
    expect(html).toContain('data-run="last-run"');
    expect(text(html)).toContain(
      "Its computer is offline. Turn it on, or start Synap on it."
    );
    expect(filled(html)).toBe(1);
    // No agent takes the work: EXPLAIN, with the last run above it.
    roster(rosterAgent({ allowedWork: ["code"], computer: null }));
    html = render({ holder: blocked, work: "work-folder" });
    expect(html).toContain('data-run="explain"');
    expect(html).toContain('data-run="last-run"');
    expect(text(html)).not.toContain("Nothing has picked it up");
    expect(filled(html)).toBe(1);
  });

  it("nobody runs it and no run of it ever was: handed, not started yet", () => {
    roster(rosterAgent({ agentUserId: A, name: "Claude" }), rosterAgent({}));
    for (const owner of [false, true]) {
      const html = render({ holder: notRunning(), owner });
      expect(text(html)).toContain(
        "Nothing has picked it up since it was handed over."
      );
      expect(html).not.toContain('data-run="last-run"');
    }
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

// Lane U2 (journey gap): hand work to an agent only as a recovery. An open
// session with no agent invites ONE hand-over, through the same picker.
describe("SessionRunSection — an open session with no agent", () => {
  const unhanded = () =>
    holder({ kind: "nobody", reason: "no_agent", agent: null, runner: null });

  it("for its owner: one invite, not filled, offering only who takes its work", () => {
    roster(
      rosterAgent({}),
      rosterAgent({ agentUserId: C, name: "Paused", paused: true }),
      rosterAgent({
        agentUserId: A,
        name: "Folder only",
        allowedWork: ["work-folder"],
      })
    );
    const html = render({ holder: unhanded() });
    const page = text(html);
    expect(page).toContain("Who runs it");
    expect(page).toContain("No agent is working on it.");
    expect(page).toContain("Hand it to an agent");
    expect(html).toContain('data-run="unhanded"');
    expect(filled(html)).toBe(0);
  });

  it("a member reads nothing; nobody to hand it to: omitted; a failed read says so", () => {
    roster(rosterAgent({}));
    expect(render({ holder: unhanded(), owner: false })).toBe("");
    roster(rosterAgent({ paused: true }));
    expect(render({ holder: unhanded() })).toBe("");
    h.failing.add("agentUsers.roster");
    expect(text(render({ holder: unhanded() }))).toContain(
      "Who else could take it couldn’t be read."
    );
    h.failing.delete("agentUsers.roster");
  });

  it("a refused hand: our words on the section, never the pod's sentence", () => {
    roster(rosterAgent({}));
    h.settled.set("focusSessions.attachAgent", {
      error: {
        message: "agent cannot take code",
        data: { code: "PRECONDITION_FAILED", reasonCode: "paused" },
      },
      variables: { id: SESSION, agentId: B },
    });
    try {
      const html = render({ holder: unhanded() });
      expect(html).toContain('role="alert"');
      expect(text(html)).toContain("Not handed over");
      expect(html).not.toContain("agent cannot take code");
    } finally {
      h.settled.delete("focusSessions.attachAgent");
    }
  });
});

// 0557: the pod refused the run its GitHub pass and the line said only
// "Agent not running". Rules out: the held reason dropped, its door missing,
// a door pod admin has no page for drawn as a link, and a new filled act.
describe("SessionRunSection — why its run cannot run (0557)", () => {
  const refused = (reasonCode: string) =>
    holder({
      waitKind: "agent_not_running",
      runner: {
        live: false,
        state: "ended",
        stateSince: "2026-12-09T10:00:00.000Z",
        lastSeenAt: "2026-12-09T09:59:00.000Z",
        exitCode: "0",
        verdict: "blocked",
        verdictReason: `${reasonCode}: refused`,
        reasonCode,
      },
    });

  it("a held reason is the line's why, with the page that clears it; no new filled act", () => {
    for (const owner of [false, true]) {
      roster(rosterAgent({ agentUserId: A, name: "Claude" }), rosterAgent({}));
      const html = render({
        holder: refused("GITHUB_PUSH_NOT_GRANTED"),
        owner,
      });
      expect(text(html)).toContain(
        resolveCannotRunLine({ code: "GITHUB_PUSH_NOT_GRANTED" })
      );
      expect(html).toContain('href="/settings/review#github-push"');
      expect(text(html)).toContain("Open the setting");
      expect(filled(html)).toBe(owner ? 1 : 0);
    }
  });

  it("a code-host reason: its line, with the door to the code-host card", () => {
    roster(rosterAgent({ agentUserId: A, name: "Claude" }), rosterAgent({}));
    const html = render({ holder: refused("CODE_HOST_NOT_CONNECTED") });
    expect(text(html)).toContain(
      resolveCannotRunLine({ code: "CODE_HOST_NOT_CONNECTED" })
    );
    expect(html).toContain('href="/settings/review#code-host"');
  });
});

// Lane U2: the needs-you card for agent_not_running said only "Agent not
// running". It carries why its agent can't start and the session page's fix.
describe("NotRunningReason — the needs-you card's reason and fix", () => {
  const card = () =>
    renderToStaticMarkup(
      <NotRunningReason agent={{ agentUserId: A, name: "Claude" }} />
    );

  it("why it can't start, the agent a door, and the fix's page", () => {
    roster(
      rosterAgent({
        agentUserId: A,
        name: "Claude",
        wake: { state: "cant_wake", why: "wakes_off", how: null },
      })
    );
    const html = card();
    expect(text(html)).toContain("Claude");
    expect(html).toContain(`href="/open/agent/${A}"`);
    expect(html).toContain(`/${PC}#start-agents"`);
    expect(text(html)).toContain("Open its computer");
  });

  it("a held cannot-run reason on the row (0557): its line and its page, ahead of the wake's", () => {
    roster(rosterAgent({ agentUserId: A, name: "Claude" }));
    const html = renderToStaticMarkup(
      <NotRunningReason
        agent={{
          agentUserId: A,
          name: "Claude",
          cannotRun: {
            code: "GITHUB_PUSH_NOT_GRANTED",
            door: "pod-admin:settings/review#github-push",
          },
        }}
      />
    );
    expect(text(html)).toContain(
      resolveCannotRunLine({ code: "GITHUB_PUSH_NOT_GRANTED" })
    );
    expect(html).toContain('href="/settings/review#github-push"');
    expect(html).toContain(`href="/open/agent/${A}"`);
    // A transient code on the row is no reason: the wake's line as before.
    const plain = renderToStaticMarkup(
      <NotRunningReason
        agent={{
          agentUserId: A,
          name: "Claude",
          cannotRun: { code: "GITHUB_MINT_FAILED", door: "x" },
        }}
      />
    );
    expect(plain).not.toContain("/settings/review");
  });

  it("an agent that could start: the agent only, no door; a failed read says so", () => {
    roster(rosterAgent({ agentUserId: A, name: "Claude" }));
    const html = card();
    expect(html).not.toContain("#start-agents");
    h.failing.add("agentUsers.roster");
    expect(text(card())).toContain("Why it can’t start couldn’t be read.");
    h.failing.delete("agentUsers.roster");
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

  // Lane U2: a handed session nobody runs vanished from its agent's page.
  it("Waiting to start (N): its handed sessions nothing runs yet, each a door with its mark", () => {
    const waiting = (n: number, waitKind: string) => ({
      id: `5e551011-0000-4000-8000-00000000020${n}`,
      title: `Handed ${n}`,
      holder: holder({ waitKind, runner: null }),
    });
    h.answers.set("focusSessions.list", [
      live(1),
      waiting(1, "agent_stopped"),
      waiting(2, "agent_not_running"),
    ]);
    const html = renderToStaticMarkup(<AgentLiveRuns agentId={A} />);
    const page = text(html);
    expect(page).toContain("Run 1");
    expect(page).toContain("Waiting to start (2)");
    expect(page).toContain("Handed 1");
    expect(page).toContain("Starting…");
    expect(page).toContain("Handed 2");
    expect(page).toContain("Agent not running");
    expect(html).toContain("data-waiting-runs");
    // Nothing live, only waiting: the section still shows, named for what
    // it shows (review of #1833), never "Being done now".
    h.answers.set("focusSessions.list", [waiting(2, "agent_not_running")]);
    const only = text(renderToStaticMarkup(<AgentLiveRuns agentId={A} />));
    expect(only).toContain("Waiting to start");
    expect(only).toContain("Handed 2");
    expect(only).not.toContain("Being done now");
  });

  it("nothing running omits the section; a failed read says so", () => {
    h.answers.set("focusSessions.list", [live(2, B)]);
    expect(renderToStaticMarkup(<AgentLiveRuns agentId={A} />)).toBe("");
    h.failing.add("focusSessions.list");
    expect(text(renderToStaticMarkup(<AgentLiveRuns agentId={A} />))).toContain(
      "Couldn’t load what it is doing."
    );
    h.failing.delete("focusSessions.list");
  });
});

describe("the object views' catalogs", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
