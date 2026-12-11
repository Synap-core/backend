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
  /** The page's `?tab=` (the Overview when empty). */
  tab: "",
  /** A mutation's last answer, as react-query keeps it. */
  settled: new Map<string, { error: unknown }>(),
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
            return {
              mutate: vi.fn(),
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
  useParams: () => ({ id: h.id }),
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => `/devices/${h.id}`,
  useSearchParams: () => new URLSearchParams(h.tab ? { tab: h.tab } : {}),
}));
vi.mock("../../../_lib/object/use-reauth", () => ({
  useReauthOnUnauthorized: () => undefined,
}));

import ComputerPage from "../[id]/page";
import { formatTimestamp } from "../../../../lib/format";
import { RECONNECT_COMMAND } from "./computer-model";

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

/** The first switch's `<input>` tag in `html`, and whether it is on. */
function switchOf(html: string): { tag: string | null; on: boolean } {
  const tag = html.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? null;
  return { tag, on: !!tag && /\schecked(="")?[\s/>]/.test(tag) };
}

/** The page on one of its tabs (`?tab=`). */
function onTab(tab: string) {
  h.tab = tab;
  try {
    return renderToStaticMarkup(<ComputerPage />);
  } finally {
    h.tab = "";
  }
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
    const page = text(onTab("settings"));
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
    const html = onTab("settings");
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
// sentence, the service command handed to a computer it throws on (a Windows
// one), `npx` handed to a computer that refuses to install a service from
// it, and "set up but not answering" read as "never set up". Founder
// decision e324f1be: the card says "start", never "waker" or "wake".
describe("/devices/[id] — the Starts its agents card", () => {
  const render = (over: Record<string, unknown>) => {
    h.answers.set("machines.adminList", [computer(over)]);
    const html = renderToStaticMarkup(<ComputerPage />);
    return { html, page: text(html) };
  };
  // From the anchor's own tag's end (its id is not a word anyone reads).
  const card = (html: string) =>
    html.slice(
      html.indexOf(">", html.indexOf('id="start-agents"')) + 1,
      html.indexOf("Keys on this computer")
    );

  it("never set up: the command that sets it up, per OS, never in backticks", () => {
    const install =
      ">npm install -g @synap-core/cli &amp;&amp; synap waker install</code>";
    const linux = render({ wakesAgents: true, waker: null });
    expect(linux.page).toContain("Starts its agents");
    expect(linux.page).toContain("Not set up");
    expect(linux.page).toContain("Set it up on Build box:");
    expect(linux.html).toContain(install);
    expect(linux.page).toContain(
      "To keep it running on a server, run this once:"
    );
    expect(linux.html).toContain(">sudo loginctl enable-linger $USER</code>");
    expect(linux.html).not.toContain("npx @synap-core/cli waker");
    expect(linux.page).not.toContain("`");

    const mac = render({ platform: "darwin", wakesAgents: false, waker: null });
    expect(mac.html).toContain(install);
    expect(mac.html).not.toContain("npx @synap-core/cli waker");
    expect(mac.page).not.toContain("loginctl");

    const win = render({ platform: "win32", wakesAgents: true, waker: null });
    expect(win.html).toContain(">npx @synap-core/cli waker</code>");
    expect(win.page).toContain("On Windows, it can’t start on its own");
    expect(win.page).not.toContain("synap waker install");
  });

  it("set up but not answering: says so and hands over the status command", () => {
    const { html, page } = render({
      wakesAgents: true,
      waker: { online: false, wakesAgents: true },
    });
    expect(page).toContain("Not running");
    expect(page).toContain("Build box can’t start agents right now.");
    expect(html).toContain(">synap waker status</code>");
    expect(page).not.toContain("Set it up on Build box");
  });

  // SHOULD (audit): a sentence button ("Wake agents here") was the switch.
  it("its setting is a switch whose state is its mark, named by what it lets the computer do", () => {
    const { html, page } = render({
      wakesAgents: false,
      waker: { online: true, wakesAgents: false },
    });
    const c = card(html);
    expect(switchOf(c)).toMatchObject({ tag: expect.any(String), on: false });
    expect(text(c)).toContain("Let Build box start its agents");
    // Off says itself on the switch: no second mark.
    expect(text(c)).not.toContain("Not set up");
    expect(page).not.toContain("Wake agents here");
    expect(page).not.toContain("Stop waking agents");
    const on = card(
      render({ wakesAgents: true, waker: { online: true, wakesAgents: true } })
        .html
    );
    expect(switchOf(on).on).toBe(true);
    expect(text(on)).toContain("Ready");
    expect(on).not.toContain("@synap-core/cli waker");
  });

  it("no word on the card names the machinery", () => {
    for (const over of [
      { waker: null },
      { waker: null, platform: "win32" },
      { waker: { online: false, wakesAgents: true } },
      { waker: { online: true, wakesAgents: true }, wakesAgents: true },
    ]) {
      const c = text(card(render(over).html));
      // The commands are the CLI's own text; every other word is ours.
      const words = c.replace(/synap waker \w+|@synap-core\/cli waker/g, "");
      expect(words).not.toMatch(/waker|wake|réveil|protocol/i);
    }
  });

  // MUST 2 (audit): a refused change folded away in a toast with the pod's
  // raw sentence. It stays on its card, in our words.
  it("a refused change stays on its card, our title, never the pod's raw sentence", () => {
    h.settled.set("machines.setWakesAgents", {
      error: {
        message: "Error: proof expired at challenge 7f…",
        data: { code: "INTERNAL_SERVER_ERROR" },
      },
    });
    try {
      const c = card(render({ waker: null }).html);
      expect(c).toContain('role="alert"');
      expect(text(c)).toContain("Couldn’t change this");
      expect(text(c)).toContain("Nothing changed. Try again.");
      expect(c).not.toContain("proof expired");
    } finally {
      h.settled.delete("machines.setWakesAgents");
    }
  });
});

// MUST 8 (audit): ~20 controls at rest and "Rename" as the header's main
// action. The header's one primary is the next move its state names;
// configuration is one step away (⋯ and the Settings tab).
describe("/devices/[id] — one focus: the next move, settings one step away", () => {
  const AGENT = {
    id: "ag-1",
    agentType: "claude-code",
    name: "Claude",
    displayName: "Claude on Build box",
    lastSeenAt: null,
    key: null,
  };
  const KEY = { id: "k-1", state: "active", expiresAt: null };
  const header = (html: string) => html.slice(0, html.indexOf("</header>"));
  const filledIn = (html: string) =>
    (html.match(/<(button|a)[^>]*bg-primary[^>]*>/g) ?? []).length;

  it("agents nothing can start: Set it up leads; Rename is in ⋯", () => {
    h.answers.set("machines.adminList", [
      computer({ key: KEY, agents: [AGENT], waker: null }),
    ]);
    const html = renderToStaticMarkup(<ComputerPage />);
    const head = header(html);
    expect(text(head)).toContain("Set it up");
    expect(filledIn(head)).toBe(1);
    expect(text(head)).not.toContain("Rename");
    expect(head).toContain('aria-label="More for Build box"');
  });

  it("set up but not answering: Check it leads, never Set it up", () => {
    h.answers.set("machines.adminList", [
      computer({
        key: KEY,
        agents: [AGENT],
        waker: { online: false, wakesAgents: true },
      }),
    ]);
    const head = text(header(renderToStaticMarkup(<ComputerPage />)));
    expect(head).toContain("Check it");
    expect(head).not.toContain("Set it up");
  });

  // Review of #1808: installs waiting on a key without the permission sat
  // silent in the Settings tab. The header leads to Repair.
  it("installs that wait on a key without the permission: Repair installs leads to the Settings card", () => {
    h.answers.set("machines.adminList", [
      computer({ key: KEY, hostsServices: true, hostRunnerKey: false }),
    ]);
    const head = header(renderToStaticMarkup(<ComputerPage />));
    expect(text(head)).toContain("Repair installs");
    expect(filledIn(head)).toBe(1);
    expect(onTab("settings")).toContain('id="installs"');
  });

  it("a revoked computer: Reconnect leads, and its command is on the Overview", () => {
    h.answers.set("machines.adminList", [
      computer({ key: { id: "k-1", state: "revoked", expiresAt: null } }),
    ]);
    const html = renderToStaticMarkup(<ComputerPage />);
    expect(text(header(html))).toContain("Reconnect");
    expect(html).toContain('id="reconnect"');
    expect(text(html)).toContain("Connect it again");
  });

  it("nothing owed: no header primary; the settings are not on the Overview", () => {
    h.answers.set("machines.adminList", [
      computer({
        key: KEY,
        agents: [AGENT],
        wakesAgents: true,
        waker: { online: true, wakesAgents: true },
      }),
    ]);
    const html = renderToStaticMarkup(<ComputerPage />);
    expect(filledIn(header(html))).toBe(0);
    const page = text(html);
    for (const setting of [
      "Runs scripts",
      "Installs from the pod",
      "Whose computer it is",
      "Reconnect or rotate keys",
    ])
      expect(page).not.toContain(setting);
    const settings = text(onTab("settings"));
    for (const setting of [
      "Runs scripts",
      "Installs from the pod",
      "Whose computer it is",
      "Reconnect or rotate keys",
    ])
      expect(settings).toContain(setting);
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
    const page = text(onTab("settings"));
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
    const page = text(onTab("settings"));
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
    const page = text(onTab("settings"));
    h.answers.delete("access.forHolder");
    expect(page).toContain("Can’t touch anything yet");
    expect(page).toContain("No agent on it yet.");
    expect(page).toContain("Only its owner or a pod admin can change this.");
  });
});

// Rules out (backend#779 follow-up): the CLI's refusal tells the person to
// turn on "Installs from the pod" in pod admin › Computers, and no such
// switch existed; `machines.setHostsServices` had no door anywhere.
describe("/devices/[id] — the Installs from the pod card (Settings)", () => {
  const render = (over: Record<string, unknown>) => {
    h.mutations.clear();
    h.answers.set("machines.adminList", [computer(over)]);
    const html = onTab("settings");
    const at = html.indexOf("Installs from the pod");
    return { html, card: html.slice(at, html.indexOf("</section>", at)) };
  };

  it("off: says what turning it on does, and wires machines.setHostsServices", () => {
    const { html, card } = render({ hostsServices: false });
    const page = text(html);
    expect(page).toContain("Installs from the pod");
    expect(page).toContain(
      "Let Build box install, update and remove the tools Ada approves for it."
    );
    expect(text(card)).toContain("Install from the pod here");
    expect(switchOf(card)).toMatchObject({
      tag: expect.any(String),
      on: false,
    });
    expect(h.mutations).toContain("machines.setHostsServices");
  });

  it("on: says what it does now; its switch is on", () => {
    const { html, card } = render({ hostsServices: true });
    expect(text(html)).toContain(
      "Build box installs, updates and removes the tools Ada approves for it."
    );
    expect(switchOf(card).on).toBe(true);
  });

  // Rules out (X5 review): the switch reading "on" with no word while its
  // key cannot take installs, every install on it waiting silently.
  it("on, but the key lacks the permission: says so, with Repair", () => {
    const page = text(
      render({ hostsServices: true, hostRunnerKey: false }).html
    );
    expect(page).toContain(
      "The switch is on, but Build box’s key does not have the permission to install yet"
    );
    expect(page).toContain("Repair");
    expect(h.mutations).toContain("machines.setHostsServices");
    const ok = text(render({ hostsServices: true, hostRunnerKey: true }).html);
    expect(ok).not.toContain("does not have the permission to install");
    expect(ok).not.toContain("Repair");
  });

  // Rules out (10 Dec 2026): the switch on, a live key holding the
  // permission, and the computer's worker refused every 30 s for the key it
  // actually sent, the page saying nothing (the pod said "quiet").
  it("on, but its worker was refused for the key it sent: which key, when, Repair and the reconnect command", () => {
    const at = "2026-12-10T09:30:00.000Z";
    const refused = {
      hostsServices: true,
      hostRunnerKey: true,
      hostRunnerSeenAt: "2026-11-25T08:00:00.000Z",
      hostRunnerRefusedAt: at,
      hostRunnerRefusedKeyHint: "9f3a",
    };
    const { html, card } = render(refused);
    const page = text(html);
    expect(text(card)).toContain(
      `Build box’s worker was refused at ${formatTimestamp(at)} with key …9f3a: that key does not have the permission to install. Repair gives the computer’s keys the permission; if it is refused again, reconnect it with this command:`
    );
    expect(text(card)).toContain(RECONNECT_COMMAND);
    expect(text(card)).toContain("Repair");
    // The header's one primary leads to it.
    expect(page).toContain("Repair installs");
    // A refusal older than its last lease is history: no warning.
    const ok = text(
      render({ ...refused, hostRunnerSeenAt: "2026-12-10T09:31:00.000Z" }).html
    );
    expect(ok).not.toContain("was refused");
    expect(ok).not.toContain("Repair");
  });

  it("a revoked computer offers no switch", () => {
    const page = text(
      render({ hostsServices: true, key: { state: "revoked" } }).html
    );
    expect(page).toContain("Build box");
    expect(page).not.toContain("Installs from the pod");
    expect(page).not.toContain("Install from the pod here");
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

  it("the Starts its agents card is the anchor its start fixes land on", () => {
    const { html } = render({});
    expect(html).toContain('id="start-agents"');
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
