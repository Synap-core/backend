/**
 * `/devices/[id]` RENDERED (react-dom/server) over the REAL route and the
 * REAL `ComputerObject`, against a tRPC stub that answers the computers list.
 * Pinned (L8, focus wave 4 Nov): whose computer it is (0388) is a fact on the
 * page and changes here. `machines.setBelongsTo` had no door anywhere, and
 * the device approval offers no choice, so every computer stayed "Personal".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  id: "pc-1",
  answers: new Map<string, unknown>(),
  /** Every tRPC path the page asked a mutation hook for. */
  mutations: new Set<string>(),
  /** Paths whose read fails. */
  failing: new Set<string>(),
}));

/** Every `trpc.<path>.useQuery` answers from `h.answers`, settled. */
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
        if (key === "useQueries") return () => [];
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
  useParams: () => ({ id: h.id }),
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => `/devices/${h.id}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../_lib/object/use-reauth", () => ({
  useReauthOnUnauthorized: () => undefined,
}));

import ComputerPage from "../[id]/page";

function computer(over: Record<string, unknown>) {
  return {
    id: h.id,
    name: "Build box",
    hostname: "build.local",
    platform: "linux",
    createdAt: "2026-11-01T20:12:00.000Z",
    lastSeenAt: null,
    key: null,
    keyTtlDays: null,
    effectiveKeyTtlDays: 90,
    minKeyTtlDays: 1,
    maxKeyTtlDays: 365,
    accessName: null,
    runsScripts: false,
    agents: [],
    owner: { id: "u-1", name: "Ada" },
    ...over,
  };
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("/devices/[id] — whose computer it is", () => {
  it("names it as a fact and offers the three answers", () => {
    h.answers.set("machines.adminList", [computer({ belongsTo: "agent" })]);
    const page = text(renderToStaticMarkup(<ComputerPage />));
    expect(page).toContain("Whose it is");
    expect(page).toContain("Whose computer it is");
    for (const label of ["Personal", "An agent's", "Shared"]) {
      expect(page).toContain(label);
    }
  });

  // Rules out (review S5): an older computer with no door to classify it,
  // and a guessed answer.
  it("a row from before 0388 offers the three answers with none chosen", () => {
    h.answers.set("machines.adminList", [computer({})]);
    const html = renderToStaticMarkup(<ComputerPage />);
    const page = text(html);
    expect(page).toContain("Whose computer it is");
    expect(page).toContain("Not set yet. Choose one.");
    for (const label of ["Personal", "An agent's", "Shared"]) {
      expect(page).toContain(label);
    }
    expect(page).not.toContain("Whose it is");
    const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios).toHaveLength(3);
    expect(radios.filter((r) => /\schecked/.test(r))).toEqual([]);
  });
});

// Rules out (backend#909 review): a command written as literal backticks in a
// sentence, `waker install` handed to a computer it throws on (a Windows one),
// `npx` handed to a computer that refuses to install a service from it,
// and "installed but not running" read as "never ran".
describe("/devices/[id] — the Wakes agents card", () => {
  const render = (over: Record<string, unknown>) => {
    h.answers.set("machines.adminList", [computer(over)]);
    const html = renderToStaticMarkup(<ComputerPage />);
    return { html, page: text(html) };
  };

  it("no waker ever ran: the command that starts one, per OS, never in backticks", () => {
    const install =
      ">npm install -g @synap-core/cli &amp;&amp; synap waker install</code>";
    const linux = render({ wakesAgents: true, waker: null });
    expect(linux.page).toContain("Start its waker on Build box:");
    expect(linux.html).toContain(install);
    expect(linux.page).toContain(
      "To keep it running on a server, run once: sudo loginctl enable-linger $USER"
    );
    expect(linux.html).not.toContain("npx @synap-core/cli waker");
    expect(linux.page).not.toContain("`");

    const mac = render({ platform: "darwin", wakesAgents: false, waker: null });
    expect(mac.html).toContain(install);
    expect(mac.html).not.toContain("npx @synap-core/cli waker");
    expect(mac.page).not.toContain("keep it running");
    expect(mac.page).not.toContain("loginctl");
    expect(mac.page).not.toContain("`");

    const win = render({ platform: "win32", wakesAgents: true, waker: null });
    expect(win.html).toContain(">npx @synap-core/cli waker</code>");
    expect(win.page).toContain(
      "The waker installs as a service on macOS and Linux only. On Windows, keep it running"
    );
    expect(win.page).not.toContain("synap waker install");
  });

  it("a waker that ran but is not running now: says so and hands over status", () => {
    const { html, page } = render({
      wakesAgents: true,
      waker: { online: false, wakesAgents: true },
    });
    expect(page).toContain("Build box's waker isn't running right now.");
    expect(html).toContain(">synap waker status</code>");
    expect(page).not.toContain("Start its waker");
  });

  it("a running waker with the switch off: says it runs and what turning it on does", () => {
    const { html, page } = render({
      wakesAgents: false,
      waker: { online: true, wakesAgents: false },
    });
    expect(page).toContain(
      "Its waker is running. Turn this on and Build box starts its agents when work is handed to them."
    );
    expect(html).not.toContain("@synap-core/cli waker");
    expect(page).toContain("Wake agents here");
  });
});

// Access in pod admin P1 (founder, 29 Nov 2026; design 8a6437cb 2A): the
// computer's areas with where each comes from, and the agents it hosts.
describe("/devices/[id] — What it can do", () => {
  const KEY = { id: "k-mac", state: "active", expiresAt: null };
  const MAC_KEY = { kind: "key", id: "k-mac", name: "Mac worker" };
  const area = (
    id: string,
    level: string,
    extra: Record<string, unknown> = {}
  ) => ({
    area: id,
    level,
    partial: false,
    places: level === "none" ? [] : [{ kind: "unbounded" }],
    source: level === "none" ? null : MAC_KEY,
    clippedBy: null,
    ...extra,
  });
  const reading = (over: Record<string, unknown> = {}) => ({
    holder: { kind: "computer", id: h.id, name: "Build box" },
    state: "limited",
    sentence: "Reads notes, changes people.",
    areas: [
      area("records", "change"),
      area("content", "see"),
      area("work", "none"),
      area("activity", "none"),
      area("schema", "none"),
      area("agents", "none"),
      area("secrets", "none"),
    ],
    where: { anywhere: true, spaces: [], projectIds: [] },
    lines: [],
    ceiling: null,
    hosted: {
      source: { kind: "computer", id: h.id, name: "Build box" },
      levels: {},
      agents: [
        {
          id: "a-1",
          name: "Scout",
          state: "limited",
          sentence: "Reads notes.",
          held: 1,
        },
      ],
      total: 1,
    },
    mayChange: true,
    changeDoor: "editor",
    ...over,
  });

  it("reads each area with its level and the key it comes from, folds the rest, lists its agents", () => {
    h.answers.set("machines.adminList", [computer({ key: KEY, agents: [] })]);
    h.answers.set("access.forHolder", reading());
    const page = text(renderToStaticMarkup(<ComputerPage />));
    h.answers.delete("access.forHolder");
    expect(page).toContain("What it can do");
    expect(page).toContain("Limited");
    expect(page).toContain("Reads notes, changes people.");
    expect(page).toContain("Records");
    expect(page).toContain("key: Mac worker");
    expect(page).toContain("in every space");
    expect(page).toContain(
      "Can’t touch: Work, Activity, Schema, Agents and tools and Secrets"
    );
    expect(page).toContain("Agents here can have at most this");
    expect(page).toContain("Scout");
    expect(page).toContain("held in 1 area");
    // The owner or a pod admin is offered Change.
    expect(page).toMatch(/Change(?! key lifetime)/);
  });

  it("a failed read is a failure with Retry, never “can’t touch anything”", () => {
    h.answers.set("machines.adminList", [computer({ key: KEY, agents: [] })]);
    h.answers.delete("access.forHolder");
    const page = text(renderToStaticMarkup(<ComputerPage />));
    expect(page).toContain("Couldn’t read what it can do.");
    expect(page).not.toContain("Can’t touch anything yet");
  });

  it("a computer that can touch nothing says so; with no Change for a viewer the pod refuses", () => {
    h.answers.set("machines.adminList", [computer({ key: null, agents: [] })]);
    h.answers.set(
      "access.forHolder",
      reading({
        state: "nothing",
        areas: [
          "records",
          "content",
          "work",
          "activity",
          "schema",
          "agents",
          "secrets",
        ].map((id) => area(id, "none")),
        hosted: { ...reading().hosted, agents: [], total: 0 },
        mayChange: false,
      })
    );
    const page = text(renderToStaticMarkup(<ComputerPage />));
    h.answers.delete("access.forHolder");
    expect(page).toContain("Can’t touch anything yet");
    expect(page).toContain("No agent on it yet.");
    expect(page).toContain("Only its owner or a pod admin can change this.");
  });
});

// Rules out (backend#779 follow-up): the CLI's refusal tells the person to
// turn on "Installs from the pod" in pod admin › Computers, and no such
// switch existed; `machines.setHostsServices` had no door anywhere.
describe("/devices/[id] — the Installs from the pod card", () => {
  const render = (over: Record<string, unknown>) => {
    h.mutations.clear();
    h.answers.set("machines.adminList", [computer(over)]);
    return text(renderToStaticMarkup(<ComputerPage />));
  };

  it("off: says what turning it on does, and wires machines.setHostsServices", () => {
    const page = render({ hostsServices: false });
    expect(page).toContain("Installs from the pod");
    expect(page).toContain(
      "Let Build box install, update and remove the tools Ada approves for it."
    );
    expect(page).toContain("Install from the pod here");
    expect(h.mutations).toContain("machines.setHostsServices");
  });

  it("on: says what it does now and offers to stop", () => {
    const page = render({ hostsServices: true });
    expect(page).toContain(
      "Build box installs, updates and removes the tools Ada approves for it."
    );
    expect(page).toContain("Stop installing from the pod");
    expect(page).not.toContain("Install from the pod here");
  });

  // Rules out (X5 review): the switch reading "on" with no word while its
  // key cannot take installs, every install on it waiting silently.
  it("on, but the key lacks the permission: says so, with Repair", () => {
    const page = render({ hostsServices: true, hostRunnerKey: false });
    expect(page).toContain(
      "The switch is on, but Build box's key does not have the permission to install yet"
    );
    expect(page).toContain("Repair");
    expect(page).toContain("Stop installing from the pod");
    expect(h.mutations).toContain("machines.setHostsServices");
    const ok = render({ hostsServices: true, hostRunnerKey: true });
    expect(ok).not.toContain("does not have the permission to install");
    expect(ok).not.toContain("Repair");
  });

  it("a revoked computer offers no switch", () => {
    const page = render({
      hostsServices: true,
      key: { state: "revoked" },
    });
    expect(page).toContain("Build box");
    expect(page).not.toContain("Installs from the pod");
    expect(page).not.toContain("Stop installing from the pod");
  });
});

// Rules out (decision a47cab7b, review of backend#1765): `machines.setTakes`
// owed a screen (person-doors.json), a computer that takes one protocol read
// as taking everything, the switch on a revoked computer or on one with no
// agent to hand anything to, and a fix door landing nowhere.
describe("/devices/[id] — the work it takes, in its Agents card", () => {
  const AGENT = {
    id: "ag-1",
    agentType: "claude-code",
    name: "Claude",
    displayName: "Claude on Build box",
    lastSeenAt: null,
    key: null,
  };
  const render = (over: Record<string, unknown>) => {
    h.answers.set("machines.adminList", [
      computer({ agents: [AGENT], ...over }),
    ]);
    const html = renderToStaticMarkup(<ComputerPage />);
    return { html, page: text(html) };
  };

  it("says what it takes, with one door to change it through machines.setTakes", () => {
    const { html, page } = render({ takes: null });
    expect(page).toContain("Work it takes");
    expect(page).toContain("Build box takes every kind of work.");
    expect(page).toContain("Change");
    expect(h.mutations).toContain("machines.setTakes");
    // The page a "no agent takes this work" door lands on.
    expect(html).toContain('id="takes"');
    // Inside the Agents card, after its rows.
    expect(page.indexOf("Agents on this computer")).toBeLessThan(
      page.indexOf("Work it takes")
    );
  });

  it("one protocol reads that one", () => {
    const { page } = render({ takes: ["code"] });
    expect(page).toContain("Build box takes code work only.");
  });

  it("no agent on it: omitted; revoked: omitted", () => {
    h.answers.set("machines.adminList", [computer({ takes: ["code"] })]);
    expect(text(renderToStaticMarkup(<ComputerPage />))).not.toContain(
      "Work it takes"
    );
    const { page } = render({ takes: ["code"], key: { state: "revoked" } });
    expect(page).not.toContain("Work it takes");
  });

  it("the Wakes agents card is the anchor its wake fixes land on", () => {
    const { html } = render({});
    expect(html).toContain('id="wakes-agents"');
  });
});

// Rules out: an agent's live run left off its computer's page, another
// agent's run marked on it, and a failed read drawn as "nothing runs".
describe("/devices/[id] — what each agent runs now", () => {
  const S1 = "5e551011-0000-4000-8000-000000000001";
  const S9 = "5e551011-0000-4000-8000-000000000009";
  const agent = (id: string, name: string) => ({
    id,
    agentType: "claude-code",
    name,
    displayName: `${name} on Build box`,
    lastSeenAt: null,
    key: null,
  });
  const live = (sessionId: string, agentUserId: string, title: string) => ({
    id: sessionId,
    title,
    holder: {
      status: "ok",
      holder: {
        waitKind: "agent_work",
        since: null,
        agent: {
          agentUserId,
          name: null,
          displayName: "x",
          computer: { agentUserId: h.id, name: "Build box" },
        },
        runner: {
          live: true,
          state: "busy",
          stateSince: null,
          lastSeenAt: null,
        },
      },
    },
  });

  it("marks the agent running, a door to its session; the other agent unmarked", () => {
    h.answers.set("machines.adminList", [
      computer({ agents: [agent("ag-1", "Claude"), agent("ag-2", "Codex")] }),
    ]);
    h.answers.set("focusSessions.list", [
      live(S1, "ag-1", "Ship the takes card"),
      live(S9, "ag-elsewhere", "Not on this computer"),
    ]);
    const html = renderToStaticMarkup(<ComputerPage />);
    const page = text(html);
    expect(page).toContain("Working");
    expect(page).toContain("Ship the takes card");
    expect(html).toContain(`href="/open/session/${S1}"`);
    expect(page).not.toContain("Not on this computer");
    h.answers.delete("focusSessions.list");
  });
});

describe("/devices/[id] — what each agent runs now, when it cannot be read", () => {
  it("says so under the rows, with Retry, never as nothing running", () => {
    h.answers.set("machines.adminList", [
      computer({
        agents: [
          {
            id: "ag-1",
            agentType: "claude-code",
            name: "Claude",
            displayName: "Claude on Build box",
            lastSeenAt: null,
            key: null,
          },
        ],
      }),
    ]);
    h.failing.add("focusSessions.list");
    try {
      const page = text(renderToStaticMarkup(<ComputerPage />));
      expect(page).toContain("What its agents are running couldn’t be read.");
      expect(page).toContain("Retry");
    } finally {
      h.failing.delete("focusSessions.list");
    }
  });
});
